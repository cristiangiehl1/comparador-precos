import { after, describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { describeEach } from '../../../test-support/each.ts'
import { createTestDb } from '@comparador/db'
import { Money, type SqlExecutor } from '@comparador/shared'
import {
  AlreadyExistsError, ConcurrencyError, InMemoryOfferRepository, ListingKey, Offer, PostgresOfferRepository,
  PublishPendingEvents, RecordObservedOffer, type Observation, type OfferEventRecord, type OfferRepository,
} from '../src/index.ts'

const KEY = ListingKey.of('mecadosjogos', 'https://www.mecadosjogos.com.br/cuco-cuco-p918')
const NOW = new Date(Date.UTC(2026, 11, 12, 15, 0))
const t = (m: number) => new Date(Date.UTC(2026, 11, 12, 12, m))
const obs = (to: number, at: Date, o: Partial<{ from: number; pix: number | null; available: boolean }> = {}): Observation => ({
  priceFrom: Money.ofCents(o.from ?? 7999), priceTo: Money.ofCents(to), pixPrice: o.pix === undefined ? null : o.pix === null ? null : Money.ofCents(o.pix),
  available: o.available ?? true, observedAt: at,
})
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const slowReads = (inner: OfferRepository): OfferRepository => ({
  findByKey: async (k) => { const o = await inner.findByKey(k); await sleep(10); return o },
  add: (o) => inner.add(o), save: (o) => inner.save(o), history: (k) => inner.history(k),
  pendingEvents: (n) => inner.pendingEvents(n), claimPendingEvents: (n, now, l) => inner.claimPendingEvents(n, now, l), releaseEvents: (ids, t, c) => inner.releaseEvents(ids, t, c), markEventsPublished: (ids, t) => inner.markEventsPublished(ids, t),
})

const closers: (() => Promise<void>)[] = []
after(async () => { for (const c of closers) await c() })

type Factory = () => Promise<{ repo: OfferRepository; db?: SqlExecutor }>
const factories: [string, Factory][] = [
  ['em memória', async () => ({ repo: new InMemoryOfferRepository() })],
  ['Postgres (Docker)', async () => { const { db, close } = await createTestDb(); closers.push(close); return { repo: new PostgresOfferRepository(db), db } }],
]

describeEach(factories)('contrato de OfferRepository — %s', (_name, make) => {
  it('add + findByKey preservam o estado; save incrementa a versão e preserva falhas/menor preço/vínculo', async () => {
    const { repo } = await make()
    const offer = Offer.firstObserved(KEY, obs(2910, t(0), { pix: 2619 }))
    await repo.add(offer)
    expect(offer.version).toBe(1)
    const loaded = (await repo.findByKey(KEY))!
    expect(loaded.snapshot()).toEqual(offer.snapshot())
    loaded.assignProduct('p-9', t(1))
    loaded.observe(obs(2000, t(2), { pix: null }))
    loaded.markFetchFailed(t(3))
    await repo.save(loaded)
    expect(loaded.version).toBe(2)
    expect((await repo.findByKey(KEY))!.snapshot()).toMatchObject({ version: 2, productId: 'p-9', lowestEffectiveCents: 2000, consecutiveFailures: 1 })
  })

  it('findByKey de oferta inexistente devolve null', async () => {
    expect(await (await make()).repo.findByKey(KEY)).toBeNull()
  })

  it('add duplicado lança AlreadyExistsError; add de agregado já persistido lança ConcurrencyError', async () => {
    const { repo } = await make()
    await repo.add(Offer.firstObserved(KEY, obs(100, t(0), { from: 100 })))
    await expect(repo.add(Offer.firstObserved(KEY, obs(100, t(0), { from: 100 })))).rejects.toThrow(AlreadyExistsError)
    const persisted = (await repo.findByKey(KEY))!
    await expect(repo.add(persisted)).rejects.toThrow(ConcurrencyError)
  })

  it('save com versão velha lança ConcurrencyError e não grava nada', async () => {
    const { repo } = await make()
    await repo.add(Offer.firstObserved(KEY, obs(5000, t(0), { from: 5000 })))
    const a = (await repo.findByKey(KEY))!
    const b = (await repo.findByKey(KEY))!
    a.observe(obs(4000, t(1), { from: 5000 }))
    await repo.save(a)
    b.observe(obs(1000, t(2), { from: 5000 }))
    await expect(repo.save(b)).rejects.toThrow(ConcurrencyError)
    expect(b.version).toBe(1) // não foi marcado como persistido
    expect((await repo.findByKey(KEY))!.current.priceTo.cents).toBe(4000)
    expect((await repo.history(KEY)).map((p) => p.priceTo.cents)).toEqual([5000, 4000])
  })

  it('histórico vem ordenado e é idempotente por (instante, disponibilidade), e ignora observação atrasada', async () => {
    const { repo } = await make()
    await repo.add(Offer.firstObserved(KEY, obs(5000, t(10), { from: 5000 })))
    const o = (await repo.findByKey(KEY))!
    o.observe(obs(3000, t(5), { from: 5000 })) // atrasada
    o.observe(obs(4000, t(20), { from: 5000 }))
    await repo.save(o)
    expect((await repo.history(KEY)).map((p) => p.priceTo.cents)).toEqual([5000, 4000])
  })

  it('outbox: eventos saem em ordem, só são marcados após o publisher confirmar, e sobrevivem à falha dele', async () => {
    const { repo } = await make()
    await repo.add(Offer.firstObserved(KEY, obs(2910, t(0), { pix: 2619 })))
    const o = (await repo.findByKey(KEY))!
    o.observe(obs(2000, t(1), { pix: null }))
    await repo.save(o)
    const delivered: OfferEventRecord[] = []
    let failing = true
    const relay = new PublishPendingEvents(repo, { publish: async (e) => { if (failing) throw new Error('fila fora'); delivered.push(...e) } }, { clock: { now: () => new Date() } })
    await expect(relay.execute()).rejects.toThrow('fila fora')
    failing = false
    // um evento por oferta por rodada (preserva a ordem); repete até esvaziar
    let total = 0
    for (let n = await relay.execute(); n > 0; n = await relay.execute()) total += n
    expect(total).toBe(3)
    expect(await relay.execute()).toBe(0)
    expect(delivered.map((e) => e.type)).toEqual(['PriceChanged', 'PriceChanged', 'NewLowestPrice'])
    expect(delivered[1]).toMatchObject({ previous: { cents: 2619 }, current: { cents: 2000 } })
    expect(new Set(delivered.map((e) => e.eventId)).size).toBe(delivered.length)
  })

  it('RecordObservedOffer: corrida de criação e de atualização converge sem perder menor preço nem duplicar histórico', async () => {
    const { repo } = await make()
    const record = new RecordObservedOffer(slowReads(repo), { now: () => NOW })
    const base = { storeId: 'mecadosjogos', url: KEY.url, priceFromCents: 5000, pixPriceCents: null, available: true }
    await Promise.all([record.execute({ ...base, priceToCents: 5000, observedAt: t(0) }), record.execute({ ...base, priceToCents: 5000, observedAt: t(0) })])
    expect(await repo.history(KEY)).toHaveLength(1)
    await Promise.all([record.execute({ ...base, priceToCents: 3000, observedAt: t(1) }), record.execute({ ...base, priceToCents: 4000, observedAt: t(2) })])
    const offer = (await repo.findByKey(KEY))!
    expect(offer.lowestEffectivePrice?.cents).toBe(3000)
    expect(offer.current.priceTo.cents).toBe(4000)
  })
})

describe('Postgres — atomicidade e constraints', () => {
  it('falha no meio da gravação (outbox) desfaz tudo e deixa o agregado reenviável', async () => {
    const { db, close } = await createTestDb()
    closers.push(close)
    const failing: SqlExecutor = {
      query: (sql, params) => db.query(sql, params),
      transaction: (fn) => db.transaction((tx) => fn({ query: (sql, params) => (/INSERT INTO outbox/.test(sql) ? Promise.reject(new Error('disco cheio')) : tx.query(sql, params)), transaction: tx.transaction })),
    }
    const offer = Offer.firstObserved(KEY, obs(2910, t(0)))
    await expect(new PostgresOfferRepository(failing).add(offer)).rejects.toThrow('disco cheio')
    expect(offer.version).toBe(0)
    expect(await new PostgresOfferRepository(db).findByKey(KEY)).toBeNull()
    expect((await db.query('SELECT 1 FROM price_points')).rowCount).toBe(0)
    await new PostgresOfferRepository(db).add(offer) // reenvio funciona
    expect(offer.version).toBe(1)
  })

  it('o banco recusa estado inválido mesmo que a aplicação erre (CHECKs)', async () => {
    const { db, close } = await createTestDb()
    closers.push(close)
    await new PostgresOfferRepository(db).add(Offer.firstObserved(KEY, obs(2910, t(0))))
    await expect(db.query('UPDATE offers SET price_to_cents = price_from_cents + 1')).rejects.toThrow()
    await expect(db.query('UPDATE offers SET price_to_cents = 0')).rejects.toThrow()
  })
})
