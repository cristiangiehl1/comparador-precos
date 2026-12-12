import type { HttpFetcher } from '../domain/store-adapter.ts'

/**
 * Decorador de cortesia: garante um intervalo mínimo entre requisições ao mesmo host
 * (serializa chamadas concorrentes). Não substitui respeito a Crawl-delay/429 reais.
 */
export function withThrottle(inner: HttpFetcher, minIntervalMs: number, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): HttpFetcher {
  const lastStart = new Map<string, number>()
  const tails = new Map<string, Promise<unknown>>()
  return async (url, init) => {
    const host = new URL(url).hostname.replace(/^www\./, '') // www e apex são o mesmo site
    const run = async () => {
      const wait = (lastStart.get(host) ?? 0) + minIntervalMs - Date.now()
      if (wait > 0) await sleep(wait)
      lastStart.set(host, Date.now())
      return inner(url, init)
    }
    const next = (tails.get(host) ?? Promise.resolve()).then(run, run)
    tails.set(host, next.catch(() => undefined))
    return next
  }
}
