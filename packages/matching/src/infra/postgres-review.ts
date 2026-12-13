import { canonicalListingUrl, type SqlExecutor } from '@comparador/shared'
import type { ManualMappings } from '../domain/ports.ts'
import { ReviewNotPendingError, type ReviewEnqueue, type ReviewRecord, type ReviewRepository, type ReviewStatus } from '../domain/review.ts'

const STORE = /^[a-z0-9][a-z0-9_-]*$/

function key(storeId: string, url: string): [string, string] {
  if (!STORE.test(storeId.trim())) throw new RangeError(`storeId inválido: "${storeId}"`)
  return [storeId.trim(), canonicalListingUrl(url)]
}

interface Row { store_id: string; url: string; title: string; status: ReviewStatus; result: ReviewRecord['result'] | string; product_id: string | null; decided_by: string | null; decided_at: Date | string | null; applied_at: Date | string | null }
const COLS = 'store_id, url, title, status, result, product_id, decided_by, decided_at, applied_at'
const toRecord = (r: Row): ReviewRecord => ({
  storeId: r.store_id, url: r.url, title: r.title, status: r.status,
  result: typeof r.result === 'string' ? (JSON.parse(r.result) as ReviewRecord['result']) : r.result,
  productId: r.product_id, decidedBy: r.decided_by, decidedAt: r.decided_at ? new Date(r.decided_at) : null, appliedAt: r.applied_at ? new Date(r.applied_at) : null,
})

/** Mapeamentos manuais (decisão humana) em Postgres. */
export class PostgresManualMappings implements ManualMappings {
  private readonly db: SqlExecutor
  constructor(db: SqlExecutor) {
    this.db = db
  }
  async find(storeId: string, url: string): Promise<string | null> {
    const [s, u] = key(storeId, url)
    const { rows } = await this.db.query<{ product_id: string }>('SELECT product_id FROM manual_mappings WHERE store_id = $1 AND url = $2', [s, u])
    return rows[0]?.product_id ?? null
  }
  async set(storeId: string, url: string, productId: string): Promise<void> {
    if (!productId.trim()) throw new RangeError('productId vazio')
    const [s, u] = key(storeId, url)
    await this.db.query(
      'INSERT INTO manual_mappings (store_id, url, product_id) VALUES ($1, $2, $3) ON CONFLICT (store_id, url) DO UPDATE SET product_id = EXCLUDED.product_id, decided_at = now()',
      [s, u, productId],
    )
  }
}

export class PostgresReviewRepository implements ReviewRepository {
  private readonly db: SqlExecutor
  constructor(db: SqlExecutor) {
    this.db = db
  }

  async enqueue(item: ReviewEnqueue): Promise<void> {
    const [s, u] = key(item.listing.storeId, item.listing.url)
    // PENDENTE é atualizada; APROVADO/REJEITADO não é reaberto
    await this.db.query(
      `INSERT INTO review_items (store_id, url, title, status, result) VALUES ($1, $2, $3, 'PENDING', $4::jsonb)
       ON CONFLICT (store_id, url) DO UPDATE SET title = EXCLUDED.title, result = EXCLUDED.result, updated_at = now()
       WHERE review_items.status = 'PENDING'`,
      [s, u, item.listing.title, JSON.stringify(item.result)],
    )
  }

  async pending(limit: number): Promise<ReviewRecord[]> {
    const { rows } = await this.db.query<Row>(`SELECT ${COLS} FROM review_items WHERE status = 'PENDING' ORDER BY created_at, store_id, url LIMIT $1`, [limit])
    return rows.map(toRecord)
  }

  async find(storeId: string, url: string): Promise<ReviewRecord | null> {
    const [s, u] = key(storeId, url)
    const { rows } = await this.db.query<Row>(`SELECT ${COLS} FROM review_items WHERE store_id = $1 AND url = $2`, [s, u])
    return rows[0] ? toRecord(rows[0]) : null
  }

  async approve(storeId: string, url: string, productId: string, decidedBy: string, at: Date): Promise<void> {
    if (!productId.trim()) throw new RangeError('productId vazio')
    const [s, u] = key(storeId, url)
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE review_items SET status = 'APPROVED', product_id = $3, decided_by = $4, decided_at = $5, updated_at = now()
         WHERE store_id = $1 AND url = $2 AND status = 'PENDING' RETURNING 1`,
        [s, u, productId, decidedBy, at.toISOString()],
      )
      if (rows.length === 0) throw new ReviewNotPendingError(s, u, (await this.find(s, u))?.status ?? null)
      await tx.query(
        'INSERT INTO manual_mappings (store_id, url, product_id, decided_by) VALUES ($1, $2, $3, $4) ON CONFLICT (store_id, url) DO UPDATE SET product_id = EXCLUDED.product_id, decided_by = EXCLUDED.decided_by, decided_at = now()',
        [s, u, productId, decidedBy],
      )
    })
  }

  async approvedNotApplied(limit: number): Promise<ReviewRecord[]> {
    const { rows } = await this.db.query<Row>(`SELECT ${COLS} FROM review_items WHERE status = 'APPROVED' AND applied_at IS NULL ORDER BY last_attempt_at ASC NULLS FIRST, decided_at, store_id, url LIMIT $1`, [limit])
    return rows.map(toRecord)
  }

  async markAttempt(storeId: string, url: string, at: Date): Promise<void> {
    const [s, u] = key(storeId, url)
    await this.db.query("UPDATE review_items SET last_attempt_at = $3 WHERE store_id = $1 AND url = $2 AND status = 'APPROVED' AND applied_at IS NULL", [s, u, at.toISOString()])
  }

  async markApplied(storeId: string, url: string, at: Date): Promise<void> {
    const [s, u] = key(storeId, url)
    await this.db.query("UPDATE review_items SET applied_at = $3 WHERE store_id = $1 AND url = $2 AND status = 'APPROVED' AND applied_at IS NULL", [s, u, at.toISOString()])
  }

  async reject(storeId: string, url: string, decidedBy: string, at: Date): Promise<void> {
    const [s, u] = key(storeId, url)
    const { rows } = await this.db.query(
      `UPDATE review_items SET status = 'REJECTED', decided_by = $3, decided_at = $4, updated_at = now()
       WHERE store_id = $1 AND url = $2 AND status = 'PENDING' RETURNING 1`,
      [s, u, decidedBy, at.toISOString()],
    )
    if (rows.length === 0) throw new ReviewNotPendingError(s, u, (await this.find(s, u))?.status ?? null)
  }
}
