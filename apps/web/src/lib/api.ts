import { GameDetail, GameList, PriceHistory, Store, ErrorSchema } from '@comparador/api-contract'
import { z } from 'zod'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

export interface FetchInit { signal?: AbortSignal | null; next?: { revalidate: number }; headers?: Record<string, string> }

export type FetchLike = (url: string, init?: FetchInit) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

/** Busca JSON e VALIDA a resposta com o schema do contrato: resposta fora do contrato é erro, não dado. */
export async function fetchJson<S extends z.ZodType>(fetcher: FetchLike, url: string, schema: S, init?: FetchInit): Promise<z.infer<S>> {
  let res
  try {
    res = await fetcher(url, init)
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    throw new ApiError(0, 'NETWORK', 'Não foi possível falar com o servidor')
  }
  let body: unknown
  try {
    body = await res.json()
  } catch {
    throw new ApiError(res.status, 'INVALID_RESPONSE', 'Resposta inválida do servidor')
  }
  if (!res.ok) {
    const err = ErrorSchema.safeParse(body)
    throw new ApiError(res.status, err.success ? err.data.error.code : 'HTTP_ERROR', err.success ? err.data.error.message : `Erro ${res.status}`)
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw new ApiError(res.status, 'CONTRACT_MISMATCH', 'A resposta do servidor não segue o contrato esperado')
  return parsed.data
}

export const searchParams = (o: Record<string, string | number | undefined>): string => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

/** Cliente da API ligado a uma base (servidor: URL da API; navegador: `/api`, encaminhado pelo Next). */
export function createApiClient(base: string, fetcher: FetchLike, init?: Omit<FetchInit, 'signal'>) {
  return {
    searchGames: (a: { q?: string; limit?: number; offset?: number }, signal?: AbortSignal) =>
      fetchJson(fetcher, `${base}/v1/games${searchParams(a)}`, GameList, { signal: signal ?? null, ...init }),
    getGame: (slug: string) => fetchJson(fetcher, `${base}/v1/games/${encodeURIComponent(slug)}`, GameDetail, init),
    getHistory: (slug: string, days = 365) => fetchJson(fetcher, `${base}/v1/games/${encodeURIComponent(slug)}/price-history${searchParams({ days })}`, PriceHistory, init),
    getStores: () => fetchJson(fetcher, `${base}/v1/stores`, z.object({ items: z.array(Store) }), init),
  }
}

export type ApiClient = ReturnType<typeof createApiClient>
