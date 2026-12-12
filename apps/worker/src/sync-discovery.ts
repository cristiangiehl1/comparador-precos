import type { CrawlTargetRepository, ProductUrlDiscoverer } from '@comparador/ingestion'
import type { Clock } from '@comparador/shared'

export interface SyncSummary {
  discovered: number
  inserted: number
  advanced: number
  errors: string[]
  /** true: a lista pode estar incompleta; ausência de um produto NÃO significa que ele sumiu. */
  truncated: boolean
}

/** Descobre URLs de produto e as registra como alvos de coleta. Nunca remove alvos existentes. */
export async function syncDiscovery(discoverer: ProductUrlDiscoverer, targets: CrawlTargetRepository, clock: Clock): Promise<SyncSummary> {
  const result = await discoverer.discoverProductUrls()
  const { inserted, advanced } = await targets.upsertDiscovered(
    result.products.map((p) => ({ storeId: discoverer.storeId, url: p.url, lastModified: p.lastModified })),
    clock.now(),
  )
  return { discovered: result.products.length, inserted, advanced, errors: result.errors, truncated: result.truncated }
}
