export type CrawlTier = 'HOT' | 'WARM' | 'COLD'

const MIN = 60_000
const HOUR = 60 * MIN
/** Intervalo entre coletas bem-sucedidas, por prioridade de demanda. */
export const TIER_INTERVAL_MS: Record<CrawlTier, number> = { HOT: 30 * MIN, WARM: 6 * HOUR, COLD: 24 * HOUR }
export const FAILURE_BASE_BACKOFF_MS = 5 * MIN
export const MAX_BACKOFF_MS = 24 * HOUR
/** Espalha as coletas (±10%) para não criar picos de requisição na loja. */
const JITTER = 0.1

export interface CrawlTarget {
  readonly storeId: string
  readonly url: string
  readonly tier: CrawlTier
  readonly nextRunAt: Date
  /** Última modificação informada pela loja (sitemap). */
  readonly lastModified: Date | null
  readonly consecutiveErrors: number
}

const withJitter = (ms: number, random: number): number => Math.round(ms * (1 - JITTER + 2 * JITTER * Math.min(Math.max(random, 0), 1)))

/** `random` em [0,1): injetado para o domínio permanecer determinístico em teste. */
export function scheduleAfterSuccess(t: CrawlTarget, now: Date, random: number): CrawlTarget {
  return { ...t, consecutiveErrors: 0, nextRunAt: new Date(now.getTime() + withJitter(TIER_INTERVAL_MS[t.tier], random)) }
}

/** Backoff exponencial a partir de 5 min, limitado a 24 h e nunca depois do intervalo normal do tier "mais lento". */
export function scheduleAfterFailure(t: CrawlTarget, now: Date, random: number): CrawlTarget {
  const errors = Math.min(t.consecutiveErrors + 1, 30)
  const backoff = Math.min(FAILURE_BASE_BACKOFF_MS * 2 ** (errors - 1), MAX_BACKOFF_MS)
  return { ...t, consecutiveErrors: errors, nextRunAt: new Date(now.getTime() + withJitter(backoff, random)) }
}
