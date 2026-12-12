export type { ObservedOffer } from './domain/observed-offer.ts'
export {
  StoreFetchError,
  OfferParseError,
  type StoreAdapter,
  type ProductRef,
  type HttpFetcher,
  type HttpResponse,
  type HttpRequestInit,
} from './domain/store-adapter.ts'
export type { DiscoveredProduct, DiscoveryResult, ProductUrlDiscoverer } from './domain/product-discoverer.ts'
export { MecaDosJogosAdapter } from './infra/mecadosjogos/mecadosjogos-adapter.ts'
export { MecaDosJogosDiscoverer } from './infra/mecadosjogos/mecadosjogos-discoverer.ts'
export { USER_AGENT } from './infra/mecadosjogos/constants.ts'
export { nodeFetcher } from './infra/node-fetcher.ts'
export { withThrottle } from './infra/throttled-fetcher.ts'
export {
  scheduleAfterSuccess, scheduleAfterFailure, TIER_INTERVAL_MS, FAILURE_BASE_BACKOFF_MS, MAX_BACKOFF_MS,
  GONE_AFTER_NOT_FOUND, type CrawlStatus, type CrawlTarget, type CrawlTier,
} from './domain/crawl-target.ts'
export type { CrawlTargetRepository, DiscoveredTarget } from './domain/crawl-target-repository.ts'
export { InMemoryCrawlTargetRepository } from './infra/in-memory-crawl-target-repository.ts'
export { PostgresCrawlTargetRepository } from './infra/postgres-crawl-target-repository.ts'
