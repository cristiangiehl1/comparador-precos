import { searchTokens } from '@comparador/catalog'
import type { SqlExecutor } from '@comparador/shared'

/** Preço efetivo = min(por, Pix). Mesma regra do domínio de preços, aqui só para ordenar/exibir (leitura). */
const EFFECTIVE = 'LEAST(o.price_to_cents, COALESCE(o.pix_price_cents, o.price_to_cents))'

const STORE_NAMES: Record<string, string> = { mecadosjogos: 'Meca dos Jogos' }

export interface GameRow { id: string; slug: string; name: string; kind: 'BASE' | 'EXPANSION'; bestPriceCents: number | null; availableOffers: number }

/** Read models: consultas SQL de leitura, sem regra de negócio. */
export class ReadModel {
  private readonly db: SqlExecutor
  constructor(db: SqlExecutor) {
    this.db = db
  }

  async listGames(q: string | undefined, limit: number, offset: number): Promise<{ items: GameRow[]; total: number }> {
    const tokens = q ? searchTokens(q) : []
    if (q && tokens.length === 0) return { items: [], total: 0 }
    const search = tokens.length > 0
    const where = search ? "WHERE to_tsvector('simple', p.name_search) @@ to_tsquery('simple', $1)" : ''
    const args: unknown[] = search ? [tokens.join(' | ')] : []
    const order = search ? "ORDER BY ts_rank(to_tsvector('simple', p.name_search), to_tsquery('simple', $1)) DESC, p.name, p.id" : 'ORDER BY p.name, p.id'
    const n = args.length
    const { rows } = await this.db.query<{ id: string; slug: string; name: string; kind: 'BASE' | 'EXPANSION'; best: number | null; avail: number | string }>(
      `SELECT p.id, p.slug, p.name, p.kind, b.best, b.avail
       FROM products p
       LEFT JOIN LATERAL (SELECT min(${EFFECTIVE}) AS best, count(*) AS avail FROM offers o WHERE o.product_id = p.id AND o.available) b ON true
       ${where} ${order} LIMIT $${n + 1} OFFSET $${n + 2}`,
      [...args, limit, offset],
    )
    const total = await this.db.query<{ c: string }>(`SELECT count(*) AS c FROM products p ${where}`, args)
    return {
      items: rows.map((r) => ({ id: r.id, slug: r.slug, name: r.name, kind: r.kind, bestPriceCents: r.best, availableOffers: Number(r.avail) })),
      total: Number(total.rows[0]?.c ?? 0),
    }
  }

  async gameBySlug(slug: string): Promise<{ id: string; slug: string; name: string; kind: 'BASE' | 'EXPANSION'; gtins: string[] } | null> {
    const { rows } = await this.db.query<{ id: string; slug: string; name: string; kind: 'BASE' | 'EXPANSION'; gtins: string[] }>(
      `SELECT p.id, p.slug, p.name, p.kind, COALESCE((SELECT array_agg(g.gtin ORDER BY g.gtin) FROM product_gtins g WHERE g.product_id = p.id), '{}') AS gtins
       FROM products p WHERE p.slug = $1`,
      [slug],
    )
    return rows[0] ?? null
  }

  /** Disponíveis primeiro, do menor para o maior preço efetivo. */
  async offersOf(productId: string) {
    const { rows } = await this.db.query<{
      public_id: string; store_id: string; url: string; available: boolean; price_from_cents: number; price_to_cents: number; pix_price_cents: number | null
      effective: number; lowest_effective_cents: number | null; observed_at: Date | string
    }>(
      `SELECT o.public_id, o.store_id, o.url, o.available, o.price_from_cents, o.price_to_cents, o.pix_price_cents, ${EFFECTIVE} AS effective, o.lowest_effective_cents, o.observed_at
       FROM offers o WHERE o.product_id = $1 ORDER BY o.available DESC, effective ASC, o.store_id, o.url`,
      [productId],
    )
    return rows.map((r) => ({
      offerId: r.public_id, storeId: r.store_id, url: r.url, available: r.available, priceFromCents: r.price_from_cents, priceToCents: r.price_to_cents,
      pixPriceCents: r.pix_price_cents, effectivePriceCents: r.effective, lowestEffectivePriceCents: r.lowest_effective_cents,
      observedAt: new Date(r.observed_at).toISOString(),
    }))
  }

  async history(productId: string, days: number, now: Date) {
    const since = new Date(now.getTime() - days * 86_400_000)
    const { rows } = await this.db.query<{ store_id: string; url: string; at: Date | string; available: boolean; price_to_cents: number; pix_price_cents: number | null; effective: number }>(
      `SELECT o.store_id, o.url, pp.at, pp.available, pp.price_to_cents, pp.pix_price_cents,
              LEAST(pp.price_to_cents, COALESCE(pp.pix_price_cents, pp.price_to_cents)) AS effective
       FROM price_points pp JOIN offers o ON o.listing_key = pp.listing_key
       WHERE o.product_id = $1 AND pp.at >= $2::timestamptz
       ORDER BY o.store_id, o.url, pp.at
       LIMIT 20000`,
      [productId, since.toISOString()],
    )
    const series = new Map<string, { storeId: string; url: string; points: { at: string; available: boolean; priceToCents: number; pixPriceCents: number | null; effectivePriceCents: number }[] }>()
    for (const r of rows) {
      const k = `${r.store_id} ${r.url}`
      const s = series.get(k) ?? { storeId: r.store_id, url: r.url, points: [] }
      series.set(k, s)
      s.points.push({ at: new Date(r.at).toISOString(), available: r.available, priceToCents: r.price_to_cents, pixPriceCents: r.pix_price_cents, effectivePriceCents: r.effective })
    }
    return [...series.values()]
  }

  async stores() {
    const { rows } = await this.db.query<{ store_id: string; offers: string; avail: string; matched: string }>(
      `SELECT store_id, count(*) AS offers, count(*) FILTER (WHERE available) AS avail, count(product_id) AS matched FROM offers GROUP BY store_id ORDER BY store_id`,
    )
    return rows.map((r) => ({ id: r.store_id, name: STORE_NAMES[r.store_id] ?? r.store_id, offers: Number(r.offers), availableOffers: Number(r.avail), matchedOffers: Number(r.matched) }))
  }
}
