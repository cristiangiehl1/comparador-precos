import type { Clock } from '@comparador/shared'
import { ListingKey } from '../domain/listing-key.ts'
import type { OfferRepository } from '../domain/offer-repository.ts'
import { OfferNotFoundError } from '../domain/errors.ts'
import { clampToNow } from './guards.ts'
import { withRetry } from './with-retry.ts'

/**
 * Chamado quando o contexto `matching` decide o jogo da oferta. Oferta inexistente lança OfferNotFoundError (o chamador reenfileira).
 * Trocar um vínculo existente só com `override` (decisão humana); sem ele, ProductConflictError => revisão.
 */
export class AssignProductToOffer {
    private readonly offers: OfferRepository
    private readonly clock: Clock
  constructor(offers: OfferRepository, clock: Clock) {
    this.offers = offers
    this.clock = clock}

  async execute(input: { storeId: string; url: string; productId: string; at: Date; override?: boolean }): Promise<void> {
    const at = clampToNow(input.at, this.clock, 'at')
    const key = ListingKey.of(input.storeId, input.url)
    await withRetry(async () => {
      const offer = await this.offers.findByKey(key)
      if (!offer) throw new OfferNotFoundError(key.value)
      offer.assignProduct(input.productId, at, input.override ?? false)
      if (offer.requiresSave()) await this.offers.save(offer)
    })
  }
}
