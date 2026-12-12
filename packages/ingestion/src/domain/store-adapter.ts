import type { ObservedOffer } from './observed-offer.ts'

/** Referência para localizar um produto numa loja (URL, ASIN, id do anúncio...). */
export interface ProductRef {
  url: string
}

/** Porta: cada loja/plataforma implementa um adapter. */
export interface StoreAdapter {
  readonly storeId: string
  fetchOffers(ref: ProductRef): Promise<ObservedOffer[]>
}

export interface HttpResponse {
  status: number
  body: Uint8Array
}

export interface HttpRequestInit {
  userAgent: string
  /** Hosts permitidos na URL e em qualquer redirect (evita sair do domínio da loja). */
  allowedHosts: readonly string[]
}

/** Porta HTTP: permite testar adapters sem rede. */
export type HttpFetcher = (url: string, init: HttpRequestInit) => Promise<HttpResponse>

export class StoreFetchError extends Error {
  readonly storeId: string
  /** Status HTTP quando a falha veio da resposta da loja (404/410 => NOT_FOUND no pricing). */
  readonly httpStatus?: number
  constructor(message: string, storeId: string, httpStatus?: number) {
    super(message)
    this.name = 'StoreFetchError'
    this.storeId = storeId
    if (httpStatus !== undefined) this.httpStatus = httpStatus
  }
}

export class OfferParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OfferParseError'
  }
}
