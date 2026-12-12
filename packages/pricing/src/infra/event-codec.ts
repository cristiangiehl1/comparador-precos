import { Money } from '@comparador/shared'
import type { OfferEventRecord } from '../domain/events.ts'

/** Serialização estável de eventos para o outbox (Money -> centavos, Date -> ISO). Nada de objetos de domínio no JSON. */
export function encodeEvent(e: OfferEventRecord): Record<string, unknown> {
  switch (e.type) {
    case 'PriceChanged':
      return { type: e.type, eventId: e.eventId, listingKey: e.listingKey, previousCents: e.previous?.cents ?? null, currentCents: e.current.cents, at: e.at.toISOString() }
    case 'NewLowestPrice':
      return { type: e.type, eventId: e.eventId, listingKey: e.listingKey, priceCents: e.price.cents, previousCents: e.previous.cents, at: e.at.toISOString() }
    case 'AvailabilityChanged':
      return { type: e.type, eventId: e.eventId, listingKey: e.listingKey, available: e.available, at: e.at.toISOString() }
    case 'OfferMatched':
      return { type: e.type, eventId: e.eventId, listingKey: e.listingKey, productId: e.productId, previousProductId: e.previousProductId, at: e.at.toISOString() }
  }
}

export function decodeEvent(p: Record<string, unknown>): OfferEventRecord {
  const base = { eventId: String(p.eventId), listingKey: String(p.listingKey), at: new Date(String(p.at)) }
  const cents = (v: unknown): Money => Money.ofCents(Number(v))
  switch (p.type) {
    case 'PriceChanged':
      return { ...base, type: 'PriceChanged', previous: p.previousCents === null ? null : cents(p.previousCents), current: cents(p.currentCents) }
    case 'NewLowestPrice':
      return { ...base, type: 'NewLowestPrice', price: cents(p.priceCents), previous: cents(p.previousCents) }
    case 'AvailabilityChanged':
      return { ...base, type: 'AvailabilityChanged', available: Boolean(p.available) }
    case 'OfferMatched':
      return { ...base, type: 'OfferMatched', productId: String(p.productId), previousProductId: p.previousProductId === null ? null : String(p.previousProductId) }
    default:
      throw new Error(`Tipo de evento desconhecido no outbox: ${String(p.type)}`)
  }
}
