import type { OfferEventRecord } from './events.ts'
import type { ListingKey } from './listing-key.ts'
import type { Offer } from './offer.ts'
import type { PricePoint } from './price-point.ts'

/**
 * Porta de persistência (contrato que o adaptador Postgres deve cumprir):
 * - `add`: cria; falha com AlreadyExistsError se a chave já existe (UNIQUE).
 * - `save`: concorrência otimista; falha com ConcurrencyError se a versão gravada != `offer.version`.
 * - Ambos gravam, NA MESMA TRANSAÇÃO: snapshot (version+1), pontos novos (idempotentes por (at, available))
 *   e eventos no outbox; só então chamam `offer.markPersisted(newVersion)`.
 * - Outbox: eventos são entregues pelo relay (`pendingEvents` + `markEventsPublished`), at-least-once.
 */
export interface OfferRepository {
  findByKey(key: ListingKey): Promise<Offer | null>
  add(offer: Offer): Promise<void>
  save(offer: Offer): Promise<void>
  /** Histórico ordenado por instante, sem duplicatas. */
  history(key: ListingKey): Promise<PricePoint[]>
  pendingEvents(limit: number): Promise<OfferEventRecord[]>
  markEventsPublished(eventIds: string[]): Promise<void>
}
