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
    // prefixo (`cata:*` acha "Catan") nos tokens com 2+ caracteres; tokens vêm de searchTokens (só [a-z0-9]), sem operador injetável
    const query = tokens.map((t) => (t.length >= 2 ? `${t}:*` : t)).join(' | ')
    const where = search ? "WHERE to_tsvector('simple', p.name_search) @@ to_tsquery('simple', $1)" : ''
    const args: unknown[] = search ? [query] : []
    const rank = search ? "ts_rank(to_tsvector('simple', p.name_search), to_tsquery('simple', $1))" : '0'
    const n = args.length
    // pagina PRIMEIRO (só `limit` jogos) e só então calcula o melhor preço por jogo: custo ~ página, não ~ catálogo
    const { rows } = await this.db.query<{ id: string; slug: string; name: string; kind: 'BASE' | 'EXPANSION'; best: number | null; avail: number | string }>(
      `SELECT p.id, p.slug, p.name, p.kind, b.best, b.avail
       FROM (SELECT p.id, p.slug, p.name, p.kind, ${rank} AS rank FROM products p ${where} ORDER BY rank DESC, p.name, p.id LIMIT $${n + 1} OFFSET $${n + 2}) p
       LEFT JOIN LATERAL (SELECT min(${EFFECTIVE}) AS best, count(*) AS avail FROM offers o WHERE o.product_id = p.id AND o.available) b ON true
       ORDER BY p.rank DESC, p.name, p.id`,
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

  /**
   * Série por oferta. Inclui o último ponto ANTERIOR à janela (levado a `since`): preço que não mudou dentro da
   * janela continua vigente e aparece. No máximo PER_LISTING pontos por oferta (os mais recentes); `truncated` avisa.
   */
  async history(productId: string, days: number, now: Date) {
    const since = new Date(now.getTime() - days * 86_400_000)
    const PER_LISTING = 1000
    const { rows } = await this.db.query<{ store_id: string; url: string; at: Date | string; available: boolean; price_to_cents: number; pix_price_cents: number | null; effective: number; rn: string; before: boolean }>(
      `WITH pts AS (
         SELECT o.store_id, o.url, pp.listing_key, pp.at, pp.available, pp.price_to_cents, pp.pix_price_cents,
                LEAST(pp.price_to_cents, COALESCE(pp.pix_price_cents, pp.price_to_cents)) AS effective,
                (pp.at < $2::timestamptz) AS before
         FROM price_points pp JOIN offers o ON o.listing_key = pp.listing_key
         WHERE o.product_id = $1
       ), ranked AS (
         SELECT *, row_number() OVER (PARTITION BY listing_key ORDER BY at DESC) AS rn_all,
                   row_number() OVER (PARTITION BY listing_key, before ORDER BY at DESC) AS rn
         FROM pts
       )
       SELECT store_id, url, at, available, price_to_cents, pix_price_cents, effective, rn, before
       FROM ranked
       WHERE (before = false AND rn <= $3) OR (before = true AND rn = 1)
       ORDER BY store_id, url, at`,
      [productId, since.toISOString(), PER_LISTING + 1],
    )
    let truncated = false
    const series = new Map<string, { storeId: string; url: string; points: { at: string; available: boolean; priceToCents: number; pixPriceCents: number | null; effectivePriceCents: number }[] }>()
    for (const r of rows) {
      if (!r.before && Number(r.rn) > PER_LISTING) { truncated = true; continue } // o ponto extra só serve para detectar o corte
      const k = `${r.store_id} ${r.url}`
      const s = series.get(k) ?? { storeId: r.store_id, url: r.url, points: [] }
      series.set(k, s)
      const at = r.before ? since : new Date(r.at) // o ponto anterior à janela vale desde o início dela
      s.points.push({ at: at.toISOString(), available: r.available, priceToCents: r.price_to_cents, pixPriceCents: r.pix_price_cents, effectivePriceCents: r.effective })
    }
    return { series: [...series.values()], truncated }
  }

  async stores() {
    const { rows } = await this.db.query<{ store_id: string; offers: string; avail: string; matched: string }>(
      `SELECT store_id, count(*) AS offers, count(*) FILTER (WHERE available) AS avail, count(product_id) AS matched FROM offers GROUP BY store_id ORDER BY store_id`,
    )
    return rows.map((r) => ({ id: r.store_id, name: STORE_NAMES[r.store_id] ?? r.store_id, offers: Number(r.offers), availableOffers: Number(r.avail), matchedOffers: Number(r.matched) }))
  }
}
