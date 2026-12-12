import type { SqlExecutor } from '@comparador/shared'
import { Money } from '@comparador/shared'
import { AlreadyExistsError, ConcurrencyError } from '../domain/errors.ts'
import type { OfferEventRecord } from '../domain/events.ts'
import type { ListingKey } from '../domain/listing-key.ts'
import { Offer, type OfferChanges, type OfferSnapshot } from '../domain/offer.ts'
import type { OfferRepository } from '../domain/offer-repository.ts'
import type { PricePoint } from '../domain/price-point.ts'
import { decodeEvent, encodeEvent } from './event-codec.ts'

interface OfferRow {
  store_id: string
  url: string
  version: number
  product_id: string | null
  price_from_cents: number
  price_to_cents: number
  pix_price_cents: number | null
  available: boolean
  observed_at: Date | string
  last_event_at: Date | string
  lowest_effective_cents: number | null
  consecutive_failures: number
  incarnation: number | string
  last_notified_cents: number | null
}

const iso = (v: Date | string): string => (v instanceof Date ? v : new Date(v)).toISOString()

/**
 * Adaptador Postgres da porta OfferRepository (contrato documentado na interface):
 * snapshot + pontos + outbox na MESMA transação; concorrência otimista por `version` no UPDATE;
 * criação protegida pela PK; pontos e eventos idempotentes (ON CONFLICT DO NOTHING).
 * O agregado só é marcado como persistido DEPOIS do COMMIT.
 */
export class PostgresOfferRepository implements OfferRepository {
    private readonly db: SqlExecutor
  constructor(db: SqlExecutor) {
    this.db = db}

  async findByKey(key: ListingKey): Promise<Offer | null> {
    const { rows } = await this.db.query<OfferRow>('SELECT * FROM offers WHERE listing_key = $1', [key.value])
    const r = rows[0]
    if (!r) return null
    const snapshot: OfferSnapshot = {
      storeId: r.store_id,
      url: r.url,
      version: r.version,
      productId: r.product_id,
      priceFromCents: r.price_from_cents,
      priceToCents: r.price_to_cents,
      pixPriceCents: r.pix_price_cents,
      available: r.available,
      observedAt: iso(r.observed_at),
      lastEventAt: iso(r.last_event_at),
      lowestEffectiveCents: r.lowest_effective_cents,
      consecutiveFailures: r.consecutive_failures,
      incarnation: Number(r.incarnation),
      lastNotifiedCents: r.last_notified_cents,
    }
    return Offer.rehydrate(snapshot)
  }

  async add(offer: Offer): Promise<void> {
    if (offer.version !== 0) throw new ConcurrencyError(offer.key.value)
    const c = offer.changes()
    await this.db.transaction(async (tx) => {
      const s = c.snapshot
      const res = await tx.query(
        `INSERT INTO offers (listing_key, store_id, url, version, product_id, price_from_cents, price_to_cents, pix_price_cents,
                             available, observed_at, last_event_at, lowest_effective_cents, consecutive_failures, incarnation, last_notified_cents)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         ON CONFLICT (listing_key) DO NOTHING`,
        [offer.key.value, s.storeId, s.url, s.version, s.productId, s.priceFromCents, s.priceToCents, s.pixPriceCents, s.available, s.observedAt, s.lastEventAt, s.lowestEffectiveCents, s.consecutiveFailures, s.incarnation, s.lastNotifiedCents],
      )
      if (res.rowCount === 0) throw new AlreadyExistsError(offer.key.value)
      await this.appendSideEffects(tx, offer.key.value, c)
    })
    offer.markPersisted(c.nextVersion)
  }

  async save(offer: Offer): Promise<void> {
    const c = offer.changes()
    await this.db.transaction(async (tx) => {
      const s = c.snapshot
      const res = await tx.query(
        `UPDATE offers SET version = $2, product_id = $3, price_from_cents = $4, price_to_cents = $5, pix_price_cents = $6,
                           available = $7, observed_at = $8, last_event_at = $9, lowest_effective_cents = $10,
                           consecutive_failures = $11, last_notified_cents = $13, updated_at = now()
         WHERE listing_key = $1 AND version = $12`,
        [offer.key.value, s.version, s.productId, s.priceFromCents, s.priceToCents, s.pixPriceCents, s.available, s.observedAt, s.lastEventAt, s.lowestEffectiveCents, s.consecutiveFailures, c.expectedVersion, s.lastNotifiedCents],
      )
      if (res.rowCount === 0) throw new ConcurrencyError(offer.key.value)
      await this.appendSideEffects(tx, offer.key.value, c)
    })
    offer.markPersisted(c.nextVersion)
  }

  async history(key: ListingKey): Promise<PricePoint[]> {
    const { rows } = await this.db.query<{ at: Date | string; available: boolean; price_from_cents: number; price_to_cents: number; pix_price_cents: number | null }>(
      'SELECT at, available, price_from_cents, price_to_cents, pix_price_cents FROM price_points WHERE listing_key = $1 ORDER BY at, available',
      [key.value],
    )
    return rows.map((r) => ({
      at: new Date(iso(r.at)),
      available: r.available,
      priceFrom: Money.ofCents(r.price_from_cents),
      priceTo: Money.ofCents(r.price_to_cents),
      pixPrice: r.pix_price_cents === null ? null : Money.ofCents(r.pix_price_cents),
    }))
  }

  async pendingEvents(limit: number): Promise<OfferEventRecord[]> {
    const { rows } = await this.db.query<{ event_id: string; payload: Record<string, unknown> | string }>(
      'SELECT event_id, payload FROM outbox WHERE published_at IS NULL AND dead_at IS NULL ORDER BY seq LIMIT $1',
      [limit],
    )
    const out: OfferEventRecord[] = []
    const poison: string[] = []
    for (const r of rows) {
      try {
        out.push(decodeEvent(typeof r.payload === 'string' ? (JSON.parse(r.payload) as Record<string, unknown>) : r.payload))
      } catch {
        poison.push(r.event_id) // evento que não decodifica não pode travar a fila: vai para quarentena (dead_at)
      }
    }
    if (poison.length > 0) await this.db.query('UPDATE outbox SET dead_at = now() WHERE event_id = ANY($1::text[])', [poison])
    return out
  }

  async markEventsPublished(eventIds: string[]): Promise<void> {
    if (eventIds.length === 0) return
    await this.db.query('UPDATE outbox SET published_at = now() WHERE event_id = ANY($1::text[]) AND published_at IS NULL', [eventIds])
  }

  private async appendSideEffects(tx: SqlExecutor, listingKey: string, c: OfferChanges): Promise<void> {
    for (const p of c.newPoints) {
      await tx.query(
        `INSERT INTO price_points (listing_key, at, available, price_from_cents, price_to_cents, pix_price_cents)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (listing_key, at, available) DO NOTHING`,
        [listingKey, p.at.toISOString(), p.available, p.priceFrom.cents, p.priceTo.cents, p.pixPrice?.cents ?? null],
      )
    }
    for (const e of c.events) {
      await tx.query(
        `INSERT INTO outbox (event_id, listing_key, type, payload, occurred_at) VALUES ($1,$2,$3,$4::jsonb,$5)
         ON CONFLICT (event_id) DO NOTHING`,
        [e.eventId, listingKey, e.type, JSON.stringify(encodeEvent(e)), e.at.toISOString()],
      )
    }
  }
}
