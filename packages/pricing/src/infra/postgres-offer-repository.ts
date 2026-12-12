import type { SqlExecutor } from '@comparador/shared'
import { randomUUID } from 'node:crypto'
import { Money } from '@comparador/shared'
import { AlreadyExistsError, ConcurrencyError } from '../domain/errors.ts'
import type { OfferEventRecord } from '../domain/events.ts'
import type { ListingKey } from '../domain/listing-key.ts'
import { Offer, type OfferChanges, type OfferSnapshot } from '../domain/offer.ts'
import { MAX_DELIVERY_ATTEMPTS, type OfferRepository, type OutboxClaim } from '../domain/offer-repository.ts'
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

  async claimPendingEvents(limit: number, now: Date, leaseMs: number): Promise<OutboxClaim> {
    // Só a "cabeça" de cada oferta (evento não publicado mais antigo) é elegível: preserva a ordem por oferta mesmo
    // com relays concorrentes. A cabeça é achada por min(seq) por oferta (usa outbox_listing_idx; custo ~ lote, não ~ backlog),
    // e published_at/dead_at são rechecados no WHERE externo porque o lock revalida a linha (EvalPlanQual) mas não a subquery.
    const token = randomUUID()
    const { rows } = await this.db.query<{ seq: number | string; event_id: string; payload: Record<string, unknown> | string }>(
      `UPDATE outbox SET claimed_until = $2::timestamptz + make_interval(secs => $3::double precision), claim_token = $4
       FROM (
         SELECT o.seq FROM outbox o
         WHERE o.published_at IS NULL AND o.dead_at IS NULL
           AND (o.claimed_until IS NULL OR o.claimed_until <= $2::timestamptz)
           AND o.seq = (SELECT min(p.seq) FROM outbox p WHERE p.listing_key = o.listing_key AND p.published_at IS NULL AND p.dead_at IS NULL)
         ORDER BY o.seq
         LIMIT $1
         FOR UPDATE OF o SKIP LOCKED) due
       WHERE outbox.seq = due.seq AND outbox.published_at IS NULL AND outbox.dead_at IS NULL
       RETURNING outbox.seq, outbox.event_id, outbox.payload`,
      [limit, now.toISOString(), leaseMs / 1000, token],
    )
    const sorted = [...rows].sort((x, y) => Number(x.seq) - Number(y.seq))
    const events: OfferEventRecord[] = []
    const poison: string[] = []
    for (const r of sorted) {
      try {
        events.push(decodeEvent(typeof r.payload === 'string' ? (JSON.parse(r.payload) as Record<string, unknown>) : r.payload))
      } catch {
        poison.push(r.event_id) // não decodifica: quarentena, para não travar a fila
      }
    }
    if (poison.length > 0) await this.db.query('UPDATE outbox SET dead_at = now(), claimed_until = NULL, claim_token = NULL WHERE event_id = ANY($1::text[]) AND claim_token = $2', [poison, token])
    return { token, events }
  }

  async releaseEvents(eventIds: string[], token: string, countAttempt: boolean): Promise<void> {
    if (eventIds.length === 0) return
    await this.db.query(
      `UPDATE outbox SET claimed_until = NULL, claim_token = NULL,
         attempts = attempts + $4::int,
         dead_at = CASE WHEN attempts + $4::int >= $3::int THEN now() ELSE dead_at END
       WHERE event_id = ANY($1::text[]) AND claim_token = $2 AND published_at IS NULL`,
      [eventIds, token, MAX_DELIVERY_ATTEMPTS, countAttempt ? 1 : 0],
    )
  }

  async markEventsPublished(eventIds: string[], token: string): Promise<void> {
    if (eventIds.length === 0) return
    await this.db.query(
      'UPDATE outbox SET published_at = now(), claimed_until = NULL, claim_token = NULL WHERE event_id = ANY($1::text[]) AND claim_token = $2 AND published_at IS NULL',
      [eventIds, token],
    )
  }

  private async appendSideEffects(tx: SqlExecutor, listingKey: string, c: OfferChanges): Promise<void> {
    if (c.newPoints.length > 0) {
      await tx.query(
        `INSERT INTO price_points (listing_key, at, available, price_from_cents, price_to_cents, pix_price_cents)
         SELECT $1, p.at, p.available, p.price_from, p.price_to, p.pix
         FROM unnest($2::timestamptz[], $3::boolean[], $4::int[], $5::int[], $6::int[]) AS p(at, available, price_from, price_to, pix)
         ON CONFLICT (listing_key, at, available) DO NOTHING`,
        [
          listingKey,
          c.newPoints.map((p) => p.at.toISOString()),
          c.newPoints.map((p) => p.available),
          c.newPoints.map((p) => p.priceFrom.cents),
          c.newPoints.map((p) => p.priceTo.cents),
          c.newPoints.map((p) => p.pixPrice?.cents ?? null),
        ],
      )
    }
    if (c.events.length > 0) {
      await tx.query(
        `INSERT INTO outbox (event_id, listing_key, type, payload, occurred_at)
         SELECT e.event_id, $1, e.type, e.payload::jsonb, e.occurred_at
         FROM unnest($2::text[], $3::text[], $4::text[], $5::timestamptz[]) AS e(event_id, type, payload, occurred_at)
         ON CONFLICT (event_id) DO NOTHING`,
        [
          listingKey,
          c.events.map((e) => e.eventId),
          c.events.map((e) => e.type),
          c.events.map((e) => JSON.stringify(encodeEvent(e))),
          c.events.map((e) => e.at.toISOString()),
        ],
      )
    }
  }
}
