import { Money } from '@comparador/shared'

/** Leitura de preço de um anúncio num instante. Imutável. */
export interface Observation {
  readonly priceFrom: Money
  readonly priceTo: Money
  readonly pixPrice: Money | null
  readonly available: boolean
  readonly observedAt: Date
}

export class InvalidObservationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidObservationError'
  }
}

export function assertValidDate(d: Date, label: string): void {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) throw new InvalidObservationError(`${label} inválido`)
}

/**
 * Valida e NORMALIZA uma leitura de loja (a loja erra: "de" desatualizado, Pix de parcelado...):
 * - preço "por" precisa ser > 0 (zero é parse falho ou "sob consulta");
 * - "de" menor que "por" vira "de" = "por" (sem desconto);
 * - Pix maior que "por" é descartado (não é preço à vista).
 * Devolve uma cópia congelada, sem compartilhar o Date do chamador.
 */
export function normalizeObservation(o: Observation): Observation {
  assertValidDate(o.observedAt, 'observedAt')
  if (o.priceTo.cents <= 0) throw new InvalidObservationError('Preço "por" deve ser maior que zero')
  const priceFrom = o.priceFrom.isGreaterThan(o.priceTo) ? o.priceFrom : o.priceTo
  const pixPrice = o.pixPrice && o.pixPrice.cents > 0 && !o.pixPrice.isGreaterThan(o.priceTo) ? o.pixPrice : null
  return Object.freeze({ priceFrom, priceTo: o.priceTo, pixPrice, available: o.available, observedAt: new Date(o.observedAt.getTime()) })
}

/** Preço efetivo pago pelo cliente: o menor entre "por" e Pix. (Decisão de negócio pendente: ver AGENTS.md.) */
export function effectivePrice(o: Pick<Observation, 'priceTo' | 'pixPrice'>): Money {
  return o.pixPrice ? Money.min(o.priceTo, o.pixPrice) : o.priceTo
}
