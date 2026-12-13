import { canonicalListingUrl } from '@comparador/shared'
import type { ManualMappings } from '../domain/ports.ts'
import { ReviewNotPendingError, type ReviewEnqueue, type ReviewRecord, type ReviewRepository } from '../domain/review.ts'

export class InMemoryReviewRepository implements ReviewRepository {
  private readonly items = new Map<string, ReviewRecord>()
  private readonly attempts = new Map<string, number>()
  private readonly mappings: ManualMappings
  constructor(mappings: ManualMappings) {
    this.mappings = mappings
  }

  private key(storeId: string, url: string): [string, string] {
    const u = canonicalListingUrl(url)
    return [`${storeId} ${u}`, u]
  }

  async enqueue(item: ReviewEnqueue): Promise<void> {
    const [k, url] = this.key(item.listing.storeId, item.listing.url)
    const existing = this.items.get(k)
    if (existing && existing.status !== 'PENDING') return // decisão humana não é reaberta
    this.items.set(k, { storeId: item.listing.storeId, url, title: item.listing.title, status: 'PENDING', result: item.result, productId: null, decidedBy: null, decidedAt: null, appliedAt: null })
  }

  async pending(limit: number): Promise<ReviewRecord[]> {
    return [...this.items.values()].filter((r) => r.status === 'PENDING').slice(0, limit)
  }

  async find(storeId: string, url: string): Promise<ReviewRecord | null> {
    return this.items.get(this.key(storeId, url)[0]) ?? null
  }

  async approve(storeId: string, url: string, productId: string, decidedBy: string, at: Date): Promise<void> {
    const [k, u] = this.key(storeId, url)
    const r = this.items.get(k)
    if (!r || r.status !== 'PENDING') throw new ReviewNotPendingError(storeId, u, r?.status ?? null)
    await this.mappings.set(storeId, u, productId)
    this.items.set(k, { ...r, status: 'APPROVED', productId, decidedBy, decidedAt: at })
  }

  async approvedNotApplied(limit: number): Promise<ReviewRecord[]> {
    return [...this.items.values()].filter((r) => r.status === 'APPROVED' && r.appliedAt === null).sort((a, b) => (this.attempts.get(this.key(a.storeId, a.url)[0]) ?? -Infinity) - (this.attempts.get(this.key(b.storeId, b.url)[0]) ?? -Infinity) || a.decidedAt!.getTime() - b.decidedAt!.getTime()).slice(0, limit)
  }

  async markAttempt(storeId: string, url: string, at: Date): Promise<void> {
    this.attempts.set(this.key(storeId, url)[0], at.getTime())
  }

  async markApplied(storeId: string, url: string, at: Date): Promise<void> {
    const [k] = this.key(storeId, url)
    const r = this.items.get(k)
    if (r && r.status === 'APPROVED' && r.appliedAt === null) this.items.set(k, { ...r, appliedAt: at })
  }

  async reject(storeId: string, url: string, decidedBy: string, at: Date): Promise<void> {
    const [k, u] = this.key(storeId, url)
    const r = this.items.get(k)
    if (!r || r.status !== 'PENDING') throw new ReviewNotPendingError(storeId, u, r?.status ?? null)
    this.items.set(k, { ...r, status: 'REJECTED', decidedBy, decidedAt: at })
  }
}
