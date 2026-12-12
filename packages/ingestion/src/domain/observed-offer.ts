import type { Money } from '@comparador/shared'

/**
 * Oferta observada numa loja, já traduzida para o nosso modelo (camada anticorrupção),
 * mas ainda SEM jogo associado: quem decide o jogo é o contexto `matching`.
 */
export interface ObservedOffer {
  storeId: string
  sourceUrl: string
  sourceSku: string | null
  /** EAN/GTIN quando a loja expõe. Principal chave para o matching. */
  gtin: string | null
  title: string
  /** Preço cheio ("de"). Igual a priceTo quando não há desconto. */
  priceFrom: Money
  /** Preço praticado ("por"). */
  priceTo: Money
  /** Preço à vista no Pix/boleto, quando informado. */
  pixPrice: Money | null
  available: boolean
  condition: 'NEW' | 'USED'
  observedAt: Date
}
