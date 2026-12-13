import type { ReviewRepository } from '@comparador/matching'
import { OfferNotFoundError } from '@comparador/pricing'
import type { Clock } from '@comparador/shared'
import type { Logger } from './run-crawl-cycle.ts'

export interface ApplyReviewDeps {
  reviews: Pick<ReviewRepository, 'approvedNotApplied' | 'markApplied' | 'markAttempt'>
  /** Vincula o jogo à oferta (decisão humana: `override`). */
  assign: { execute(input: { storeId: string; url: string; productId: string; at: Date; override?: boolean }): Promise<void> }
  clock: Clock
  logger: Logger
}

export interface ApplyReviewSummary { applied: number; offerMissing: number; failed: number }

/**
 * Aplica nas ofertas as revisões APROVADAS por humanos (vínculo com `override`) e as marca como aplicadas.
 * - Oferta ainda inexistente: a decisão fica pendente e é tentada no próximo ciclo (o mapeamento manual já vale para coletas futuras).
 * - Erro por item não impede os demais; nada é marcado como aplicado se o vínculo falhou (idempotente: reaplicar é seguro).
 */
export async function applyReviewDecisions(deps: ApplyReviewDeps, limit = 100): Promise<ApplyReviewSummary> {
  const summary: ApplyReviewSummary = { applied: 0, offerMissing: 0, failed: 0 }
  for (const r of await deps.reviews.approvedNotApplied(limit)) {
    if (r.productId === null) continue // não ocorre (aprovada sempre tem jogo), mas não vincula "nada"
    try {
      await deps.assign.execute({ storeId: r.storeId, url: r.url, productId: r.productId, at: deps.clock.now(), override: true })
      await deps.reviews.markApplied(r.storeId, r.url, deps.clock.now())
      summary.applied++
    } catch (e) {
      await deps.reviews.markAttempt(r.storeId, r.url, deps.clock.now()).catch(() => {}) // vai para o fim da fila: não bloqueia as demais
      if (e instanceof OfferNotFoundError) {
        summary.offerMissing++
      } else {
        summary.failed++
        deps.logger.error('revisão: falha ao aplicar decisão', { storeId: r.storeId, url: r.url, error: String(e) })
      }
    }
  }
  return summary
}
