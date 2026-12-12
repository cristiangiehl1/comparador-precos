import type { DiscoveredProduct, DiscoveryResult, ProductUrlDiscoverer } from '../../domain/product-discoverer.ts'
import { StoreFetchError, type HttpFetcher } from '../../domain/store-adapter.ts'
import { parseSitemapIndex, parseUrlset } from '../sitemap/parse-sitemap.ts'
import { ALLOWED_HOSTS, SITEMAP_PRODUCTS_URL, SITEMAP_URL, USER_AGENT } from './constants.ts'
import { STORE_ID } from './parse-product-page.ts'
import { assertProductUrl } from './product-url.ts'

const MAX_SITEMAPS = 50
const MAX_SITEMAP_BYTES = 8 * 1024 * 1024

export interface MecaDosJogosDiscovererDeps {
  fetcher: HttpFetcher
  /** Teto de URLs devolvidas, protege memória se o sitemap crescer ou for adulterado. */
  maxUrls?: number
}

export class MecaDosJogosDiscoverer implements ProductUrlDiscoverer {
  readonly storeId = STORE_ID
  private readonly maxUrls: number

    private readonly deps: MecaDosJogosDiscovererDeps
  constructor(deps: MecaDosJogosDiscovererDeps) {
    this.deps = deps
    this.maxUrls = deps.maxUrls ?? 50_000
  }

  async discoverProductUrls(): Promise<DiscoveryResult> {
    const errors: string[] = []
    let truncated = false
    let rejected = 0

    const indexXml = await this.get(SITEMAP_URL)
    const all = parseSitemapIndex(indexXml)
    if (all.length === 0) throw new StoreFetchError('Índice de sitemap sem nenhum <sitemap>', this.storeId)

    let children = all.filter((loc) => this.isOwnProductSitemap(loc))
    if (children.length === 0) {
      // sem falha silenciosa: o índice não lista sitemap de produtos (visto em produção); tenta o endereço padrão da plataforma
      errors.push('índice de sitemap sem sitemap de produtos; usando o endereço padrão da plataforma')
      children = [SITEMAP_PRODUCTS_URL]
    }
    if (children.length > MAX_SITEMAPS) truncated = true

    const found = new Map<string, DiscoveredProduct>()
    for (const child of children.slice(0, MAX_SITEMAPS)) {
      if (found.size >= this.maxUrls) {
        truncated = true
        break
      }
      let entries
      try {
        entries = parseUrlset(await this.get(child))
      } catch (e) {
        errors.push(`${child}: ${e instanceof Error ? e.message : String(e)}`) // um filho com erro não derruba os demais
        continue
      }
      for (const entry of entries) {
        if (found.size >= this.maxUrls) {
          truncated = true
          break
        }
        let product
        try {
          product = assertProductUrl(entry.loc)
        } catch {
          rejected++ // outro host, bloqueada ou que não é de produto
          continue
        }
        if (!found.has(product.canonical)) found.set(product.canonical, { url: product.fetchUrl, lastModified: entry.lastModified })
      }
    }
    if (found.size === 0 && rejected > 0) errors.push(`Nenhum produto aceito; ${rejected} URLs rejeitadas (o formato do sitemap mudou?)`)
    return { products: [...found.values()], errors, truncated, rejected }
  }

  private isOwnProductSitemap(raw: string): boolean {
    try {
      const url = new URL(raw)
      return url.protocol === 'https:' && ALLOWED_HOSTS.includes(url.hostname) && url.port === '' && !url.username && !url.password && url.pathname.startsWith('/sitemap.products')
    } catch {
      return false
    }
  }

  private async get(url: string): Promise<string> {
    const res = await this.deps.fetcher(url, { userAgent: USER_AGENT, allowedHosts: ALLOWED_HOSTS })
    if (res.status !== 200) throw new StoreFetchError(`HTTP ${res.status} em ${url}`, this.storeId, res.status)
    if (res.body.byteLength > MAX_SITEMAP_BYTES) throw new StoreFetchError(`Sitemap maior que o limite: ${url}`, this.storeId)
    return new TextDecoder('utf-8').decode(res.body)
  }
}

