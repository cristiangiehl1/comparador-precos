import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { Money } from '@comparador/shared'
import { createTestDb } from '@comparador/db'
import { Offer, ListingKey, PostgresOfferRepository, PublishPendingEvents, RecordObservedOffer, InMemoryOfferRepository } from '../src/index.ts'

const KEY = ListingKey.of('loja', 'https://loja.com/x-p1')
const t = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m))
const o = (cents: number, at: Date, available = true) => ({ priceFrom: Money.ofCents(20000), priceTo: Money.ofCents(cents), pixPrice: null, available, observedAt: at })

describe('correções da revisão', () => {
  it('observação atrasada não corrompe o histórico: o último ponto continua sendo o preço atual', () => {
    const off = Offer.firstObserved(KEY, o(10000, t(1)))
    off.observe(o(10000, t(3)))
    off.observe(o(9000, t(2))) // atrasada
    expect(off.current.priceTo.cents).toBe(10000)
    expect(off.changes().newPoints.map((p) => p.priceTo.cents)).toEqual([10000])
  })

  it('PriceChanged não se perde quando o preço muda durante a indisponibilidade', () => {
    const off = Offer.firstObserved(KEY, o(10000, t(0)))
    off.observe(o(9000, t(1), false))
    off.observe(o(9000, t(2), true))
    const prices = off.changes().events.filter((e) => e.type === 'PriceChanged').map((e) => (e as { current: Money }).current.cents)
    expect(prices).toEqual([10000, 9000])
  })

  it('leituras repetidas e idênticas não geram escrita', async () => {
    const repo = new InMemoryOfferRepository()
    const clock = { now: () => t(30) }
    const uc = new RecordObservedOffer(repo, clock)
    const input = { storeId: 'loja', url: 'https://loja.com/x-p1', priceFromCents: 2000, priceToCents: 1000, pixPriceCents: null, available: true }
    await uc.execute({ ...input, observedAt: t(1) })
    await uc.execute({ ...input, observedAt: t(2) })
    await uc.execute({ ...input, observedAt: t(3) })
    expect((await repo.findByKey(KEY))!.version).toBe(1)
  })

  it('relógio adiantado (dentro da tolerância) não faz leituras reais seguintes parecerem atrasadas', async () => {
    const repo = new InMemoryOfferRepository()
    let now = t(0)
    const uc = new RecordObservedOffer(repo, { now: () => now })
    const base = { storeId: 'loja', url: 'https://loja.com/x-p1', priceFromCents: 20000, pixPriceCents: null, available: true }
    await uc.execute({ ...base, priceToCents: 10000, observedAt: t(4) }) // +4 min no futuro
    now = t(1)
    await uc.execute({ ...base, priceToCents: 5000, observedAt: t(1) })
    expect((await repo.findByKey(KEY))!.current.priceTo.cents).toBe(5000)
  })

  it('evento que não decodifica vai para quarentena e não trava o relay', async () => {
    const { db, close } = await createTestDb()
    const repo = new PostgresOfferRepository(db)
    await repo.add(Offer.firstObserved(KEY, o(10000, t(0))))
    await db.query(`INSERT INTO outbox (event_id, listing_key, type, payload, occurred_at) VALUES ('ruim', 'k', 'Foo', '{"type":"Foo"}', now())`)
    const delivered: string[] = []
    const relay = new PublishPendingEvents(repo, { publish: async (e) => void delivered.push(...e.map((x) => x.eventId)) }, { clock: { now: () => new Date() } })
    expect(await relay.execute()).toBe(1)
    expect(delivered).toHaveLength(1)
    expect((await db.query('SELECT 1 FROM outbox WHERE dead_at IS NOT NULL')).rows).toHaveLength(1)
    expect(await relay.execute()).toBe(0)
    await close()
  })
})
