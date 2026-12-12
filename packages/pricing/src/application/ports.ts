import type { OfferEventRecord } from '../domain/events.ts'

/** Entrega at-least-once: o consumidor deduplica por `eventId`. */
export interface EventPublisher {
  publish(events: OfferEventRecord[]): Promise<void>
}
