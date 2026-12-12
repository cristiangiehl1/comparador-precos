import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { Money } from '@comparador/shared'
import { InMemoryCrawlTargetRepository, StoreFetchError, type ObservedOffer, type StoreAdapter } from '@comparador/ingestion'
import { InMemoryManualMappings, InMemoryProductIndex, MatchListing } from '@comparador/matching'
import { AssignProductToOffer, InMemoryOfferRepository, ListingKey, Offer, ProductConflictError, PublishPendingEvents, RecordFetchFailure, RecordObservedOffer } from '@comparador/pricing'
import { InMemoryReviewQueue, RunCrawlCycle, classifyFailure } from '../src/index.ts'

const T0 = new Date(Date.UTC(2026, 11, 12, 12, 0))
const silent = { warn: () => {}, error: () => {} }
const url = (i: number) => `https://loja.com/jogo-${i}-p${i}`

function setup(status: number | 'ok', n: number, opts: { saveFails?: boolean } = {}) {
  let now = T0
  const clock = { now: () => now }
  const offers = new InMemoryOfferRepository()
  const targets = new InMemoryCrawlTargetRepository()
  if (opts.saveFails) { const s = targets.save.bind(targets); let first = true; targets.save = async (t) => { if (first) { first = false; throw new Error('db blip') } return s(t) } }
  const adapter: StoreAdapter = {
    storeId: 'loja',
    async fetchOffers(ref) {
      if (status !== 'ok') throw new StoreFetchError(`http ${status}`, 'loja', status)
      return [{ storeId: 'loja', sourceUrl: ref.url, title: 'Jogo', gtin: null, priceFrom: Money.ofCents(2000), priceTo: Money.ofCents(1000), pixPrice: null, available: true, observedAt: now } as ObservedOffer]
    },
  }
  const cycle = new RunCrawlCycle({
    targets, adapters: new Map([['loja', adapter]]), clock, logger: silent, random: () => 0.5, review: new InMemoryReviewQueue(),
    record: new RecordObservedOffer(offers, clock), fail: new RecordFetchFailure(offers, clock), assign: new AssignProductToOffer(offers, clock),
    match: new MatchListing(new InMemoryManualMappings(), new InMemoryProductIndex([])),
    publish: new PublishPendingEvents(offers, { publish: async () => {} }),
  })
  return { offers, targets, cycle, advance: (ms: number) => { now = new Date(now.getTime() + ms) }, n }
}
const seed = async (s: ReturnType<typeof setup>) => s.targets.upsertDiscovered(Array.from({ length: s.n }, (_, i) => ({ storeId: 'loja', url: url(i), lastModified: null })), T0)

describe('resiliência do ciclo', () => {
  it('classifica falhas', () => {
    expect(classifyFailure(new StoreFetchError('x', 's', 404))).toBe('GONE')
    expect(classifyFailure(new StoreFetchError('x', 's', 403))).toBe('BLOCKED')
    expect(classifyFailure(new StoreFetchError('x', 's', 429))).toBe('BLOCKED')
    expect(classifyFailure(new Error('boom'))).toBe('OTHER')
  })

  for (const status of [403, 429, 503]) {
    it(`loja bloqueando (${status}) em massa NÃO derruba as ofertas dela, mesmo após vários ciclos`, async () => {
      const ok = setup('ok', 12)
      await seed(ok)
      await ok.cycle.execute(100)
      const blocked = setup(status, 12)
      await seed(blocked)
      // reaproveita as ofertas já gravadas
      for (let i = 0; i < 12; i++) await blocked.offers.add(Offer.firstObserved(ListingKey.of('loja', url(i)), { priceFrom: Money.ofCents(2000), priceTo: Money.ofCents(1000), pixPrice: null, available: true, observedAt: T0 }))
      for (let c = 0; c < 4; c++) {
        blocked.advance(25 * 3_600_000)
        const s = await blocked.cycle.execute(100)
        expect(s.fetchFailed).toBe(12)
      }
      for (let i = 0; i < 12; i++) expect((await blocked.offers.findByKey(ListingKey.of('loja', url(i))))!.available).toBe(true)
    })
  }

  it('um save de alvo que falha não deixa o resto do lote preso nem impede a publicação', async () => {
    const t = setup('ok', 5, { saveFails: true })
    await seed(t)
    const s = await t.cycle.execute(100)
    expect(s.claimed).toBe(5)
    expect(s.ok).toBe(5)
    expect(s.internalErrors).toBe(1)
    expect(s.publishError).toBeNull()
  })

  it('vínculo automático que discorda do vínculo atual vai para revisão e não sobrescreve', async () => {
    const offers = new InMemoryOfferRepository()
    const clock = { now: () => T0 }
    const key = ListingKey.of('loja', url(1))
    const o = Offer.firstObserved(key, { priceFrom: Money.ofCents(2000), priceTo: Money.ofCents(1000), pixPrice: null, available: true, observedAt: T0 })
    o.assignProduct('A', T0)
    await offers.add(o)
    await expect(new AssignProductToOffer(offers, clock).execute({ storeId: 'loja', url: url(1), productId: 'B', at: T0 })).rejects.toBeInstanceOf(ProductConflictError)
    expect((await offers.findByKey(key))!.productId).toBe('A')
    await new AssignProductToOffer(offers, clock).execute({ storeId: 'loja', url: url(1), productId: 'B', at: T0, override: true })
    expect((await offers.findByKey(key))!.productId).toBe('B')
  })
})
