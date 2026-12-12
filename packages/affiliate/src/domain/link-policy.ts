export class DestinationNotAllowedError extends Error {
  constructor(reason: string) {
    super(`destino não permitido: ${reason}`)
    this.name = 'DestinationNotAllowedError'
  }
}

/** Política de links de uma loja: quais hosts são válidos como destino e que parâmetros (afiliado/UTM) acrescentar. */
export interface StoreLinkPolicy {
  storeId: string
  /** Hosts exatos permitidos (sem curingas). */
  allowedHosts: readonly string[]
  /** Parâmetros acrescentados à URL (ex.: `partnerTag`). Substituem parâmetros homônimos. */
  params: Readonly<Record<string, string>>
}

const PARAM_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/

export function assertValidPolicy(p: StoreLinkPolicy): void {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(p.storeId)) throw new RangeError(`storeId inválido: "${p.storeId}"`)
  if (p.allowedHosts.length === 0 || p.allowedHosts.some((h) => !/^[a-z0-9.-]+$/.test(h) || h.includes('..') || h.startsWith('.') || h.endsWith('.'))) throw new RangeError(`hosts inválidos para ${p.storeId}`)
  for (const [k, v] of Object.entries(p.params)) {
    if (!PARAM_NAME.test(k)) throw new RangeError(`nome de parâmetro inválido: "${k}"`)
    if (v.length === 0 || v.length > 100) throw new RangeError(`valor do parâmetro "${k}" inválido`)
  }
}

/**
 * Monta o destino do redirect a partir da URL da OFERTA conhecida (nunca de entrada do usuário).
 * Só https, sem credenciais, host exato na lista da loja. O preço exibido nunca é alterado aqui.
 */
export function buildDestination(policy: StoreLinkPolicy, offerUrl: string): string {
  let url: URL
  try {
    url = new URL(offerUrl)
  } catch {
    throw new DestinationNotAllowedError('URL inválida')
  }
  if (url.protocol !== 'https:') throw new DestinationNotAllowedError('protocolo diferente de https')
  if (url.username || url.password) throw new DestinationNotAllowedError('URL com credenciais')
  if (url.port !== '') throw new DestinationNotAllowedError('porta explícita')
  if (!policy.allowedHosts.includes(url.hostname)) throw new DestinationNotAllowedError(`host fora da lista da loja: ${url.hostname}`)
  for (const [k, v] of Object.entries(policy.params)) url.searchParams.set(k, v)
  return url.toString()
}
