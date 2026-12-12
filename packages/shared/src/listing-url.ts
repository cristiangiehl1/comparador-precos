const TRACKING_PARAM = /^(utm_.*|gclid|fbclid|msclkid|dclid|yclid|igshid|mc_cid|mc_eid|_ga|ref_src)$/i

/**
 * URL canônica de um anúncio, usada como identidade em TODOS os contextos
 * (pricing, matching...). Regras: https; sem "www."; sem fragmento; sem parâmetros de tracking;
 * query ordenada; sem barra final; credenciais na URL são rejeitadas.
 */
export function canonicalListingUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new RangeError('URL inválida')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new RangeError(`Protocolo não suportado: ${url.protocol}`)
  if (url.username || url.password) throw new RangeError('URL com credenciais não é aceita')

  url.protocol = 'https:'
  url.hash = ''
  url.hostname = url.hostname.replace(/\.+$/, '').replace(/^www\./, '') // sem ponto final nem www
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  url.pathname = url.pathname.replace(/%[0-9a-f]{2}/gi, (m) => m.toUpperCase())

  const kept = [...url.searchParams.entries()]
    .filter(([k]) => !TRACKING_PARAM.test(k))
    .sort(([ka, va], [kb, vb]) => (ka === kb ? (va < vb ? -1 : va > vb ? 1 : 0) : ka < kb ? -1 : 1))
  url.search = kept.length ? new URLSearchParams(kept).toString() : ''
  return url.toString()
}
