import type { SqlExecutor } from '@comparador/shared'
import type { CrawlTarget, CrawlTier } from '../domain/crawl-target.ts'
import type { CrawlTargetRepository, DiscoveredTarget } from '../domain/crawl-target-repository.ts'

interface Row {
  store_id: string
  url: string
  tier: CrawlTier
  next_run_at: Date | string
  last_modified: Date | string | null
  consecutive_errors: number
}
const toDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v))
const toTarget = (r: Row): CrawlTarget => ({
  storeId: r.store_id, url: r.url, tier: r.tier, nextRunAt: toDate(r.next_run_at),
  lastModified: r.last_modified === null ? null : toDate(r.last_modified), consecutiveErrors: r.consecutive_errors,
})

export class PostgresCrawlTargetRepository implements CrawlTargetRepository {
    private readonly db: SqlExecutor
  constructor(db: SqlExecutor) {
    this.db = db}

  async upsertDiscovered(items: DiscoveredTarget[], now: Date): Promise<{ inserted: number; advanced: number }> {
    let inserted = 0
    let advanced = 0
    await this.db.transaction(async (tx) => {
      for (const item of items) {
        const existing = await tx.query<{ last_modified: Date | string | null }>(
          'SELECT last_modified FROM crawl_targets WHERE store_id = $1 AND url = $2 FOR UPDATE',
          [item.storeId, item.url],
        )
        const row = existing.rows[0]
        if (!row) {
          const res = await tx.query(
            `INSERT INTO crawl_targets (store_id, url, tier, next_run_at, last_modified) VALUES ($1, $2, 'COLD', $3, $4)
             ON CONFLICT (store_id, url) DO NOTHING`,
            [item.storeId, item.url, now.toISOString(), item.lastModified?.toISOString() ?? null],
          )
          if (res.rowCount > 0) inserted++
          continue
        }
        const stored = row.last_modified === null ? null : toDate(row.last_modified)
        const newer = item.lastModified !== null && (stored === null || item.lastModified > stored)
        if (newer) {
          await tx.query(
            'UPDATE crawl_targets SET last_modified = $3, next_run_at = LEAST(next_run_at, $4::timestamptz) WHERE store_id = $1 AND url = $2',
            [item.storeId, item.url, item.lastModified!.toISOString(), now.toISOString()],
          )
          advanced++
        }
      }
    })
    return { inserted, advanced }
  }

  async claimDue(limit: number, now: Date, leaseMs: number): Promise<CrawlTarget[]> {
    const { rows } = await this.db.query<Row>(
      `UPDATE crawl_targets SET claimed_until = $2::timestamptz + make_interval(secs => $3::double precision)
       WHERE (store_id, url) IN (
         SELECT store_id, url FROM crawl_targets
         WHERE next_run_at <= $2::timestamptz AND (claimed_until IS NULL OR claimed_until <= $2::timestamptz)
         ORDER BY CASE tier WHEN 'HOT' THEN 0 WHEN 'WARM' THEN 1 ELSE 2 END, next_run_at, store_id, url
         LIMIT $1
         FOR UPDATE SKIP LOCKED)
       RETURNING store_id, url, tier, next_run_at, last_modified, consecutive_errors`,
      [limit, now.toISOString(), leaseMs / 1000],
    )
    return rows.map(toTarget).sort((a, b) => a.nextRunAt.getTime() - b.nextRunAt.getTime() || (a.url < b.url ? -1 : 1))
  }

  async save(t: CrawlTarget): Promise<void> {
    await this.db.query(
      'UPDATE crawl_targets SET next_run_at = $3, consecutive_errors = $4, claimed_until = NULL WHERE store_id = $1 AND url = $2',
      [t.storeId, t.url, t.nextRunAt.toISOString(), t.consecutiveErrors],
    )
  }

  async setTier(storeId: string, url: string, tier: CrawlTier): Promise<void> {
    await this.db.query('UPDATE crawl_targets SET tier = $3 WHERE store_id = $1 AND url = $2', [storeId, url, tier])
  }
}
