import { canonicalListingUrl } from '@comparador/shared'

/** Identidade de um anúncio: loja + URL canônica (mesma função usada pelo matching). */
export class ListingKey {
  readonly storeId: string
  readonly url: string
  private constructor(storeId: string, url: string) {
    this.storeId = storeId
    this.url = url
  }

  static of(storeId: string, rawUrl: string): ListingKey {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(storeId)) throw new RangeError(`storeId inválido: "${storeId}"`)
    let url: string
    try {
      url = canonicalListingUrl(rawUrl)
    } catch (e) {
      throw new RangeError(`URL inválida: ${e instanceof Error ? e.message : String(e)}`)
    }
    return new ListingKey(storeId, url)
  }

  /** Chave textual para logs/eventos (sem credenciais, que a canonicalização já rejeita). */
  get value(): string {
    return `${this.storeId} ${this.url}`
  }
}
