import { AlreadyExistsError, ConcurrencyError } from '../domain/errors.ts'
import type { OfferEventRecord } from '../domain/events.ts'
import type { ListingKey } from '../domain/listing-key.ts'
import { Offer, type OfferSnapshot } from '../domain/offer.ts'
import type { OfferRepository } from '../domain/offer-repository.ts'
import type { PricePoint } from '../domain/price-point.ts'

/** Repositório em memória: referência de comportamento para o adaptador Postgres. */
export class InMemoryOfferRepository implements OfferRepository {
  private readonly snapshots = new Map<string, OfferSnapshot>()
  private readonly points = new Map<string, Map<string, PricePoint>>()
  private readonly outbox = new Map<string, { record: OfferEventRecord; published: boolean }>()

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
    return [...this.outbox.values()].filter((e) => !e.published).slice(0, limit).map((e) => e.record)
  }

  async markEventsPublished(eventIds: string[]): Promise<void> {
    for (const id of eventIds) {
      const e = this.outbox.get(id)
      if (e) e.published = true
    }
  }

  private commit(offer: Offer): void {
    const c = offer.changes()
    const map = this.points.get(offer.key.value) ?? new Map<string, PricePoint>()
    for (const p of c.newPoints) map.set(`${p.at.getTime()}|${p.available}`, p) // idempotente por (at, available)
    for (const e of c.events) if (!this.outbox.has(e.eventId)) this.outbox.set(e.eventId, { record: e, published: false })
    this.points.set(offer.key.value, map)
    this.snapshots.set(offer.key.value, c.snapshot)
    offer.markPersisted(c.nextVersion)
  }
}
