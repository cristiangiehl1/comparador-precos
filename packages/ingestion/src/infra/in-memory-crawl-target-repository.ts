import { randomUUID } from 'node:crypto'
import type { CrawlTarget, CrawlTier } from '../domain/crawl-target.ts'
import type { CrawlTargetRepository, DiscoveredTarget } from '../domain/crawl-target-repository.ts'

const keyOf = (storeId: string, url: string): string => `${storeId} ${url}`
const RANK = { HOT: 0, WARM: 1, COLD: 2 } as const

interface Entry { target: CrawlTarget; claimedUntil: Date | null }

export class InMemoryCrawlTargetRepository implements CrawlTargetRepository {
  private readonly targets = new Map<string, Entry>()

  async upsertDiscovered(items: DiscoveredTarget[], now: Date): Promise<{ inserted: number; advanced: number }> {
    let inserted = 0
    let advanced = 0
    // mesma regra do Postgres: URL repetida no lote vale pelo lastModified mais novo
    const unique = new Map<string, DiscoveredTarget>()
    for (const item of items) {
      const k = keyOf(item.storeId, item.url)
      const prev = unique.get(k)
      if (!prev || (item.lastModified && (!prev.lastModified || item.lastModified > prev.lastModified))) unique.set(k, item)
    }
    for (const [k, item] of unique) {
      const existing = this.targets.get(k)
      if (!existing) {
        this.targets.set(k, { target: { storeId: item.storeId, url: item.url, tier: 'COLD', nextRunAt: now, lastModified: item.lastModified, consecutiveErrors: 0, consecutiveNotFound: 0, status: 'ACTIVE', claimToken: null }, claimedUntil: null })
        inserted++
        continue
      }
      const newer = item.lastModified !== null && (existing.target.lastModified === null || item.lastModified > existing.target.lastModified)
      if (newer) {
        existing.target = {
          ...existing.target,
          lastModified: item.lastModified,
          nextRunAt: existing.target.nextRunAt < now ? existing.target.nextRunAt : now,
          status: existing.target.status === 'GONE' ? 'ACTIVE' : existing.target.status,
          consecutiveErrors: existing.target.status === 'GONE' ? 0 : existing.target.consecutiveErrors,
          consecutiveNotFound: existing.target.status === 'GONE' ? 0 : existing.target.consecutiveNotFound,
        }
        advanced++
      }
    }
    return { inserted, advanced }
  }

  async claimDue(limit: number, now: Date, leaseMs: number): Promise<CrawlTarget[]> {
    const due = [...this.targets.values()]
      .filter((e) => e.target.status === 'ACTIVE' && e.target.nextRunAt <= now && (e.claimedUntil === null || e.claimedUntil <= now))
      .sort((a, b) => RANK[a.target.tier] - RANK[b.target.tier] || a.target.nextRunAt.getTime() - b.target.nextRunAt.getTime() || keyOf(a.target.storeId, a.target.url).localeCompare(keyOf(b.target.storeId, b.target.url)))
      .slice(0, limit)
    const token = randomUUID()
    for (const e of due) {
      e.claimedUntil = new Date(now.getTime() + leaseMs)
      e.target = { ...e.target, claimToken: token }
    }
    return due.map((e) => e.target)
  }

  private owned(t: CrawlTarget): Entry | undefined {
    const e = this.targets.get(keyOf(t.storeId, t.url))
    return e && t.claimToken !== null && e.target.claimToken === t.claimToken ? e : undefined
  }

  async save(target: CrawlTarget): Promise<boolean> {
    const e = this.owned(target)
    if (!e) return false
    // se o sitemap avançou o lastModified durante a coleta, não empurra o próximo agendamento para depois dele
    const advancedMeanwhile = (e.target.lastModified?.getTime() ?? null) !== (target.lastModified?.getTime() ?? null)
    const nextRunAt = advancedMeanwhile && e.target.nextRunAt < target.nextRunAt ? e.target.nextRunAt : target.nextRunAt
    this.targets.set(keyOf(target.storeId, target.url), {
      target: { ...e.target, nextRunAt, consecutiveErrors: target.consecutiveErrors, consecutiveNotFound: target.consecutiveNotFound, claimToken: null },
      claimedUntil: null,
    })
    return true
  }

  async markGone(target: CrawlTarget): Promise<boolean> {
    const e = this.owned(target)
    if (!e) return false
    // o sitemap avançou durante a coleta: o GONE seria obsoleto; recusa (o chamador só reagenda)
    if ((e.target.lastModified?.getTime() ?? null) !== (target.lastModified?.getTime() ?? null)) return false
    this.targets.set(keyOf(target.storeId, target.url), { target: { ...e.target, status: 'GONE', consecutiveErrors: target.consecutiveErrors, consecutiveNotFound: target.consecutiveNotFound, claimToken: null }, claimedUntil: null })
    return true
  }

  async release(targets: readonly CrawlTarget[]): Promise<void> {
    for (const t of targets) {
      const e = this.owned(t)
      if (e) this.targets.set(keyOf(t.storeId, t.url), { target: { ...e.target, claimToken: null }, claimedUntil: null })
    }
  }

  async setTier(storeId: string, url: string, tier: CrawlTier): Promise<void> {
    if (!(['HOT', 'WARM', 'COLD'] as string[]).includes(tier)) throw new RangeError(`Tier inválido: ${tier}`)
    const e = this.targets.get(keyOf(storeId, url))
    if (e) e.target = { ...e.target, tier }
  }

  all(): CrawlTarget[] {
    return [...this.targets.values()].map((e) => e.target)
  }
}
