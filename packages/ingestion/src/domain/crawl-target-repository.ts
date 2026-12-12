import type { CrawlTarget, CrawlTier } from './crawl-target.ts'

export interface DiscoveredTarget {
  storeId: string
  url: string
  lastModified: Date | null
}

/**
 * Porta de persistência dos alvos de coleta.
 * - `upsertDiscovered`: alvo novo entra como COLD e vence agora; alvo existente com `lastModified` mais novo é antecipado.
 *   NUNCA remove alvos (a loja pode ter truncado o sitemap).
 * - `claimDue`: reserva (lease) alvos vencidos para UM worker; dois workers não recebem o mesmo alvo.
 *   Se o worker morrer, o lease expira e o alvo volta a ser elegível.
 * - `save`: grava o novo agendamento e libera o lease.
 */
export interface CrawlTargetRepository {
  upsertDiscovered(items: DiscoveredTarget[], now: Date): Promise<{ inserted: number; advanced: number }>
  claimDue(limit: number, now: Date, leaseMs: number): Promise<CrawlTarget[]>
  save(target: CrawlTarget): Promise<void>
  setTier(storeId: string, url: string, tier: CrawlTier): Promise<void>
}
