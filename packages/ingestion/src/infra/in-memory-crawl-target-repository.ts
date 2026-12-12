import type { CrawlTarget, CrawlTier } from '../domain/crawl-target.ts'
import type { CrawlTargetRepository, DiscoveredTarget } from '../domain/crawl-target-repository.ts'

const keyOf = (storeId: string, url: string): string => `${storeId} ${url}`

const RANK = { HOT: 0, WARM: 1, COLD: 2 } as const

export class InMemoryCrawlTargetRepository implements CrawlTargetRepository {
  private readonly targets = new Map<string, { target: CrawlTarget; claimedUntil: Date | null }>()

  async upsertDiscovered(items: DiscoveredTarget[], now: Date): Promise<{ inserted: number; advanced: number }> {
    let inserted = 0
    let advanced = 0
    for (const item of items) {
      const k = keyOf(item.storeId, item.url)
      const existing = this.targets.get(k)
      if (!existing) {
        this.targets.set(k, { target: { storeId: item.storeId, url: item.url, tier: 'COLD', nextRunAt: now, lastModified: item.lastModified, consecutiveErrors: 0 }, claimedUntil: null })
        inserted++
        continue
      }
      const newer = item.lastModified !== null && (existing.target.lastModified === null || item.lastModified > existing.target.lastModified)
      if (newer) {
        existing.target = { ...existing.target, lastModified: item.lastModified, nextRunAt: existing.target.nextRunAt < now ? existing.target.nextRunAt : now }
        advanced++
      }
    }
    return { inserted, advanced }
  }

  async claimDue(limit: number, now: Date, leaseMs: number): Promise<CrawlTarget[]> {
    const due = [...this.targets.values()]
      .filter((e) => e.target.nextRunAt <= now && (e.claimedUntil === null || e.claimedUntil <= now))
      .sort((a, b) => RANK[a.target.tier] - RANK[b.target.tier] || a.target.nextRunAt.getTime() - b.target.nextRunAt.getTime() || keyOf(a.target.storeId, a.target.url).localeCompare(keyOf(b.target.storeId, b.target.url)))
      .slice(0, limit)
    for (const e of due) e.claimedUntil = new Date(now.getTime() + leaseMs)
    return due.map((e) => e.target)
  }

  async save(target: CrawlTarget): Promise<void> {
    const e = this.targets.get(keyOf(target.storeId, target.url))
    if (e) this.targets.set(keyOf(target.storeId, target.url), { target, claimedUntil: null })
  }

  async setTier(storeId: string, url: string, tier: CrawlTier): Promise<void> {
    const e = this.targets.get(keyOf(storeId, url))
    if (e) e.target = { ...e.target, tier }
  }

  all(): CrawlTarget[] {
    return [...this.targets.values()].map((e) => e.target)
  }
}
