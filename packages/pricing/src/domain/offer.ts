import { Money } from '@comparador/shared'
import { InvalidSnapshotError, ProductConflictError } from './errors.ts'
import type { OfferEvent, OfferEventRecord } from './events.ts'
import { ListingKey } from './listing-key.ts'
import { assertValidDate, effectivePrice, normalizeObservation, type Observation } from './observation.ts'
import type { PricePoint } from './price-point.ts'

/** Falhas TRANSIENT seguidas até considerar a oferta indisponível. */
export const FAILURE_THRESHOLD = 3
/** Sem mudança relevante, ainda assim persiste "visto em" a cada hora (evita escrita a cada coleta). */
export const HEARTBEAT_MS = 60 * 60_000
export type FailureReason = 'TRANSIENT' | 'NOT_FOUND'

export interface OfferSnapshot {
  storeId: string
  url: string
  version: number
  /** Identifica a "geração" da oferta (ms da 1ª observação): evita colisão de eventId se ela for recriada. */
  incarnation: number
  productId: string | null
  priceFromCents: number
  priceToCents: number
  pixPriceCents: number | null
  available: boolean
  observedAt: string
  /** Relógio de ordenação: o maior instante entre observações e falhas já aplicadas. */
  lastEventAt: string
  lowestEffectiveCents: number | null
  /** Último preço efetivo notificado em PriceChanged (só com a oferta disponível). */
  lastNotifiedCents: number | null
  consecutiveFailures: number
}

export interface OfferChanges {
  expectedVersion: number
  nextVersion: number
  snapshot: OfferSnapshot
  newPoints: PricePoint[]
  events: OfferEventRecord[]
}

const sameMoney = (a: Money | null, b: Money | null): boolean => (a === null || b === null ? a === b : a.equals(b))
const copyDate = (d: Date): Date => new Date(d.getTime())

/**
 * Agregado raiz: um anúncio de um jogo numa loja.
 * - Histórico só grava quando muda. Observação atrasada (ou do mesmo instante) NÃO altera o estado nem o histórico:
 *   só pode baixar o menor preço (um ponto no passado corromperia a série "só mudanças").
 * - O menor preço considera o preço EFETIVO (menor entre "por" e Pix) e só ofertas disponíveis.
 * - PriceChanged compara com o último preço NOTIFICADO (preço que mudou durante a indisponibilidade não se perde).
 * - Concorrência otimista por `version`; mudanças pendentes só são descartadas por `markPersisted`.
 */
export class Offer {
  private pendingEvents: OfferEvent[] = []
  private pendingPoints: PricePoint[] = []
  private dirty = false
  private loadedObservedAt: Date

  readonly key: ListingKey
  private _version: number
  private readonly incarnation: number
  private _productId: string | null
  private _current: Observation
  private _lastEventAt: Date
  private _lowest: Money | null
  private lastNotified: Money | null
  private failures: number

  private constructor(
    key: ListingKey,
    version: number,
    incarnation: number,
    productId: string | null,
    current: Observation,
    lastEventAt: Date,
    lowest: Money | null,
    lastNotified: Money | null,
    failures: number,
  ) {
    this.key = key
    this._version = version
    this.incarnation = incarnation
    this._productId = productId
    this._current = current
    this._lastEventAt = lastEventAt
    this._lowest = lowest
    this.lastNotified = lastNotified
    this.failures = failures
    this.loadedObservedAt = copyDate(current.observedAt)
  }

  static firstObserved(key: ListingKey, raw: Observation): Offer {
    const obs = normalizeObservation(raw)
    const eff = effectivePrice(obs)
    const offer = new Offer(key, 0, obs.observedAt.getTime(), null, obs, obs.observedAt, obs.available ? eff : null, obs.available ? eff : null, 0)
    offer.pendingPoints.push(toPoint(obs, obs.observedAt))
    if (obs.available) {
      offer.pendingEvents.push({ type: 'PriceChanged', listingKey: key.value, previous: null, current: eff, at: copyDate(obs.observedAt) })
    }
    return offer
  }

  static rehydrate(s: OfferSnapshot): Offer {
    const bad = (m: string): never => {
      throw new InvalidSnapshotError(m)
    }
    const isCents = (n: number | null): boolean => n !== null && Number.isSafeInteger(n) && n >= 0
    if (!Number.isSafeInteger(s.version) || s.version < 0) bad('version')
    if (!Number.isSafeInteger(s.incarnation) || s.incarnation < 0) bad('incarnation')
    if (!isCents(s.priceFromCents) || !isCents(s.priceToCents) || s.priceToCents === 0) bad('preços')
    if (s.priceToCents > s.priceFromCents) bad('"por" maior que "de"')
    if (s.pixPriceCents !== null && (!isCents(s.pixPriceCents) || s.pixPriceCents > s.priceToCents)) bad('pix')
    if (typeof s.available !== 'boolean') bad('available')
    if (s.productId !== null && !s.productId.trim()) bad('productId')
    if (s.lowestEffectiveCents !== null && !isCents(s.lowestEffectiveCents)) bad('menor preço')
    if (s.lastNotifiedCents !== null && !isCents(s.lastNotifiedCents)) bad('último preço notificado')
    if (!Number.isSafeInteger(s.consecutiveFailures) || s.consecutiveFailures < 0 || s.consecutiveFailures > FAILURE_THRESHOLD) bad('falhas')
    const observedAt = new Date(s.observedAt)
    const lastEventAt = new Date(s.lastEventAt)
    if (Number.isNaN(observedAt.getTime()) || Number.isNaN(lastEventAt.getTime())) bad('datas')
    if (lastEventAt < observedAt) bad('lastEventAt anterior a observedAt')
    const effective = s.pixPriceCents !== null ? Math.min(s.priceToCents, s.pixPriceCents) : s.priceToCents
    if (s.available && s.lowestEffectiveCents !== null && s.lowestEffectiveCents > effective) bad('menor preço acima do preço atual')
    return new Offer(
      ListingKey.of(s.storeId, s.url),
      s.version,
      s.incarnation,
      s.productId,
      Object.freeze({
        priceFrom: Money.ofCents(s.priceFromCents),
        priceTo: Money.ofCents(s.priceToCents),
        pixPrice: s.pixPriceCents === null ? null : Money.ofCents(s.pixPriceCents),
        available: s.available,
        observedAt,
      }),
      lastEventAt,
      s.lowestEffectiveCents === null ? null : Money.ofCents(s.lowestEffectiveCents),
      s.lastNotifiedCents === null ? null : Money.ofCents(s.lastNotifiedCents),
      s.consecutiveFailures,
    )
  }

  get version(): number {
    return this._version
  }
  get productId(): string | null {
    return this._productId
  }
  /** Cópia: alterar o retorno não afeta o agregado. */
  get current(): Observation {
    return Object.freeze({ ...this._current, observedAt: copyDate(this._current.observedAt) })
  }
  get available(): boolean {
    return this._current.available
  }
  get lowestEffectivePrice(): Money | null {
    return this._lowest
  }
  get effectivePrice(): Money {
    return effectivePrice(this._current)
  }

  observe(raw: Observation): void {
    const obs = normalizeObservation(raw)
    if (obs.observedAt.getTime() <= this._lastEventAt.getTime()) {
      // atrasada ou do mesmo instante: o primeiro a chegar vence; aqui só o menor preço pode melhorar
      if (obs.available) this.updateLowest(effectivePrice(obs), obs.observedAt, false)
      return
    }

    const prev = this._current
    const nowEffective = effectivePrice(obs)
    const pointChanged =
      !prev.priceFrom.equals(obs.priceFrom) || !prev.priceTo.equals(obs.priceTo) || !sameMoney(prev.pixPrice, obs.pixPrice)
    const availabilityChanged = prev.available !== obs.available
    if (this.failures > 0) this.dirty = true
    this.failures = 0
    this._lastEventAt = obs.observedAt

    if (obs.available && (this.lastNotified === null || !this.lastNotified.equals(nowEffective))) {
      this.pendingEvents.push({ type: 'PriceChanged', listingKey: this.key.value, previous: this.lastNotified, current: nowEffective, at: copyDate(obs.observedAt) })
      this.lastNotified = nowEffective
      this.dirty = true
    }
    if (availabilityChanged) {
      this.pendingEvents.push({ type: 'AvailabilityChanged', listingKey: this.key.value, available: obs.available, at: copyDate(obs.observedAt) })
      this.dirty = true
    }
    if (obs.available) this.updateLowest(nowEffective, obs.observedAt, true)
    if (pointChanged || availabilityChanged) {
      this.pendingPoints.push(toPoint(obs, obs.observedAt))
      this.dirty = true
    }
    this._current = obs
  }

  /** `NOT_FOUND` (404/410) torna indisponível na hora; `TRANSIENT` só após FAILURE_THRESHOLD seguidas. */
  markFetchFailed(at: Date, reason: FailureReason = 'TRANSIENT'): void {
    assertValidDate(at, 'at')
    if (at.getTime() < this._lastEventAt.getTime()) return // falha antiga demais: já houve evento mais recente
    this._lastEventAt = copyDate(at)
    this.failures = Math.min(this.failures + 1, FAILURE_THRESHOLD)
    this.dirty = true
    const shouldDrop = reason === 'NOT_FOUND' || this.failures >= FAILURE_THRESHOLD
    if (!shouldDrop || !this._current.available) return
    this._current = Object.freeze({ ...this._current, available: false })
    this.pendingEvents.push({ type: 'AvailabilityChanged', listingKey: this.key.value, available: false, at: copyDate(at) })
    this.pendingPoints.push(toPoint(this._current, at))
  }

  /**
   * Vincula o jogo. Trocar um vínculo existente exige `override` (decisão humana); o vínculo automático
   * que discorda do atual lança ProductConflictError para o chamador mandar à revisão.
   */
  assignProduct(productId: string, at: Date, override = false): void {
    assertValidDate(at, 'at')
    if (!productId.trim()) throw new RangeError('productId vazio')
    if (this._productId === productId) return
    if (this._productId !== null && !override) throw new ProductConflictError(this.key.value, this._productId, productId)
    this.pendingEvents.push({ type: 'OfferMatched', listingKey: this.key.value, productId, previousProductId: this._productId, at: copyDate(at) })
    this._productId = productId
    this.dirty = true
  }

  isAtHistoricalLow(): boolean {
    return this.available && this._lowest !== null && this.effectivePrice.equals(this._lowest)
  }

  /** Desconto de "de" para "por" em pontos-base inteiros (2500 = 25,00%). */
  discountBasisPoints(): number {
    const { priceFrom, priceTo } = this._current
    return priceFrom.cents === 0 ? 0 : Math.round(((priceFrom.cents - priceTo.cents) * 10_000) / priceFrom.cents)
  }

  /** Vale gravar? Nova, com mudança relevante, ou com o "visto em" velho demais (heartbeat). */
  requiresSave(heartbeatMs = HEARTBEAT_MS): boolean {
    return (
      this._version === 0 ||
      this.dirty ||
      this.pendingEvents.length > 0 ||
      this.pendingPoints.length > 0 ||
      this._current.observedAt.getTime() - this.loadedObservedAt.getTime() >= heartbeatMs
    )
  }

  snapshot(): OfferSnapshot {
    return this.buildSnapshot(this._version)
  }

  /** Tudo que o repositório precisa gravar. Não consome nada: só `markPersisted` limpa os pendentes. */
  changes(): OfferChanges {
    const nextVersion = this._version + 1
    return {
      expectedVersion: this._version,
      nextVersion,
      snapshot: this.buildSnapshot(nextVersion),
      newPoints: this.pendingPoints.map((p) => ({ ...p, at: copyDate(p.at) })),
      events: this.pendingEvents.map((e, i) => ({ ...e, eventId: `${this.key.value}#${this.incarnation}#${nextVersion}#${i}` })),
    }
  }

  markPersisted(version: number): void {
    if (version !== this._version + 1) throw new RangeError(`Versão inesperada: ${version} (esperada ${this._version + 1})`)
    this._version = version
    this.pendingEvents = []
    this.pendingPoints = []
    this.dirty = false
    this.loadedObservedAt = copyDate(this._current.observedAt)
  }

  private updateLowest(price: Money, at: Date, emit: boolean): void {
    if (this._lowest !== null && !this._lowest.isGreaterThan(price)) return
    if (this._lowest !== null && emit) {
      this.pendingEvents.push({ type: 'NewLowestPrice', listingKey: this.key.value, price, previous: this._lowest, at: copyDate(at) })
    }
    this._lowest = price
    this.dirty = true
  }

  private buildSnapshot(version: number): OfferSnapshot {
    const c = this._current
    return {
      storeId: this.key.storeId,
      url: this.key.url,
      version,
      incarnation: this.incarnation,
      productId: this._productId,
      priceFromCents: c.priceFrom.cents,
      priceToCents: c.priceTo.cents,
      pixPriceCents: c.pixPrice?.cents ?? null,
      available: c.available,
      observedAt: c.observedAt.toISOString(),
      lastEventAt: this._lastEventAt.toISOString(),
      lowestEffectiveCents: this._lowest?.cents ?? null,
      lastNotifiedCents: this.lastNotified?.cents ?? null,
      consecutiveFailures: this.failures,
    }
  }
}

function toPoint(o: Observation, at: Date): PricePoint {
  return Object.freeze({ priceFrom: o.priceFrom, priceTo: o.priceTo, pixPrice: o.pixPrice, available: o.available, at: copyDate(at) })
}
