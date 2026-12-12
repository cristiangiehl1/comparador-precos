import type { CrawlTarget, CrawlTier } from './crawl-target.ts'

export interface DiscoveredTarget {
  storeId: string
  url: string
  lastModified: Date | null
}

/**
 * Porta de persistência dos alvos de coleta.
 * - `upsertDiscovered`: alvo novo entra como COLD e vence agora; alvo existente com `lastModified` mais novo é antecipado
 *   (e um alvo GONE volta a ACTIVE). NUNCA remove alvos (a loja pode ter truncado o sitemap). Idempotente e em lote.
 * - `claimDue`: reserva (lease) alvos ACTIVE vencidos para UM worker, HOT antes de COLD; devolve cada alvo com o
 *   `claimToken` do lease. Se o worker morrer, o lease expira e o alvo volta a ser elegível.
 * - `save`/`markGone`/`release`: só valem para quem ainda tem o lease (`claimToken` igual ao gravado). Devolvem
 *   `false` quando o lease foi perdido (outro worker reclamou): o chamador descarta o resultado.
 */
export interface CrawlTargetRepository {
  upsertDiscovered(items: DiscoveredTarget[], now: Date): Promise<{ inserted: number; advanced: number }>
  claimDue(limit: number, now: Date, leaseMs: number): Promise<CrawlTarget[]>
  /** Grava o novo agendamento e libera o lease. */
  save(target: CrawlTarget): Promise<boolean>
  /** Marca o alvo como GONE e libera o lease. */
  markGone(target: CrawlTarget): Promise<boolean>
  /** Devolve alvos reservados e não processados, sem alterar o agendamento. */
  release(targets: readonly CrawlTarget[]): Promise<void>
  setTier(storeId: string, url: string, tier: CrawlTier): Promise<void>
}
