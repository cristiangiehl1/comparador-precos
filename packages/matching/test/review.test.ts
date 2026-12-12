import { after, describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { createTestDb } from '@comparador/db'
import type { ReviewEnqueue } from '../src/index.ts'
import { InMemoryManualMappings, InMemoryReviewRepository, PostgresManualMappings, PostgresReviewRepository, ReviewNotPendingError, type ManualMappings, type ReviewRepository } from '../src/index.ts'

const closers: (() => Promise<void>)[] = []
after(async () => { for (const c of closers) await c() })

const T = new Date(Date.UTC(2026, 11, 12))
const listing = { storeId: 'loja', url: 'https://www.loja.com/catan-p1#a', title: 'Catan', gtin: null }
const result: ReviewEnqueue['result'] = { kind: 'needs_review', reason: 'NAME_SIMILARITY', candidates: [{ productId: 'catan', score: 0.7 }], truncated: false }

const impls: [string, () => Promise<{ repo: ReviewRepository; mappings: ManualMappings }>][] = [
  ['em memória', async () => { const mappings = new InMemoryManualMappings(); return { repo: new InMemoryReviewRepository(mappings), mappings } }],
  ['Postgres', async () => { const t = await createTestDb(); closers.push(t.close); return { repo: new PostgresReviewRepository(t.db), mappings: new PostgresManualMappings(t.db) } }],
]

for (const [nome, make] of impls) {
  describe(`fila de revisão (${nome})`, () => {
    it('reprocessar o mesmo anúncio não duplica e atualiza a pendente', async () => {
      const { repo } = await make()
      await repo.enqueue({ listing, result })
      await repo.enqueue({ listing: { ...listing, url: 'https://loja.com/catan-p1' }, result: { kind: 'unmatched', reason: 'NO_GTIN' } })
      const p = await repo.pending(10)
      expect(p).toHaveLength(1)
      expect(p[0]!.result).toEqual({ kind: 'unmatched', reason: 'NO_GTIN' })
      expect(p[0]!.status).toBe('PENDING')
    })
    it('aprovar grava o mapeamento manual e tira da fila; reprocessar não reabre', async () => {
      const { repo, mappings } = await make()
      await repo.enqueue({ listing, result })
      await repo.approve('loja', listing.url, 'catan', 'ana', T)
      expect(await mappings.find('loja', listing.url)).toBe('catan')
      expect(await repo.pending(10)).toHaveLength(0)
      const r = await repo.find('loja', listing.url)
      expect(r).toMatchObject({ status: 'APPROVED', productId: 'catan', decidedBy: 'ana' })
      expect(r!.decidedAt).toEqual(T)
      await repo.enqueue({ listing, result }) // reprocessamento
      expect((await repo.find('loja', listing.url))!.status).toBe('APPROVED')
      expect(await repo.pending(10)).toHaveLength(0)
    })
    it('rejeitar encerra sem criar mapeamento', async () => {
      const { repo, mappings } = await make()
      await repo.enqueue({ listing, result })
      await repo.reject('loja', listing.url, 'ana', T)
      expect((await repo.find('loja', listing.url))!.status).toBe('REJECTED')
      expect(await mappings.find('loja', listing.url)).toBe(null)
    })
    it('decidir duas vezes ou algo inexistente é erro tipado', async () => {
      const { repo } = await make()
      await expect(repo.approve('loja', listing.url, 'catan', 'ana', T)).rejects.toBeInstanceOf(ReviewNotPendingError)
      await repo.enqueue({ listing, result })
      await repo.reject('loja', listing.url, 'ana', T)
      await expect(repo.approve('loja', listing.url, 'catan', 'bia', T)).rejects.toBeInstanceOf(ReviewNotPendingError)
      await expect(repo.reject('loja', listing.url, 'bia', T)).rejects.toBeInstanceOf(ReviewNotPendingError)
    })
    it('aprovação não deixa mapeamento se a revisão não estava pendente', async () => {
      const { repo, mappings } = await make()
      await expect(repo.approve('loja', listing.url, 'catan', 'ana', T)).rejects.toBeInstanceOf(ReviewNotPendingError)
      expect(await mappings.find('loja', listing.url)).toBe(null)
    })
  })
}

describe('PostgresReviewRepository: concorrência', () => {
  it('duas decisões simultâneas: só uma vence', async () => {
    const t = await createTestDb()
    closers.push(t.close)
    const a = new PostgresReviewRepository(t.db)
    await a.enqueue({ listing, result })
    const b = new PostgresReviewRepository(t.connect())
    const out = await Promise.allSettled([a.approve('loja', listing.url, 'catan', 'ana', T), b.approve('loja', listing.url, 'outro', 'bia', T)])
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1)
    expect(out.filter((o) => o.status === 'rejected')).toHaveLength(1)
  })
})
