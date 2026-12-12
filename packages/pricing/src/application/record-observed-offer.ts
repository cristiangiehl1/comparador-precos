import { Money, type Clock } from '@comparador/shared'
import { Offer } from '../domain/offer.ts'
import { ListingKey } from '../domain/listing-key.ts'
import type { Observation } from '../domain/observation.ts'
import type { OfferRepository } from '../domain/offer-repository.ts'
import { clampToNow } from './guards.ts'
import { withRetry } from './with-retry.ts'

export interface RecordObservedOfferInput {
  storeId: string
  url: string
  priceFromCents: number
  priceToCents: number
  pixPriceCents: number | null
  available: boolean
  observedAt: Date
}

/** Caso de uso: registra uma leitura de preço (cria o anúncio na primeira vez). Eventos saem pelo outbox. */
export class RecordObservedOffer {
    private readonly offers: OfferRepository
    private readonly clock: Clock
  constructor(offers: OfferRepository, clock: Clock) {
    this.offers = offers
    this.clock = clock}

  async execute(input: RecordObservedOfferInput): Promise<void> {
    const observedAt = clampToNow(input.observedAt, this.clock, 'observedAt')
    const key = ListingKey.of(input.storeId, input.url)
    const obs: Observation = {
      priceFrom: Money.ofCents(input.priceFromCents),
      priceTo: Money.ofCents(input.priceToCents),
      pixPrice: input.pixPriceCents === null ? null : Money.ofCents(input.pixPriceCents),
      available: input.available,
      observedAt,
    }
    await withRetry(async () => {
      const existing = await this.offers.findByKey(key)
      if (existing) {
        existing.observe(obs)
        if (existing.requiresSave()) await this.offers.save(existing) // sem mudança relevante: não grava (evita bloat e contenção)
      } else {
        await this.offers.add(Offer.firstObserved(key, obs))
      }
    })
  }
}
