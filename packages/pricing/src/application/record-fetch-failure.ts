import type { Clock } from '@comparador/shared'
import { ListingKey } from '../domain/listing-key.ts'
import type { FailureReason } from '../domain/offer.ts'
import type { OfferRepository } from '../domain/offer-repository.ts'
import { clampToNow } from './guards.ts'
import { withRetry } from './with-retry.ts'

export class RecordFetchFailure {
    private readonly offers: OfferRepository
    private readonly clock: Clock
  constructor(offers: OfferRepository, clock: Clock) {
    this.offers = offers
    this.clock = clock}

  /** Oferta desconhecida é ignorada: não há o que degradar. */
  async execute(input: { storeId: string; url: string; at: Date; reason?: FailureReason }): Promise<void> {
    const at = clampToNow(input.at, this.clock, 'at')
    const key = ListingKey.of(input.storeId, input.url)
    await withRetry(async () => {
      const offer = await this.offers.findByKey(key)
      if (!offer) return
      offer.markFetchFailed(at, input.reason ?? 'TRANSIENT')
      await this.offers.save(offer)
    })
  }
}
