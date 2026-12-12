import { randomUUID } from 'node:crypto'
import type { SqlExecutor } from '@comparador/shared'
import type { CrawlStatus, CrawlTarget, CrawlTier } from '../domain/crawl-target.ts'
import type { CrawlTargetRepository, DiscoveredTarget } from '../domain/crawl-target-repository.ts'

interface Row {
  store_id: string
  url: string
  tier: CrawlTier
  next_run_at: Date | string
  last_modified: Date | string | null
  consecutive_errors: number
  consecutive_not_found: number
  status: CrawlStatus
  claim_token: string | null
}
const COLUMNS = 'store_id, url, tier, next_run_at, last_modified, consecutive_errors, status, claim_token'
const toDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v))
const toTarget = (r: Row): CrawlTarget => ({
  storeId: r.store_id, url: r.url, tier: r.tier, nextRunAt: toDate(r.next_run_at),
  lastModified: r.last_modified === null ? null : toDate(r.last_modified), consecutiveErrors: r.consecutive_errors, consecutiveNotFound: r.consecutive_not_found,
  status: r.status, claimToken: r.claim_token,
})

/** Tamanho do lote do upsert: equilibra round-trips e o tempo que os locks de linha ficam seguros. */
const UPSERT_CHUNK = 2000

export class PostgresCrawlTargetRepository implements CrawlTargetRepository {
  private readonly db: SqlExecutor
  constructor(db: SqlExecutor) {
    this.db = db
  }

  async upsertDiscovered(items: DiscoveredTarget[], now: Date): Promise<{ inserted: number; advanced: number }> {
    // por loja; URL repetida no lote vale pelo lastModified mais novo (ON CONFLICT não aceita a mesma linha duas vezes)
    const byStore = new Map<string, Map<string, Date | null>>()
    for (const it of items) {
      const urls = byStore.get(it.storeId) ?? new Map<string, Date | null>()
      const prev = urls.get(it.url)
      if (prev === undefined || (it.lastModified && (!prev || it.lastModified > prev))) urls.set(it.url, it.lastModified)
      byStore.set(it.storeId, urls)
    }
    let inserted = 0
    let advanced = 0
    for (const [storeId, urls] of byStore) {
      // ordem estável: dois syncs concorrentes travam as linhas na mesma ordem (sem deadlock)
      const rows = [...urls.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
        const chunk = rows.slice(i, i + UPSERT_CHUNK)
        const res = await this.db.query<{ inserted: boolean }>(
          `INSERT INTO crawl_targets (store_id, url, tier, next_run_at, last_modified)
           SELECT $1, t.url, 'COLD', $2::timestamptz, t.last_modified
           FROM unnest($3::text[], $4::timestamptz[]) AS t(url, last_modified)
           ON CONFLICT (store_id, url) DO UPDATE SET
             last_modified = EXCLUDED.last_modified,
             next_run_at = LEAST(crawl_targets.next_run_at, $2::timestamptz),
             status = CASE WHEN crawl_targets.status = 'GONE' THEN 'ACTIVE' ELSE crawl_targets.status END,
             consecutive_errors = CASE WHEN crawl_targets.status = 'GONE' THEN 0 ELSE crawl_targets.consecutive_errors END,
             consecutive_not_found = CASE WHEN crawl_targets.status = 'GONE' THEN 0 ELSE crawl_targets.consecutive_not_found END
           WHERE EXCLUDED.last_modified IS NOT NULL
             AND (crawl_targets.last_modified IS NULL OR EXCLUDED.last_modified > crawl_targets.last_modified)
           RETURNING (xmax = 0) AS inserted`,
          [storeId, now.toISOString(), chunk.map(([u]) => u), chunk.map(([, lm]) => lm?.toISOString() ?? null)],
        )
        for (const r of res.rows) r.inserted ? inserted++ : advanced++
      }
    }
    return { inserted, advanced }
  }

  async claimDue(limit: number, now: Date, leaseMs: number): Promise<CrawlTarget[]> {
    const token = randomUUID()
    const { rows } = await this.db.query<Row>(
      `UPDATE crawl_targets SET claimed_until = $2::timestamptz + make_interval(secs => $3::double precision), claim_token = $4
       FROM (
         SELECT store_id, url FROM crawl_targets
         WHERE status = 'ACTIVE' AND next_run_at <= $2::timestamptz AND (claimed_until IS NULL OR claimed_until <= $2::timestamptz)
         ORDER BY CASE tier WHEN 'HOT' THEN 0 WHEN 'WARM' THEN 1 ELSE 2 END, next_run_at, store_id, url
         LIMIT $1
         FOR UPDATE SKIP LOCKED) AS due
       WHERE crawl_targets.store_id = due.store_id AND crawl_targets.url = due.url
       RETURNING crawl_targets.store_id, crawl_targets.url, crawl_targets.tier, crawl_targets.next_run_at, crawl_targets.last_modified,
                 crawl_targets.consecutive_errors, crawl_targets.consecutive_not_found, crawl_targets.status, crawl_targets.claim_token`,
      [limit, now.toISOString(), leaseMs / 1000, token],
    )
    const rank = { HOT: 0, WARM: 1, COLD: 2 } as const
    return rows.map(toTarget).sort((a, b) => rank[a.tier] - rank[b.tier] || a.nextRunAt.getTime() - b.nextRunAt.getTime() || (a.url < b.url ? -1 : 1))
  }

  async save(t: CrawlTarget): Promise<boolean> {
    if (t.claimToken === null) return false
    // se o sitemap avançou o lastModified durante a coleta, mantém o agendamento mais cedo (a mudança não espera 24 h)
    const res = await this.db.query(
      `UPDATE crawl_targets SET
         next_run_at = CASE WHEN last_modified IS DISTINCT FROM $6::timestamptz THEN LEAST(next_run_at, $3::timestamptz) ELSE $3::timestamptz END,
         consecutive_errors = $4, consecutive_not_found = $7, claimed_until = NULL, claim_token = NULL
       WHERE store_id = $1 AND url = $2 AND claim_token = $5`,
      [t.storeId, t.url, t.nextRunAt.toISOString(), t.consecutiveErrors, t.claimToken, t.lastModified?.toISOString() ?? null, t.consecutiveNotFound],
    )
    return res.rowCount > 0
  }

  async markGone(t: CrawlTarget): Promise<boolean> {
    if (t.claimToken === null) return false
    const res = await this.db.query(
      // recusa se o sitemap avançou o lastModified durante a coleta (GONE obsoleto): o chamador só reagenda
      `UPDATE crawl_targets SET status = 'GONE', consecutive_errors = $3, consecutive_not_found = $6, claimed_until = NULL, claim_token = NULL
       WHERE store_id = $1 AND url = $2 AND claim_token = $4 AND last_modified IS NOT DISTINCT FROM $5::timestamptz`,
      [t.storeId, t.url, t.consecutiveErrors, t.claimToken, t.lastModified?.toISOString() ?? null, t.consecutiveNotFound],
    )
    return res.rowCount > 0
  }

  async release(targets: readonly CrawlTarget[]): Promise<void> {
    const owned = targets.filter((t) => t.claimToken !== null)
    if (owned.length === 0) return
    await this.db.query(
      // trava as linhas na MESMA ordem do upsertDiscovered (store_id, url): sem deadlock entre os dois
      `UPDATE crawl_targets SET claimed_until = NULL, claim_token = NULL
       WHERE (store_id, url) IN (
         SELECT c.store_id, c.url FROM crawl_targets c
         WHERE (c.store_id, c.url, c.claim_token) IN (SELECT * FROM unnest($1::text[], $2::text[], $3::text[]))
         ORDER BY c.store_id, c.url
         FOR UPDATE)`,
      [owned.map((t) => t.storeId), owned.map((t) => t.url), owned.map((t) => t.claimToken)],
    )
  }

  async setTier(storeId: string, url: string, tier: CrawlTier): Promise<void> {
    await this.db.query('UPDATE crawl_targets SET tier = $3 WHERE store_id = $1 AND url = $2', [storeId, url, tier])
  }
}
