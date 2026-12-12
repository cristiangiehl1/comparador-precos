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
const target = (o: Partial<CrawlTarget> = {}): CrawlTarget => ({ storeId: 'loja', url: 'https://www.loja.com/a-p1', tier: 'COLD', nextRunAt: NOW, lastModified: null, consecutiveErrors: 0, consecutiveNotFound: 0, status: 'ACTIVE', claimToken: null, ...o })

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

describeEach(factories)('lease com dono, lote e ciclo de vida — %s', (_n, make) => {
  const item = (n: number, lm: Date | null = null) => ({ storeId: 'loja', url: `https://www.loja.com/k${n}-p${n}`, lastModified: lm })

  it('save de quem perdeu o lease é descartado e não libera o lease do novo dono', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(1)], NOW)
    const [a] = await repo.claimDue(1, NOW, 60_000)
    const [b] = await repo.claimDue(1, at(2), 600_000) // lease de A expirou: B reclama
    expect(a?.claimToken).not.toBe(b?.claimToken)
    expect(await repo.save(scheduleAfterSuccess(a!, at(3), 0.5))).toBe(false)
    expect(await repo.claimDue(1, at(3), 60_000)).toHaveLength(0) // o lease de B continua de pé
    expect(await repo.save(scheduleAfterSuccess(b!, at(3), 0.5))).toBe(true)
  })
  it('save sem token (alvo que nunca foi reservado) é recusado', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(1)], NOW)
    expect(await repo.save(target({ url: item(1).url, claimToken: null }))).toBe(false)
  })
  it('release devolve o alvo sem mexer no agendamento', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(1)], NOW)
    const claimed = await repo.claimDue(1, NOW, 60_000)
    await repo.release(claimed)
    expect((await repo.claimDue(1, NOW, 60_000)).map((t) => t.url)).toEqual([item(1).url])
  })
  it('markGone tira o alvo da fila; só volta quando o sitemap traz lastModified mais novo', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(1, at(-100))], NOW)
    const [t] = await repo.claimDue(1, NOW, 60_000)
    expect(await repo.markGone({ ...t!, consecutiveErrors: 3 })).toBe(true)
    expect(await repo.claimDue(10, at(10_000), 60_000)).toHaveLength(0)
    expect(await repo.upsertDiscovered([item(1, at(-100))], at(20_000))).toEqual({ inserted: 0, advanced: 0 })
    expect(await repo.claimDue(10, at(20_000), 60_000)).toHaveLength(0)
    expect(await repo.upsertDiscovered([item(1, at(-50))], at(20_000))).toEqual({ inserted: 0, advanced: 1 })
    const back = await repo.claimDue(10, at(20_000), 60_000)
    expect(back.map((b) => [b.status, b.consecutiveErrors])).toEqual([['ACTIVE', 0]])
  })
  it('lastModified que avança durante a coleta não é empurrado para 24 h depois', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(1, at(-100))], NOW)
    const [t] = await repo.claimDue(1, NOW, 600_000)
    await repo.upsertDiscovered([item(1, at(-10))], at(1)) // o sitemap avançou com o alvo em coleta
    await repo.save(scheduleAfterSuccess(t!, at(2), 0.5)) // agenda ~24 h
    expect(await repo.claimDue(1, at(3), 60_000)).toHaveLength(1)
  })
  it('upsert em lote: URL repetida vale pela mais nova; 5000 URLs entram de uma vez e reprocessar não duplica', async () => {
    const repo = await make()
    expect(await repo.upsertDiscovered([item(1, at(-5)), item(1, at(-1)), item(1, null)], NOW)).toEqual({ inserted: 1, advanced: 0 })
    const many = Array.from({ length: 5000 }, (_, i) => item(100 + i))
    expect(await repo.upsertDiscovered(many, NOW)).toEqual({ inserted: 5000, advanced: 0 })
    expect(await repo.upsertDiscovered(many, at(1))).toEqual({ inserted: 0, advanced: 0 })
    expect(await repo.upsertDiscovered([item(1, at(-1))], at(1))).toEqual({ inserted: 0, advanced: 0 }) // igual: não avança
  })
  it('markGone é recusado se o sitemap avançou o lastModified durante a coleta (GONE obsoleto)', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(1, at(-100))], NOW)
    const [t] = await repo.claimDue(1, NOW, 600_000)
    await repo.upsertDiscovered([item(1, at(-5))], at(1)) // avançou com o alvo em coleta
    expect(await repo.markGone({ ...t!, consecutiveNotFound: 3 })).toBe(false)
    expect(await repo.save(scheduleAfterSuccess(t!, at(2), 0.5))).toBe(true) // o chamador cai no reagendamento
  })
  it('consecutiveNotFound é persistido e zerado pelo reagendamento de sucesso', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(1)], NOW)
    const [t] = await repo.claimDue(1, NOW, 60_000)
    await repo.save({ ...scheduleAfterFailure(t!, NOW, 0.5), consecutiveNotFound: 2 })
    const [again] = await repo.claimDue(1, at(60 * 24), 60_000)
    expect(again?.consecutiveNotFound).toBe(2)
    await repo.save(scheduleAfterSuccess(again!, at(60 * 24), 0.5))
    expect((await repo.claimDue(1, at(60 * 24 * 3), 60_000))[0]?.consecutiveNotFound).toBe(0)
  })
  it('setTier recusa tier inválido', async () => {
    const repo = await make()
    await repo.upsertDiscovered([item(1)], NOW)
    await expect(repo.setTier('loja', item(1).url, 'X' as never)).rejects.toThrow()
  })
})

describe('concorrência real entre sessões (Postgres)', () => {
  it('dois workers fazendo claimDue ao mesmo tempo nunca recebem o mesmo alvo', async () => {
    const { db, connect, close } = await createTestDb()
    closers.push(close)
    const repoA = new PostgresCrawlTargetRepository(connect())
    const repoB = new PostgresCrawlTargetRepository(connect())
    await new PostgresCrawlTargetRepository(db).upsertDiscovered(Array.from({ length: 300 }, (_, i) => ({ storeId: 'loja', url: `https://www.loja.com/c${i}-p${i}`, lastModified: null })), NOW)
    const rounds = await Promise.all([repoA.claimDue(100, NOW, 60_000), repoB.claimDue(100, NOW, 60_000), repoA.claimDue(100, NOW, 60_000), repoB.claimDue(100, NOW, 60_000)])
    const urls = rounds.flat().map((t) => t.url)
    expect(new Set(urls).size).toBe(urls.length)
    expect(urls.length).toBe(300)
  })
  it('syncs concorrentes com a mesma lista não dão deadlock nem duplicam', async () => {
    const { db, connect, close } = await createTestDb()
    closers.push(close)
    const items = Array.from({ length: 1500 }, (_, i) => ({ storeId: 'loja', url: `https://www.loja.com/s${i}-p${i}`, lastModified: at(-i) }))
    const reversed = [...items].reverse()
    const [r1, r2] = await Promise.all([new PostgresCrawlTargetRepository(connect()).upsertDiscovered(items, NOW), new PostgresCrawlTargetRepository(connect()).upsertDiscovered(reversed, NOW)])
    expect(r1.inserted + r2.inserted).toBe(1500)
    expect((await db.query('SELECT count(*)::int AS n FROM crawl_targets')).rows[0]).toEqual({ n: 1500 })
  })
  it('claimDue concorrente com upsertDiscovered não bloqueia nem perde alvos', async () => {
    const { db, connect, close } = await createTestDb()
    closers.push(close)
    const seed = new PostgresCrawlTargetRepository(db)
    const items = Array.from({ length: 500 }, (_, i) => ({ storeId: 'loja', url: `https://www.loja.com/m${i}-p${i}`, lastModified: at(-i - 10) }))
    await seed.upsertDiscovered(items, NOW)
    const newer = items.map((i) => ({ ...i, lastModified: at(-1) }))
    const [claimed] = await Promise.all([new PostgresCrawlTargetRepository(connect()).claimDue(500, NOW, 60_000), new PostgresCrawlTargetRepository(connect()).upsertDiscovered(newer, at(1))])
    expect(claimed.length).toBeLessThanOrEqual(500)
    expect((await db.query('SELECT count(*)::int AS n FROM crawl_targets')).rows[0]).toEqual({ n: 500 })
  })
})
