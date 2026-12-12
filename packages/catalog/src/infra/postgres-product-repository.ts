import type { SqlExecutor } from '@comparador/shared'
import { Product, type ProductKind } from '../domain/product.ts'
import { ProductAlreadyExistsError, type ProductRepository } from '../domain/product-repository.ts'

interface Row { id: string; slug: string; name: string; kind: ProductKind; gtins: string[] | null }

const SELECT = `SELECT p.id, p.slug, p.name, p.kind,
  COALESCE((SELECT array_agg(g.gtin ORDER BY g.gtin) FROM product_gtins g WHERE g.product_id = p.id), '{}') AS gtins
  FROM products p`

const toProduct = (r: Row): Product => Product.restore({ id: r.id, slug: r.slug, name: r.name, kind: r.kind, gtins: r.gtins ?? [] })

export class PostgresProductRepository implements ProductRepository {
  private readonly db: SqlExecutor
  constructor(db: SqlExecutor) {
    this.db = db
  }

  async add(product: Product): Promise<void> {
    await this.db.transaction(async (tx) => {
      try {
        await tx.query('INSERT INTO products (id, slug, name, kind, name_search) VALUES ($1, $2, $3, $4, $5)', [product.id, product.slug, product.name, product.kind, product.searchText])
      } catch (e) {
        const err = e as { code?: string; constraint?: string }
        if (err.code === '23505') throw new ProductAlreadyExistsError(err.constraint === 'products_slug_key' ? 'slug' : 'id', err.constraint === 'products_slug_key' ? product.slug : product.id)
        throw e
      }
      if (product.gtins.length > 0) {
        await tx.query('INSERT INTO product_gtins (gtin, product_id) SELECT g, $2 FROM unnest($1::text[]) AS g', [[...product.gtins], product.id])
      }
    })
  }

  async findById(id: string): Promise<Product | null> {
    const { rows } = await this.db.query<Row>(`${SELECT} WHERE p.id = $1`, [id])
    return rows[0] ? toProduct(rows[0]) : null
  }

  async findByGtin(gtin14: string): Promise<Product[]> {
    const { rows } = await this.db.query<Row>(`${SELECT} WHERE p.id IN (SELECT product_id FROM product_gtins WHERE gtin = $1) ORDER BY p.id`, [gtin14])
    return rows.map(toProduct)
  }

  async search(tokens: string[], limit: number): Promise<Product[]> {
    const safe = tokens.filter((t) => /^[a-z0-9]+$/.test(t)) // tokens vêm de searchTokens; o filtro impede operador de tsquery
    if (safe.length === 0 || limit < 1) return []
    // OR entre tokens; ts_rank ordena por frequência. Peso de raridade fica a cargo do matching (titleSimilarity decide).
    const { rows } = await this.db.query<Row>(
      `${SELECT}, to_tsquery('simple', $1) q
       WHERE to_tsvector('simple', p.name_search) @@ q
       ORDER BY ts_rank(to_tsvector('simple', p.name_search), q) DESC, p.id
       LIMIT $2`,
      [safe.join(' | '), limit],
    )
    return rows.map(toProduct)
  }
}
