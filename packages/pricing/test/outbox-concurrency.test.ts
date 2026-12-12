import { after, describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { createTestDb } from '@comparador/db'
import { Money } from '@comparador/shared'
import { InMemoryOfferRepository, ListingKey, Offer, PostgresOfferRepository, PublishPendingEvents, type OfferEventRecord, type OfferRepository } from '../src/index.ts'

const closers: (() => Promise<void>)[] = []
after(async () => { for (const c of closers) await c() })

const T0 = new Date(Date.UTC(2026, 0, 1))
const obs = (cents: number, min: number) => ({ priceFrom: Money.ofCents(20000), priceTo: Money.ofCents(cents), pixPrice: null, available: true, observedAt: new Date(T0.getTime() + min * 60_000) })
const keyOf = (i: number) => ListingKey.of('loja', `https://loja.com/j${i}-p${i}`)

/** Cria `listings` ofertas, cada uma com `changes` mudanças de preço (=> vários eventos por oferta). */
async function seed(repo: OfferRepository, listings: number, changes: number): Promise<void> {
  for (let i = 0; i < listings; i++) {
    const o = Offer.firstObserved(keyOf(i), obs(10000, 0))
    await repo.add(o)
    for (let c = 1; c <= changes; c++) {
      o.observe(obs(10000 - c * 10, c))
      await repo.save(o)
    }
  }
}

const versionOf = (e: OfferEventRecord): number => Number(e.eventId.split('#').at(-2))

function relayInto(repo: OfferRepository, sink: OfferEventRecord[], clock: { now(): Date }, opts: { fail?: () => boolean; delayMs?: number } = {}) {
  return new PublishPendingEvents(repo, {
    publish: async (batch) => {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs))
      if (opts.fail?.()) throw new Error('fila fora')
      sink.push(...batch)
    },
  }, { clock, batchSize: 7, leaseMs: 60_000 })
}

async function drain(relays: PublishPendingEvents[]): Promise<void> {
  for (let guard = 0; guard < 200; guard++) {
    const done = await Promise.all(relays.map((r) => r.execute()))
    if (done.every((n) => n === 0)) return
  }
  throw new Error('relays não esvaziaram o outbox')
}

describe('relay do outbox com vários relays (Postgres real)', () => {
  it('relays concorrentes entregam cada evento uma única vez e na ordem por oferta', async () => {
    const { db, connect, close } = await createTestDb()
    closers.push(close)
    await seed(new PostgresOfferRepository(db), 12, 6)
    const sink: OfferEventRecord[] = []
    const clock = { now: () => new Date() }
    await drain([1, 2, 3].map(() => relayInto(new PostgresOfferRepository(connect()), sink, clock, { delayMs: 5 })))
    const ids = sink.map((e) => e.eventId)
    expect(new Set(ids).size).toBe(ids.length) // sem duplicata
    expect(ids.length).toBe(12 * (1 + 2 * 6)) // por mudança: PriceChanged + NewLowestPrice
    for (let i = 0; i < 12; i++) {
      const versions = sink.filter((e) => e.listingKey === keyOf(i).value).map(versionOf)
      expect(versions).toEqual([...versions].sort((a, b) => a - b)) // ordem por oferta preservada
    }
    expect((await db.query('SELECT count(*)::int AS n FROM outbox WHERE published_at IS NULL')).rows[0]).toEqual({ n: 0 })
  })

  it('publisher que falha devolve o lote: nada se perde e o próximo relay entrega', async () => {
    const { db, connect, close } = await createTestDb()
    closers.push(close)
    await seed(new PostgresOfferRepository(db), 3, 2)
    const sink: OfferEventRecord[] = []
    const clock = { now: () => new Date() }
    let failing = true
    const flaky = relayInto(new PostgresOfferRepository(connect()), sink, clock, { fail: () => failing })
    await expect(flaky.execute()).rejects.toThrow('fila fora')
    expect(sink).toHaveLength(0)
    failing = false
    await drain([flaky])
    expect(sink.length).toBe(3 * (1 + 2 * 2))
  })

  it('lease vencido (relay que morreu) devolve o evento à fila', async () => {
    const { db, close } = await createTestDb()
    closers.push(close)
    const repo = new PostgresOfferRepository(db)
    await seed(repo, 1, 0)
    const t = new Date()
    expect((await repo.claimPendingEvents(10, t, 1000)).events).toHaveLength(1)
    expect((await repo.claimPendingEvents(10, new Date(t.getTime() + 500), 1000)).events).toHaveLength(0) // ainda reservado
    expect((await repo.claimPendingEvents(10, new Date(t.getTime() + 1500), 1000)).events).toHaveLength(1) // lease venceu
  })
})

describe('relay do outbox (em memória: mesmo contrato)', () => {
  it('mesma garantia de ordem por oferta e entrega única', async () => {
    const repo = new InMemoryOfferRepository()
    await seed(repo, 5, 4)
    const sink: OfferEventRecord[] = []
    await drain([relayInto(repo, sink, { now: () => new Date() }), relayInto(repo, sink, { now: () => new Date() })])
    expect(new Set(sink.map((e) => e.eventId)).size).toBe(sink.length)
    for (let i = 0; i < 5; i++) {
      const v = sink.filter((e) => e.listingKey === keyOf(i).value).map(versionOf)
      expect(v).toEqual([...v].sort((a, b) => a - b))
    }
  })
})

describe('fencing e quarentena do outbox', () => {
  for (const [nome, make] of [
    ['em memória', async () => ({ repo: new InMemoryOfferRepository() as OfferRepository, close: async () => {} })],
    ['Postgres', async () => { const { db, close } = await createTestDb(); return { repo: new PostgresOfferRepository(db) as OfferRepository, close } }],
  ] as const) {
    it(`relay que perdeu o lease não confirma nem solta o evento do novo dono (${nome})`, async () => {
      const { repo, close } = await make()
      try {
        await seed(repo, 1, 0)
        const t = new Date()
        const a = await repo.claimPendingEvents(10, t, 1000)
        const b = await repo.claimPendingEvents(10, new Date(t.getTime() + 1500), 1000) // lease de A venceu
        expect(b.events).toHaveLength(1)
        await repo.releaseEvents(a.events.map((e) => e.eventId), a.token, false) // zumbi A tenta soltar
        await repo.markEventsPublished(a.events.map((e) => e.eventId), a.token) // e confirmar
        expect((await repo.claimPendingEvents(10, new Date(t.getTime() + 1600), 1000)).events).toHaveLength(0) // o lease de B continua
        await repo.markEventsPublished(b.events.map((e) => e.eventId), b.token)
        expect((await repo.claimPendingEvents(10, new Date(t.getTime() + 9999), 1000)).events).toHaveLength(0) // publicado de verdade
      } finally { await close() }
    })
    it(`evento que o broker sempre rejeita vai para quarentena e não trava os outros (${nome})`, async () => {
      const { repo, close } = await make()
      try {
        await seed(repo, 6, 0) // 6 ofertas, 1 evento cada
        const delivered: string[] = []
        const relay = new PublishPendingEvents(repo, {
          publish: async (batch) => {
            if (batch.some((e) => e.listingKey === keyOf(0).value)) throw new Error('payload rejeitado')
            delivered.push(...batch.map((e) => e.listingKey))
          },
        }, { clock: { now: () => new Date() }, batchSize: 3, leaseMs: 60_000 })
        for (let i = 0; i < 30; i++) await relay.execute().catch(() => {})
        expect(new Set(delivered).size).toBe(5) // as outras 5 ofertas saíram
        expect(delivered).not.toContain(keyOf(0).value)
        expect(await repo.claimPendingEvents(10, new Date(), 1000).then((c) => c.events)).toHaveLength(0) // a rejeitada foi para quarentena
      } finally { await close() }
    })
    it(`indisponibilidade do destino (tudo falha) não pune nenhum evento (${nome})`, async () => {
      const { repo, close } = await make()
      try {
        await seed(repo, 2, 0)
        let down = true
        const sink: string[] = []
        const relay = new PublishPendingEvents(repo, { publish: async (b) => { if (down) throw new Error('broker fora'); sink.push(...b.map((e) => e.eventId)) } }, { clock: { now: () => new Date() } })
        for (let i = 0; i < 12; i++) await expect(relay.execute()).rejects.toThrow('broker fora')
        down = false
        expect(await relay.execute()).toBe(2)
        expect(sink).toHaveLength(2)
      } finally { await close() }
    })
  }
})
