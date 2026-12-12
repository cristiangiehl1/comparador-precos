import type { Click } from '../domain/click.ts'
import type { ClickRepository, KnownOffer, OfferDirectory } from '../domain/ports.ts'

export class InMemoryOfferDirectory implements OfferDirectory {
  private readonly byId = new Map<string, KnownOffer>()
  add(publicId: string, offer: KnownOffer): void {
    this.byId.set(publicId, offer)
  }
  async findByPublicId(publicId: string): Promise<KnownOffer | null> {
    return this.byId.get(publicId) ?? null
  }
}

export class InMemoryClickRepository implements ClickRepository {
  readonly clicks: Click[] = []
  async record(click: Click): Promise<void> {
    this.clicks.push(click)
  }
  async summary(since: Date) {
    const rows = this.clicks.filter((c) => c.at >= since)
    const stores = new Map<string, { clicks: number; hashes: Set<string> }>()
    const products = new Map<string, number>()
    for (const c of rows) {
      const s = stores.get(c.storeId) ?? { clicks: 0, hashes: new Set() }
      s.clicks++
      s.hashes.add(c.ipHash)
      stores.set(c.storeId, s)
      if (c.productId) products.set(c.productId, (products.get(c.productId) ?? 0) + 1)
    }
    return {
      byStore: [...stores].map(([storeId, s]) => ({ storeId, clicks: s.clicks, uniques: s.hashes.size })).sort((a, b) => b.clicks - a.clicks || a.storeId.localeCompare(b.storeId)),
      topProducts: [...products].map(([productId, clicks]) => ({ productId, clicks })).sort((a, b) => b.clicks - a.clicks || a.productId.localeCompare(b.productId)).slice(0, 20),
    }
  }
}
