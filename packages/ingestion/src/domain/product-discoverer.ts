export interface DiscoveredProduct {
  /** URL para buscar a página (https, host da loja, sem query/fragmento). */
  url: string
  /** Última modificação informada pela loja, quando válida. */
  lastModified: Date | null
}

export interface DiscoveryResult {
  products: DiscoveredProduct[]
  /** Falhas parciais (ex.: um sitemap filho fora do ar). Vazio = descoberta completa. */
  errors: string[]
  /** URLs do sitemap descartadas (outro host, bloqueadas, não são produto). Muitas rejeições = formato mudou. */
  rejected: number
  /** true se algum limite cortou a lista: quem consome NÃO deve concluir que produtos ausentes "sumiram". */
  truncated: boolean
}

/** Porta: descobre as URLs de produto de uma loja (sitemap, feed, listagem). */
export interface ProductUrlDiscoverer {
  readonly storeId: string
  discoverProductUrls(): Promise<DiscoveryResult>
}
