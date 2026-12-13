import { after, describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { createTestDb } from '@comparador/db'
import { InMemoryManualMappings, InMemoryReviewRepository, PostgresReviewRepository, type ReviewRepository } from '@comparador/matching'
import { AssignProductToOffer, InMemoryOfferRepository, ListingKey, Offer } from '@comparador/pricing'
import { Money } from '@comparador/shared'
import { applyReviewDecisions } from '../src/apply-review-decisions.ts'

const closers: (() => Promise<void>)[] = []
after(async () => { for (const c of closers) await c() })

const T0 = new Date(Date.UTC(2026, 11, 12, 12))
const clock = { now: () => T0 }
const silent = { info: () => {}, warn: () => {}, error: () => {} }
const URL1 = 'https://loja.com/catan-p1'
const obs = { priceFrom: Money.ofCents(2000), priceTo: Money.ofCents(1000), pixPrice: null, available: true, observedAt: new Date(T0.getTime() - 60_000) }
const item = { listing: { storeId: 'loja', url: URL1, title: 'Catan', gtin: null }, result: { kind: 'unmatched', reason: 'NO_GTIN' } as const }

const makers: [string, () => Promise<ReviewRepository>][] = [
  ['em memória', async () => new InMemoryReviewRepository(new InMemoryManualMappings())],
  ['Postgres', async () => { const t = await createTestDb(); closers.push(t.close); return new PostgresReviewRepository(t.db) }],
]

for (const [nome, make] of makers) {
  describe(`aplicação da decisão humana (${nome})`, () => {
    it('vincula com override (troca vínculo automático errado), marca como aplicada e é idempotente', async () => {
      const reviews = await make()
      const offers = new InMemoryOfferRepository()
      const o = Offer.firstObserved(ListingKey.of('loja', URL1), obs)
      o.assignProduct('jogo-errado', T0)
      await offers.add(o)
      await reviews.enqueue(item)
      await reviews.approve('loja', URL1, 'catan', 'ana', T0)
      const deps = { reviews, assign: new AssignProductToOffer(offers, clock), clock, logger: silent }
      expect(await applyReviewDecisions(deps)).toEqual({ applied: 1, offerMissing: 0, failed: 0 })
      expect((await offers.findByKey(ListingKey.of('loja', URL1)))!.productId).toBe('catan')
      expect((await reviews.find('loja', URL1))!.appliedAt).toEqual(T0)
      expect(await applyReviewDecisions(deps)).toEqual({ applied: 0, offerMissing: 0, failed: 0 })
    })
    it('oferta ainda inexistente: decisão continua pendente e é aplicada quando a oferta surge', async () => {
      const reviews = await make()
      const offers = new InMemoryOfferRepository()
      await reviews.enqueue(item)
      await reviews.approve('loja', URL1, 'catan', 'ana', T0)
      const deps = { reviews, assign: new AssignProductToOffer(offers, clock), clock, logger: silent }
      expect(await applyReviewDecisions(deps)).toEqual({ applied: 0, offerMissing: 1, failed: 0 })
      expect(await reviews.approvedNotApplied(10)).toHaveLength(1)
      await offers.add(Offer.firstObserved(ListingKey.of('loja', URL1), obs))
      expect((await applyReviewDecisions(deps)).applied).toBe(1)
    })
    it('erro em um item não impede os demais nem marca o item com erro como aplicado', async () => {
      const reviews = await make()
      for (const n of [1, 2]) {
        const u = `https://loja.com/j${n}-p${n}`
        await reviews.enqueue({ ...item, listing: { ...item.listing, url: u } })
        await reviews.approve('loja', u, 'catan', 'ana', T0)
      }
      let calls = 0
      const assign = { execute: async () => { if (calls++ === 0) throw new Error('db blip') } }
      const r = await applyReviewDecisions({ reviews, assign, clock, logger: silent })
      expect(r).toEqual({ applied: 1, offerMissing: 0, failed: 1 })
      expect(await reviews.approvedNotApplied(10)).toHaveLength(1)
    })
    it('itens sem oferta não bloqueiam os mais novos (sem starvation)', async () => {
      const reviews = await make()
      const offers = new InMemoryOfferRepository()
      for (let n = 0; n < 5; n++) {
        const u = `https://loja.com/j${n}-p${n}`
        await reviews.enqueue({ ...item, listing: { ...item.listing, url: u } })
        await reviews.approve('loja', u, 'catan', 'ana', new Date(T0.getTime() + n * 1000))
      }
      await offers.add(Offer.firstObserved(ListingKey.of('loja', 'https://loja.com/j4-p4'), obs)) // só a MAIS NOVA tem oferta
      const deps = { reviews, assign: new AssignProductToOffer(offers, clock), clock, logger: silent }
      expect(await applyReviewDecisions(deps, 2)).toEqual({ applied: 0, offerMissing: 2, failed: 0 }) // lote de 2: p0 e p1 falham e vão para o fim
      expect(await applyReviewDecisions(deps, 2)).toEqual({ applied: 0, offerMissing: 2, failed: 0 }) // p2 e p3
      expect(await applyReviewDecisions(deps, 2)).toMatchObject({ applied: 1 }) // p4 chega a ser tentada
    })
    it('rejeitadas e pendentes não são aplicadas', async () => {
      const reviews = await make()
      await reviews.enqueue(item)
      await reviews.enqueue({ ...item, listing: { ...item.listing, url: 'https://loja.com/b-p2' } })
      await reviews.reject('loja', 'https://loja.com/b-p2', 'ana', T0)
      expect(await reviews.approvedNotApplied(10)).toEqual([])
    })
  })
}
