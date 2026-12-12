import type { SqlExecutor } from '@comparador/shared'
import type { Click } from '../domain/click.ts'
import type { ClickRepository, KnownOffer, OfferDirectory } from '../domain/ports.ts'

/** Lê as ofertas pelo id público (coluna gerada `offers.public_id` (md5 da chave: identificador opaco, não é segredo; a segurança vem de só redirecionar para ofertas conhecidas)). Somente leitura. */
export class PostgresOfferDirectory implements OfferDirectory {
  private readonly db: SqlExecutor
  constructor(db: SqlExecutor) {
    this.db = db
  }
  async findByPublicId(publicId: string): Promise<KnownOffer | null> {
    if (!/^[a-f0-9]{24}$/.test(publicId)) return null
    const { rows } = await this.db.query<{ store_id: string; url: string; product_id: string | null; available: boolean }>(
      'SELECT store_id, url, product_id, available FROM offers WHERE public_id = $1',
      [publicId],
    )
    const r = rows[0]
    return r ? { storeId: r.store_id, url: r.url, productId: r.product_id, available: r.available } : null
  }
}

export class PostgresClickRepository implements ClickRepository {
  private readonly db: SqlExecutor
  constructor(db: SqlExecutor) {
    this.db = db
  }
  async record(c: Click): Promise<void> {
    await this.db.query('INSERT INTO affiliate_clicks (store_id, url, product_id, clicked_at, ip_hash, user_agent) VALUES ($1, $2, $3, $4, $5, $6)', [c.storeId, c.url, c.productId, c.at.toISOString(), c.ipHash, c.userAgent])
  }
  async summary(since: Date) {
    const s = since.toISOString()
    const byStore = await this.db.query<{ store_id: string; clicks: string; uniques: string }>(
      'SELECT store_id, count(*) AS clicks, count(DISTINCT ip_hash) AS uniques FROM affiliate_clicks WHERE clicked_at >= $1::timestamptz GROUP BY store_id ORDER BY clicks DESC, store_id',
      [s],
    )
    const top = await this.db.query<{ product_id: string; clicks: string }>(
      'SELECT product_id, count(*) AS clicks FROM affiliate_clicks WHERE clicked_at >= $1::timestamptz AND product_id IS NOT NULL GROUP BY product_id ORDER BY clicks DESC, product_id LIMIT 20',
      [s],
    )
    return {
      byStore: byStore.rows.map((r) => ({ storeId: r.store_id, clicks: Number(r.clicks), uniques: Number(r.uniques) })),
      topProducts: top.rows.map((r) => ({ productId: r.product_id, clicks: Number(r.clicks) })),
    }
  }
}
