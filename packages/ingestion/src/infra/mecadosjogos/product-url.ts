import { canonicalListingUrl } from '@comparador/shared'
import { StoreFetchError } from '../../domain/store-adapter.ts'
import { ALLOWED_HOSTS } from './constants.ts'
import { robotsAllows } from './robots.ts'
import { STORE_ID } from './parse-product-page.ts'

const PRODUCT_PATH = /^\/[a-z0-9-]+-p\d+$/i
/** Limite antes de qualquer regex: robots/regex com backtracking são quadráticos em URLs gigantes. */
const MAX_URL_LENGTH = 2048

export interface ProductUrl {
  /** URL a buscar: https, host da loja, sem query nem fragmento. */
  fetchUrl: string
  /** Identidade estável para deduplicar (mesma função usada pelo pricing). */
  canonical: string
}

/**
 * ÚNICO ponto de validação de URL de produto (adapter e discoverer): https, host/porta da loja,
 * sem credenciais, caminho de produto e permitido pelo robots. Qualquer falha vira StoreFetchError.
 */
export function assertProductUrl(raw: string): ProductUrl {
  if (raw.length > MAX_URL_LENGTH) throw new StoreFetchError(`URL grande demais (${raw.length})`, STORE_ID)
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new StoreFetchError(`URL inválida: ${raw.slice(0, 200)}`, STORE_ID)
  }
  if (url.protocol !== 'https:') throw new StoreFetchError(`Somente https: ${url.protocol}`, STORE_ID)
  if (!ALLOWED_HOSTS.includes(url.hostname)) throw new StoreFetchError(`URL fora do domínio da loja: ${url.hostname}`, STORE_ID)
  if (url.port !== '' || url.username || url.password) throw new StoreFetchError('Porta/credenciais não permitidas na URL', STORE_ID)

  // O robots é avaliado na URL que REALMENTE será buscada (sem query/fragmento), não na que veio do sitemap.
  const path = url.pathname.replace(/\/+$/, '')
  const fetchUrl = `https://${ALLOWED_HOSTS[0]}${path}`
  if (!robotsAllows(new URL(`https://${ALLOWED_HOSTS[0]}${url.pathname}`)) || !robotsAllows(new URL(fetchUrl))) throw new StoreFetchError(`Caminho bloqueado pelo robots.txt da loja: ${url.pathname}`, STORE_ID)
  if (!PRODUCT_PATH.test(path)) throw new StoreFetchError(`Não é URL de produto: ${url.pathname}`, STORE_ID)
  return { fetchUrl, canonical: canonicalListingUrl(fetchUrl) }
}
