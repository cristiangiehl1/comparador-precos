import type { SqlExecutor } from '@comparador/shared'
import type { Logger } from './run-crawl-cycle.ts'

export interface RetentionPolicy {
  /** Eventos do outbox já publicados são apagados depois disso. Quarentena (`dead_at`) NÃO é apagada: exige investigação. */
  outboxPublishedDays: number
  /** Cliques de afiliado (pseudonimizados) são apagados depois disso. */
  clicksDays: number
}

export const DEFAULT_RETENTION: RetentionPolicy = { outboxPublishedDays: 14, clicksDays: 400 }

const BATCH = 5000
const MAX_BATCHES = 200 // teto por execução (1 milhão de linhas): não monopoliza o banco

async function purge(db: SqlExecutor, sql: string, before: Date): Promise<number> {
  let total = 0
  for (let i = 0; i < MAX_BATCHES; i++) {
    const { rows } = await db.query<{ n: string }>(sql, [before.toISOString(), BATCH])
    const n = Number(rows[0]?.n ?? 0)
    total += n
    if (n < BATCH) break
  }
  return total
}

/** Apaga em lotes (sem transação longa nem bloqueio). Idempotente. */
export async function runRetention(db: SqlExecutor, now: Date, policy: RetentionPolicy, log: Logger): Promise<{ outbox: number; clicks: number }> {
  if (policy.outboxPublishedDays < 1 || policy.clicksDays < 1) throw new RangeError('retenção precisa de ao menos 1 dia')
  const day = 86_400_000
  const outbox = await purge(
    db,
    `WITH d AS (DELETE FROM outbox WHERE seq IN (SELECT seq FROM outbox WHERE published_at IS NOT NULL AND published_at < $1::timestamptz ORDER BY seq LIMIT $2) RETURNING 1) SELECT count(*) AS n FROM d`,
    new Date(now.getTime() - policy.outboxPublishedDays * day),
  )
  const clicks = await purge(
    db,
    `WITH d AS (DELETE FROM affiliate_clicks WHERE id IN (SELECT id FROM affiliate_clicks WHERE clicked_at < $1::timestamptz ORDER BY id LIMIT $2) RETURNING 1) SELECT count(*) AS n FROM d`,
    new Date(now.getTime() - policy.clicksDays * day),
  )
  if (outbox + clicks > 0) log.info('retenção: linhas apagadas', { outbox, clicks })
  return { outbox, clicks }
}
