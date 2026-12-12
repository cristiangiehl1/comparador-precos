import { after, describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { describeEach } from '../../../test-support/each.ts'
import { createTestDb } from '@comparador/db'
import {
  FAILURE_BASE_BACKOFF_MS, InMemoryCrawlTargetRepository, MAX_BACKOFF_MS, PostgresCrawlTargetRepository, TIER_INTERVAL_MS,
  scheduleAfterFailure, scheduleAfterSuccess, type CrawlTarget, type CrawlTargetRepository,
} from '../src/index.ts'

const NOW = new Date(Date.UTC(2026, 11, 12, 12, 0))
const at = (min: number) => new Date(NOW.getTime() + min * 60_000)
const target = (o: Partial<CrawlTarget> = {}): CrawlTarget => ({ storeId: 'loja', url: 'https://www.loja.com/a-p1', tier: 'COLD', nextRunAt: NOW, lastModified: null, consecutiveErrors: 0, ...o })

describe('política de agendamento', () => {
  it('sucesso: próxima coleta no intervalo do tier (±10%) e zera erros', () => {
    for (const tier of ['HOT', 'WARM', 'COLD'] as const) {
      const lo = scheduleAfterSuccess(target({ tier, consecutiveErrors: 4 }), NOW, 0)
      const hi = scheduleAfterSuccess(target({ tier }), NOW, 0.999999)
      expect(lo.consecutiveErrors).toBe(0)
      expect(lo.nextRunAt.getTime() - NOW.getTime()).toBe(Math.round(TIER_INTERVAL_MS[tier] * 0.9))
      expect(hi.nextRunAt.getTime() - NOW.getTime()).toBeLessThanOrEqual(Math.round(TIER_INTERVAL_MS[tier] * 1.1))
    }
  })
  it('falha: backoff exponencial a partir de 5 min, com teto de 24 h', () => {
    let t = target()
    const waits: number[] = []
    for (let i = 0; i < 12; i++) {
      t = scheduleAfterFailure(t, NOW, 0.5)
      waits.push(t.nextRunAt.getTime() - NOW.getTime())
    }
    expect(waits[0]).toBe(FAILURE_BASE_BACKOFF_MS)
    expect(waits[1]).toBe(FAILURE_BASE_BACKOFF_MS * 2)
    expect(waits[2]).toBe(FAILURE_BASE_BACKOFF_MS * 4)
    expect(Math.max(...waits)).toBe(MAX_BACKOFF_MS)
    expect(t.consecutiveErrors).toBe(12)
  })
  it('contador de erros tem teto (sem overflow do backoff)', () => {
    let t = target({ consecutiveErrors: 10_000 })
    t = scheduleAfterFailure(t, NOW, 0.5)
    expect(Number.isFinite(t.nextRunAt.getTime())).toBe(true)
    expect(t.consecutiveErrors).toBeLessThanOrEqual(30)
  })
})

const closers: (() => Promise<void>)[] = []
after(async () => { for (const c of closers) await c() })
const factories: [string, () => Promise<CrawlTargetRepository>][] = [
  ['em memória', async () => new InMemoryCrawlTargetRepository()],
  ['Postgres (Docker)', async () => { const { db, close } = await createTestDb(); closers.push(close); return new PostgresCrawlTargetRepository(db) }],
]

describeEach(factories)('contrato de CrawlTargetRepository — %s', (_n, make) => {
  const item = (n: number, lm: Date | null = null) => ({ storeId: 'loja', url: `https://www.loja.com/j${n}-p${n}`, lastModified: lm })

  it('alvo novo entra COLD e vencido; reinserir não duplica nem antecipa sem lastModified novo', async () => {
    const repo = await make()
    expect(await repo.upsertDiscovered([item(1), item(2)], NOW)).toEqual({ inserted: 2, advanced: 0 })
    expect(await repo.upsertDiscovered([item(1), item(2)], at(5))).toEqual({ inserted: 0, advanced: 0 })
    const due = await repo.claimDue(10, at(5), 60_000)
    expect(due.map((d) => d.tier)).toEqual(['COLD', 'COLD'])
    expect(due).toHaveLength(2)
  })

  it('claimDue respeita limite e lease: o mesmo alvo não vai para dois workers; lease expirado devolve', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(1), item(2), item(3)], NOW)
    const a = await repo.claimDue(2, at(1), 10 * 60_000)
    const b = await repo.claimDue(10, at(1), 10 * 60_000)
    expect(a).toHaveLength(2)
    expect(b).toHaveLength(1)
    expect(new Set([...a, ...b].map((t) => t.url)).size).toBe(3)
    expect(await repo.claimDue(10, at(5), 60_000)).toHaveLength(0) // todos ainda com lease
    expect(await repo.claimDue(10, at(20), 60_000)).toHaveLength(3) // leases expiraram (worker "morreu")
  })

  it('save reagenda e libera o lease; alvo só volta quando vencer', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(1)], NOW)
    const [t] = await repo.claimDue(1, at(1), 600_000)
    await repo.save(scheduleAfterSuccess({ ...t!, tier: 'HOT' }, at(1), 0.5))
    expect(await repo.claimDue(10, at(10), 60_000)).toHaveLength(0)
    expect(await repo.claimDue(10, at(40), 60_000)).toHaveLength(1)
  })

  it('lastModified mais novo antecipa um alvo agendado para o futuro; igual ou mais antigo não', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(1, at(-100))], NOW)
    const [t] = await repo.claimDue(1, NOW, 60_000)
    await repo.save(scheduleAfterSuccess(t!, NOW, 0.5)) // agenda ~24h
    expect(await repo.upsertDiscovered([item(1, at(-100))], at(1))).toEqual({ inserted: 0, advanced: 0 })
    expect(await repo.upsertDiscovered([item(1, at(-200))], at(1))).toEqual({ inserted: 0, advanced: 0 })
    expect(await repo.claimDue(10, at(2), 60_000)).toHaveLength(0)
    expect(await repo.upsertDiscovered([item(1, at(0))], at(3))).toEqual({ inserted: 0, advanced: 1 })
    expect(await repo.claimDue(10, at(4), 60_000)).toHaveLength(1)
  })

  it('setTier muda a prioridade e a ordem é estável (mais antigo primeiro)', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(2)], at(-10))
    await repo.upsertDiscovered([item(1)], at(-20))
    await repo.setTier('loja', item(1).url, 'HOT')
    const due = await repo.claimDue(10, NOW, 60_000)
    expect(due.map((d) => d.url)).toEqual([item(1).url, item(2).url])
    expect(due[0]?.tier).toBe('HOT')
  })
})
