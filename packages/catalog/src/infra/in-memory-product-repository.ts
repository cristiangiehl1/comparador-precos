import type { Product } from '../domain/product.ts'
import { ProductAlreadyExistsError, type ProductRepository } from '../domain/product-repository.ts'
import { searchTokens } from '../domain/search-text.ts'

export class InMemoryProductRepository implements ProductRepository {
  private readonly byId = new Map<string, Product>()
  private readonly slugs = new Set<string>()

  async add(product: Product): Promise<void> {
    if (this.byId.has(product.id)) throw new ProductAlreadyExistsError('id', product.id)
    if (this.slugs.has(product.slug)) throw new ProductAlreadyExistsError('slug', product.slug)
    this.byId.set(product.id, product)
    this.slugs.add(product.slug)
  }

  async findById(id: string): Promise<Product | null> {
    return this.byId.get(id) ?? null
  }

  async findByGtin(gtin14: string): Promise<Product[]> {
    return [...this.byId.values()].filter((p) => p.gtins.includes(gtin14)).sort((a, b) => (a.id < b.id ? -1 : 1))
  }

  async search(tokens: string[], limit: number): Promise<Product[]> {
    const docs = [...this.byId.values()].map((p) => ({ p, t: new Set(searchTokens(p.name)) }))
    const freq = new Map<string, number>()
    for (const d of docs) for (const t of d.t) freq.set(t, (freq.get(t) ?? 0) + 1)
    const scored: { p: Product; score: number }[] = []
    for (const d of docs) {
      let score = 0
      for (const t of tokens) if (d.t.has(t)) score += 1 / (freq.get(t) ?? 1)
      if (score > 0) scored.push({ p: d.p, score })
    }
    scored.sort((a, b) => b.score - a.score || (a.p.id < b.p.id ? -1 : 1))
    return scored.slice(0, limit).map((s) => s.p)
  }
}
