import { AlreadyExistsError, ConcurrencyError } from '../domain/errors.ts'
import type { OfferEventRecord } from '../domain/events.ts'
import type { ListingKey } from '../domain/listing-key.ts'
import { Offer, type OfferSnapshot } from '../domain/offer.ts'
import { randomUUID } from 'node:crypto'
import { MAX_DELIVERY_ATTEMPTS, type OfferRepository, type OutboxClaim } from '../domain/offer-repository.ts'
import type { PricePoint } from '../domain/price-point.ts'

interface OutboxEntry { record: OfferEventRecord; published: boolean; dead: boolean; attempts: number; claimedUntil: Date | null; token: string | null }

/** Repositório em memória: referência de comportamento para o adaptador Postgres. */
export class InMemoryOfferRepository implements OfferRepository {
  private readonly snapshots = new Map<string, OfferSnapshot>()
  private readonly points = new Map<string, Map<string, PricePoint>>()
  private readonly outbox = new Map<string, OutboxEntry>()

  async findByKey(key: ListingKey): Promise<Offer | null> {
    const s = this.snapshots.get(key.value)
    return s ? Offer.rehydrate(s) : null
  }

  async add(offer: Offer): Promise<void> {
    if (offer.version !== 0) throw new ConcurrencyError(offer.key.value) // já persistido: use save
    if (this.snapshots.has(offer.key.value)) throw new AlreadyExistsError(offer.key.value)
    this.commit(offer)
  }

  async save(offer: Offer): Promise<void> {
    const stored = this.snapshots.get(offer.key.value)
    if (!stored || stored.version !== offer.version) throw new ConcurrencyError(offer.key.value)
    this.commit(offer)
  }

  async history(key: ListingKey): Promise<PricePoint[]> {
    const list = [...(this.points.get(key.value)?.values() ?? [])]
    return list.sort((a, b) => a.at.getTime() - b.at.getTime()).map((p) => ({ ...p, at: new Date(p.at.getTime()) }))
  }

  async pendingEvents(limit: number): Promise<OfferEventRecord[]> {
    return [...this.outbox.values()].filter((e) => !e.published && !e.dead).slice(0, limit).map((e) => e.record)
  }

  async claimPendingEvents(limit: number, now: Date, leaseMs: number): Promise<OutboxClaim> {
    // só o evento mais antigo não publicado de cada oferta é elegível (ordem por oferta)
    const heads = new Map<string, OutboxEntry>()
    for (const e of this.outbox.values()) if (!e.published && !e.dead && !heads.has(e.record.listingKey)) heads.set(e.record.listingKey, e)
    const claimable = [...heads.values()].filter((e) => e.claimedUntil === null || e.claimedUntil <= now).slice(0, limit)
    const token = randomUUID()
    for (const e of claimable) {
      e.claimedUntil = new Date(now.getTime() + leaseMs)
      e.token = token
    }
    return { token, events: claimable.map((e) => e.record) }
  }

  async releaseEvents(eventIds: string[], token: string, countAttempt: boolean): Promise<void> {
    for (const id of eventIds) {
      const e = this.outbox.get(id)
      if (!e || e.token !== token || e.published) continue
      e.claimedUntil = null
      e.token = null
      if (countAttempt && ++e.attempts >= MAX_DELIVERY_ATTEMPTS) e.dead = true
    }
  }

  async markEventsPublished(eventIds: string[], token: string): Promise<void> {
    for (const id of eventIds) {
      const e = this.outbox.get(id)
      if (e && e.token === token && !e.published) {
        e.published = true
        e.claimedUntil = null
        e.token = null
      }
    }
  }

  private commit(offer: Offer): void {
    const c = offer.changes()
    const map = this.points.get(offer.key.value) ?? new Map<string, PricePoint>()
    for (const p of c.newPoints) map.set(`${p.at.getTime()}|${p.available}`, p) // idempotente por (at, available)
    for (const e of c.events) if (!this.outbox.has(e.eventId)) this.outbox.set(e.eventId, { record: e, published: false, dead: false, attempts: 0, claimedUntil: null, token: null })
    this.points.set(offer.key.value, map)
    this.snapshots.set(offer.key.value, c.snapshot)
    offer.markPersisted(c.nextVersion)
  }
}
