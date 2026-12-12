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
 * - Outbox: eventos são entregues pelo relay (`claimPendingEvents` + `markEventsPublished`), at-least-once.
 *   `claimPendingEvents` reserva (lease) o lote para UM relay: relays concorrentes recebem lotes disjuntos e só o
 *   evento mais antigo de cada oferta é elegível por vez, então a ordem POR OFERTA é preservada. Lease vencido
 *   (relay morreu) devolve o evento à fila. Eventos que não decodificam vão para quarentena.
 */
/** Falhas individuais de publicação até o evento ir para quarentena. */
export const MAX_DELIVERY_ATTEMPTS = 5

export interface OutboxClaim {
  /** Dono do lease; necessário para confirmar ou devolver. */
  token: string
  events: OfferEventRecord[]
}

export interface OfferRepository {
  findByKey(key: ListingKey): Promise<Offer | null>
  add(offer: Offer): Promise<void>
  save(offer: Offer): Promise<void>
  /** Histórico ordenado por instante, sem duplicatas. */
  history(key: ListingKey): Promise<PricePoint[]>
  /** Leitura sem reserva (diagnóstico/testes). */
  pendingEvents(limit: number): Promise<OfferEventRecord[]>
  claimPendingEvents(limit: number, now: Date, leaseMs: number): Promise<OutboxClaim>
  /**
   * Devolve eventos reservados que não puderam ser publicados. `countAttempt`: soma uma tentativa e, ao passar de
   * MAX_DELIVERY_ATTEMPTS, manda o evento para quarentena (evento que o broker rejeita sempre). Só vale com o token do lease.
   */
  releaseEvents(eventIds: string[], token: string, countAttempt: boolean): Promise<void>
  /** Confirma a entrega. Só vale com o token do lease (um relay que perdeu o lease não marca nem solta o do outro). */
  markEventsPublished(eventIds: string[], token: string): Promise<void>
}
