import type { HttpFetcher } from '../domain/store-adapter.ts'

const MAX_REDIRECTS = 3
const MAX_BYTES = 15 * 1024 * 1024
const TIMEOUT_MS = 20_000

/**
 * Implementação real da porta HTTP (fetch do Node).
 * - Redirects seguidos manualmente: só https e só para hosts permitidos, no máximo 3 saltos.
 * - Corpo limitado a 15 MiB (lido em stream) e timeout total de 20 s.
 */
export const nodeFetcher: HttpFetcher = async (url, init) => {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = new URL(current)
    if (parsed.protocol !== 'https:' || !init.allowedHosts.includes(parsed.hostname)) {
      throw new Error(`Host/protocolo não permitido: ${parsed.protocol}//${parsed.hostname}`)
    }
    const res = await fetch(current, {
      headers: { 'user-agent': init.userAgent, accept: 'text/html,application/xml' },
      redirect: 'manual',
      signal,
    })
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      await res.body?.cancel()
      if (!location) return { status: res.status, body: new Uint8Array() }
      current = new URL(location, current).toString()
      continue
    }
    return { status: res.status, body: await readLimited(res) }
  }
  throw new Error(`Redirects demais para ${url}`)
}

async function readLimited(res: Response): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > MAX_BYTES) throw new Error(`Resposta maior que o limite (${declared} bytes)`)
  const reader = res.body?.getReader()
  if (!reader) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_BYTES) {
      await reader.cancel()
      throw new Error(`Resposta maior que o limite (${MAX_BYTES} bytes)`)
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}
