import type { Clock } from '@comparador/shared'
import type { OfferRepository } from '../domain/offer-repository.ts'
import type { EventPublisher } from './ports.ts'

export interface RelayOptions {
  clock: Clock
  batchSize?: number
  leaseMs?: number
}

/**
 * Relay do outbox: reserva um lote, publica e só marca como publicado após o publisher confirmar (at-least-once).
 *
 * Falha do publisher:
 * - Se o lote inteiro falha, o relay tenta evento a evento para ISOLAR o culpado.
 * - Se TODOS falham, devolve o lote e propaga o erro. A tentativa só é contada se o publisher teve sucesso há pouco
 *   (JANELA_SAUDAVEL_MS): sem isso, uma indisponibilidade do broker queimaria as tentativas de eventos bons.
 * - Se só alguns falham (evento que o broker rejeita), os bons são confirmados e os ruins ganham uma tentativa;
 *   após MAX_DELIVERY_ATTEMPTS vão para quarentena e deixam de travar a fila.
 * Seguro com vários relays: confirmar/devolver exige o token do lease.
 */
const JANELA_SAUDAVEL_MS = 60_000

export class PublishPendingEvents {
  private lastOkAt: number | null = null
  private readonly offers: OfferRepository
  private readonly publisher: EventPublisher
  private readonly clock: Clock
  private readonly batchSize: number
  private readonly leaseMs: number

  constructor(offers: OfferRepository, publisher: EventPublisher, opts: RelayOptions) {
    this.offers = offers
    this.publisher = publisher
    this.clock = opts.clock
    this.batchSize = opts.batchSize ?? 100
    this.leaseMs = opts.leaseMs ?? 60_000
  }

  async execute(): Promise<number> {
    const { token, events } = await this.offers.claimPendingEvents(this.batchSize, this.clock.now(), this.leaseMs)
    if (events.length === 0) return 0
    try {
      await this.publisher.publish(events)
    } catch (batchError) {
      return this.isolateFailures(token, events, batchError)
    }
    this.lastOkAt = this.clock.now().getTime()
    await this.offers.markEventsPublished(events.map((e) => e.eventId), token)
    return events.length
  }

  private async isolateFailures(token: string, events: Awaited<ReturnType<OfferRepository['claimPendingEvents']>>['events'], batchError: unknown): Promise<number> {
    const ok: string[] = []
    const bad: string[] = []
    for (const e of events) {
      try {
        await this.publisher.publish([e])
        ok.push(e.eventId)
      } catch {
        bad.push(e.eventId)
      }
    }
    if (ok.length === 0) {
      // nada passou: parece indisponibilidade do destino, não evento ruim. Devolve sem punir e propaga.
      const healthy = this.lastOkAt !== null && this.clock.now().getTime() - this.lastOkAt < JANELA_SAUDAVEL_MS
      await this.offers.releaseEvents(bad, token, healthy).catch(() => {}) // se nem isso der, o lease vence sozinho
      throw batchError
    }
    this.lastOkAt = this.clock.now().getTime()
    await this.offers.markEventsPublished(ok, token)
    await this.offers.releaseEvents(bad, token, true).catch(() => {})
    return ok.length
  }
}
