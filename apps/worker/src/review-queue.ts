import type { ListingToMatch, MatchResult } from '@comparador/matching'

export interface ReviewItem {
  listing: ListingToMatch
  result: Extract<MatchResult, { kind: 'needs_review' | 'unmatched' }>
}

/** Porta da fila de revisão humana (matching incerto ou sem resultado). */
export interface ReviewQueue {
  enqueue(item: ReviewItem): Promise<void>
}

/** Deduplica por anúncio: a decisão mais recente substitui a anterior. */
export class InMemoryReviewQueue implements ReviewQueue {
  private readonly items = new Map<string, ReviewItem>()
  async enqueue(item: ReviewItem): Promise<void> {
    this.items.set(`${item.listing.storeId} ${item.listing.url}`, item)
  }
  list(): ReviewItem[] {
    return [...this.items.values()]
  }
}
