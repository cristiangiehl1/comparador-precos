import type { Money } from '@comparador/shared'

/** Preços em eventos são sempre o preço EFETIVO (menor entre "por" e Pix). */
export type OfferEvent =
  | { type: 'PriceChanged'; listingKey: string; previous: Money | null; current: Money; at: Date }
  | { type: 'NewLowestPrice'; listingKey: string; price: Money; previous: Money; at: Date }
  | { type: 'AvailabilityChanged'; listingKey: string; available: boolean; at: Date }
  | { type: 'OfferMatched'; listingKey: string; productId: string; previousProductId: string | null; at: Date }

/** Evento com identidade determinística (chave do agregado + versão + posição): consumidores deduplicam por `eventId`. */
export type OfferEventRecord = OfferEvent & { eventId: string }
