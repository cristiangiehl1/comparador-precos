import type { OfferRepository } from '../domain/offer-repository.ts'
import type { EventPublisher } from './ports.ts'

/** Relay do outbox: publica eventos gravados e só marca como publicados após o publisher confirmar (at-least-once). */
export class PublishPendingEvents {
  private readonly offers: OfferRepository
  private readonly publisher: EventPublisher
  private readonly batchSize: number

  constructor(offers: OfferRepository, publisher: EventPublisher, batchSize = 100) {
    this.offers = offers
    this.publisher = publisher
    this.batchSize = batchSize
  }

  async execute(): Promise<number> {
    const batch = await this.offers.pendingEvents(this.batchSize)
    if (batch.length === 0) return 0
    await this.publisher.publish(batch)
    await this.offers.markEventsPublished(batch.map((e) => e.eventId))
    return batch.length
  }
}
