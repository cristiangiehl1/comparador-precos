import type { Money } from '@comparador/shared'

/** Ponto do histórico: só é criado quando algo muda (preço, Pix, "de" ou disponibilidade). */
export interface PricePoint {
  readonly priceFrom: Money
  readonly priceTo: Money
  readonly pixPrice: Money | null
  readonly available: boolean
  readonly at: Date
}
