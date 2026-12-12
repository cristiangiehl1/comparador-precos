import type { Clock } from '@comparador/shared'
import { StoreFetchError, type HttpFetcher, type ProductRef, type StoreAdapter } from '../../domain/store-adapter.ts'
import type { ObservedOffer } from '../../domain/observed-offer.ts'
import { decodeLatin1, parseProductPage, STORE_ID } from './parse-product-page.ts'
import { ALLOWED_HOSTS, USER_AGENT } from './constants.ts'
import { assertProductUrl } from './product-url.ts'

export interface MecaDosJogosDeps {
  fetcher: HttpFetcher
  clock: Clock
}

export class MecaDosJogosAdapter implements StoreAdapter {
  readonly storeId = STORE_ID

    private readonly deps: MecaDosJogosDeps
  constructor(deps: MecaDosJogosDeps) {
    this.deps = deps}

  async fetchOffers(ref: ProductRef): Promise<ObservedOffer[]> {
    const { fetchUrl } = assertProductUrl(ref.url)
    const response = await this.deps.fetcher(fetchUrl, { userAgent: USER_AGENT, allowedHosts: ALLOWED_HOSTS })
    if (response.status !== 200) {
      throw new StoreFetchError(`Loja respondeu HTTP ${response.status} para ${fetchUrl}`, this.storeId, response.status)
    }
    return [parseProductPage(decodeLatin1(response.body), fetchUrl, this.deps.clock.now())]
  }
}
