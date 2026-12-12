import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import {
  AssignProductToOffer, ConcurrencyError, InMemoryOfferRepository, InvalidObservationError, ListingKey,
  PublishPendingEvents, RecordFetchFailure, RecordObservedOffer, type OfferEventRecord, type OfferRepository,
} from '../src/index.ts'

const URL1 = 'https://www.mecadosjogos.com.br/cuco-cuco-p918'
const KEY = ListingKey.of('mecadosjogos', URL1)
const NOW = new Date(Date.UTC(2026, 11, 12, 15, 0))
const clock = { now: () => NOW }
const t = (m: number) => new Date(Date.UTC(2026, 11, 12, 12, m))
const base = { storeId: 'mecadosjogos', url: URL1, priceFromCents: 7999, priceToCents: 2910, pixPriceCents: 2619, available: true }

function setup(repo: OfferRepository = new InMemoryOfferRepository()) {
  return { repo, record: new RecordObservedOffer(repo, clock), fail: new RecordFetchFailure(repo, clock), assign: new AssignProductToOffer(repo, clock) }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Repositório que atrasa a leitura, para forçar corridas read-modify-write. */
function slowReads(inner: InMemoryOfferRepository): OfferRepository {
  return {
    findByKey: async (k) => { const o = await inner.findByKey(k); await sleep(10); return o },
    add: (o) => inner.add(o), save: (o) => inner.save(o), history: (k) => inner.history(k),
    pendingEvents: (n) => inner.pendingEvents(n), claimPendingEvents: (n, now, l) => inner.claimPendingEvents(n, now, l), releaseEvents: (ids, t, c) => inner.releaseEvents(ids, t, c), markEventsPublished: (ids, t) => inner.markEventsPublished(ids, t),
  }
}

describe('RecordObservedOffer', () => {
  it('cria na primeira vez e só acrescenta histórico quando o preço muda', async () => {
    const { repo, record } = setup()
    await record.execute({ ...base, observedAt: t(0) })
    await record.execute({ ...base, observedAt: t(10) })
    await record.execute({ ...base, priceToCents: 2500, pixPriceCents: 2250, observedAt: t(20) })
    expect(await repo.history(KEY)).toHaveLength(2)
  })

  it('leitura com "de" < "por" é normalizada e gravada, não perdida', async () => {
    const { repo, record } = setup()
    await record.execute({ ...base, priceFromCents: 100, observedAt: t(0) })
    expect((await repo.findByKey(KEY))?.current.priceTo.cents).toBe(2910)
  })

  it('rejeita preço zero e data no futuro, sem gravar nada', async () => {
    const { repo, record } = setup()
    await expect(record.execute({ ...base, priceToCents: 0, pixPriceCents: null, observedAt: t(0) })).rejects.toThrow(InvalidObservationError)
    await expect(record.execute({ ...base, observedAt: new Date(Date.UTC(2099, 0, 1)) })).rejects.toThrow(/futuro/)
    expect(await repo.findByKey(KEY)).toBeNull()
  })

  it('corrida: duas leituras simultâneas não perdem o menor preço nem duplicam a criação', async () => {
    const inner = new InMemoryOfferRepository()
    const { record } = setup(slowReads(inner))
    await Promise.all([
      record.execute({ ...base, priceToCents: 5000, priceFromCents: 5000, pixPriceCents: null, observedAt: t(0) }),
      record.execute({ ...base, priceToCents: 5000, priceFromCents: 5000, pixPriceCents: null, observedAt: t(0) }),
    ])
    expect(await inner.history(KEY)).toHaveLength(1)
    await Promise.all([
      record.execute({ ...base, priceToCents: 3000, priceFromCents: 5000, pixPriceCents: null, observedAt: t(1) }),
      record.execute({ ...base, priceToCents: 4000, priceFromCents: 5000, pixPriceCents: null, observedAt: t(2) }),
    ])
    const offer = await inner.findByKey(KEY)
    expect(offer?.lowestEffectivePrice?.cents).toBe(3000)
    expect(offer?.current.priceTo.cents).toBe(4000)
  })

  it('save com versão velha lança ConcurrencyError', async () => {
    const { repo, record } = setup()
    await record.execute({ ...base, observedAt: t(0) })
    const a = (await repo.findByKey(KEY))!
    const b = (await repo.findByKey(KEY))!
    a.observe({ ...a.current, priceTo: a.current.priceTo, observedAt: t(5) })
    await repo.save(a)
    await expect(repo.save(b)).rejects.toThrow(ConcurrencyError)
  })
})

describe('Outbox', () => {
  it('eventos ficam no outbox e só saem após o publisher confirmar; falha do publisher não os perde', async () => {
    const { repo, record } = setup()
    await record.execute({ ...base, observedAt: t(0) })
    const delivered: OfferEventRecord[] = []
    let failing = true
    const relay = new PublishPendingEvents(repo, { publish: async (e) => { if (failing) throw new Error('fila fora'); delivered.push(...e) } }, { clock: { now: () => new Date() } })
    await expect(relay.execute()).rejects.toThrow('fila fora')
    expect((await repo.pendingEvents(10)).length).toBeGreaterThan(0)
    failing = false
    expect(await relay.execute()).toBeGreaterThan(0)
    expect(await repo.pendingEvents(10)).toHaveLength(0)
    expect(new Set(delivered.map((e) => e.eventId)).size).toBe(delivered.length)
  })
})

describe('RecordFetchFailure / AssignProductToOffer', () => {
  it('falha em oferta desconhecida é ignorada; 3 falhas tornam indisponível; 404 é imediato', async () => {
    const { repo, record, fail } = setup()
    await fail.execute({ storeId: 'mecadosjogos', url: URL1, at: t(0) })
    expect(await repo.findByKey(KEY)).toBeNull()
    await record.execute({ ...base, observedAt: t(1) })
    for (let i = 0; i < 3; i++) await fail.execute({ storeId: 'mecadosjogos', url: URL1, at: t(2 + i) })
    expect((await repo.findByKey(KEY))?.available).toBe(false)

    await record.execute({ ...base, observedAt: t(10) })
    await fail.execute({ storeId: 'mecadosjogos', url: URL1, at: t(11), reason: 'NOT_FOUND' })
    expect((await repo.findByKey(KEY))?.available).toBe(false)
  })

  it('vínculo concorrente com leitura não é sobrescrito', async () => {
    const inner = new InMemoryOfferRepository()
    const { record, assign } = setup(slowReads(inner))
    await record.execute({ ...base, observedAt: t(0) })
    await Promise.all([
      assign.execute({ storeId: 'mecadosjogos', url: URL1, productId: 'p-9', at: t(1) }),
      record.execute({ ...base, priceToCents: 2000, pixPriceCents: null, observedAt: t(2) }),
    ])
    const offer = await inner.findByKey(KEY)
    expect(offer?.productId).toBe('p-9')
    expect(offer?.current.priceTo.cents).toBe(2000)
  })

  it('vincular jogo a oferta inexistente falha', async () => {
    await expect(setup().assign.execute({ storeId: 'x', url: 'https://x.com/a', productId: 'p', at: t(0) })).rejects.toThrow()
  })
})
