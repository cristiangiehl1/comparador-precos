import type { Click } from './click.ts'

export interface KnownOffer {
  storeId: string
  url: string
  productId: string | null
  available: boolean
}

/** Consulta (somente leitura) das ofertas conhecidas pelo id público. O contexto de preços é a fonte. */
export interface OfferDirectory {
  findByPublicId(publicId: string): Promise<KnownOffer | null>
}

export interface ClickRepository {
  record(click: Click): Promise<void>
  /** Cliques por loja e por jogo desde `since`. */
  summary(since: Date): Promise<{ byStore: { storeId: string; clicks: number; uniques: number }[]; topProducts: { productId: string; clicks: number }[] }>
}
