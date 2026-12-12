import { canonicalListingUrl } from '@comparador/shared'
import { Gtin } from '../domain/gtin.ts'
import type { Candidate, ManualMappings, ProductIndex } from '../domain/ports.ts'
import { analyzeTitle, type TitleInfo } from '../domain/title.ts'

export class InMemoryProductIndex implements ProductIndex {
  private readonly byGtin = new Map<string, Candidate[]>()
  private readonly info = new Map<Candidate, TitleInfo>()
  private readonly docFreq = new Map<string, number>()

  constructor(products: Candidate[]) {
    for (const p of products) {
      for (const g of p.gtins) {
        const parsed = Gtin.parse(g)
        if (parsed) this.byGtin.set(parsed.value, [...(this.byGtin.get(parsed.value) ?? []), p])
      }
      const info = analyzeTitle(p.name)
      this.info.set(p, info)
      for (const t of info.tokens) this.docFreq.set(t, (this.docFreq.get(t) ?? 0) + 1)
    }
  }

  async findByGtin(gtin14: string): Promise<Candidate[]> {
    return this.byGtin.get(gtin14) ?? []
  }

  /** Ranqueia por tokens em comum, ponderando tokens raros, ANTES de aplicar o limite. */
  async searchByTitle(title: string, limit: number): Promise<Candidate[]> {
    const wanted = analyzeTitle(title).tokens
    const scored: { c: Candidate; score: number }[] = []
    for (const [c, info] of this.info) {
      let score = 0
      for (const t of wanted) if (info.tokens.has(t)) score += 1 / (this.docFreq.get(t) ?? 1)
      if (score > 0) scored.push({ c, score })
    }
    scored.sort((a, b) => b.score - a.score || (a.c.productId < b.c.productId ? -1 : 1))
    return scored.slice(0, limit).map((s) => s.c)
  }
}

export class InMemoryManualMappings implements ManualMappings {
  private readonly map = new Map<string, string>()

  /** Mesma canonicalização de URL do pricing (função única em @comparador/shared). Lança em loja/URL inválidas. */
  private key(storeId: string, url: string): string {
    const store = storeId.trim()
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(store)) throw new RangeError(`storeId inválido: "${storeId}"`) // mesma regra do pricing
    return `${store} ${canonicalListingUrl(url)}`
  }
  async find(storeId: string, url: string): Promise<string | null> {
    return this.map.get(this.key(storeId, url)) ?? null
  }
  async set(storeId: string, url: string, productId: string): Promise<void> {
    if (!productId.trim()) throw new RangeError('productId vazio')
    this.map.set(this.key(storeId, url), productId)
  }
}
