import type { ListingToMatch, MatchResult } from './ports.ts'

export type ReviewStatus = 'PENDING' | 'APPROVED' | 'REJECTED'

export type ReviewReason = Extract<MatchResult, { kind: 'needs_review' | 'unmatched' }>

/** Entrada da fila: um anúncio que o matching não conseguiu (ou não pôde) vincular sozinho. */
export interface ReviewEnqueue {
  listing: ListingToMatch
  result: ReviewReason
}

export interface ReviewRecord {
  storeId: string
  /** URL canônica. */
  url: string
  title: string
  status: ReviewStatus
  result: ReviewReason
  /** Preenchidos quando há decisão humana. */
  productId: string | null
  decidedBy: string | null
  decidedAt: Date | null
  /** Quando a decisão foi aplicada na oferta (só aprovadas). */
  appliedAt: Date | null
}

export class ReviewNotPendingError extends Error {
  constructor(storeId: string, url: string, status: ReviewStatus | null) {
    super(status ? `revisão de ${storeId} ${url} já foi decidida (${status})` : `revisão de ${storeId} ${url} não existe`)
    this.name = 'ReviewNotPendingError'
  }
}

/**
 * Fila de revisão persistente.
 * - `enqueue` deduplica por anúncio: PENDENTE é atualizada; item já DECIDIDO não é reaberto (reprocessar não cria revisão).
 * - `approve` grava o mapeamento manual e marca APROVADO na MESMA transação.
 */
export interface ReviewRepository {
  enqueue(item: ReviewEnqueue): Promise<void>
  pending(limit: number): Promise<ReviewRecord[]>
  find(storeId: string, url: string): Promise<ReviewRecord | null>
  /** Lança `ReviewNotPendingError` se não houver revisão pendente para o anúncio. */
  approve(storeId: string, url: string, productId: string, decidedBy: string, at: Date): Promise<void>
  reject(storeId: string, url: string, decidedBy: string, at: Date): Promise<void>
  /** Aprovadas cuja decisão ainda não foi aplicada: as NUNCA tentadas ou tentadas há mais tempo primeiro (sem starvation). */
  approvedNotApplied(limit: number): Promise<ReviewRecord[]>
  /** Registra uma tentativa sem sucesso (ex.: oferta ainda inexistente): o item vai para o fim da fila. */
  markAttempt(storeId: string, url: string, at: Date): Promise<void>
  /** Idempotente: marca a decisão como aplicada. */
  markApplied(storeId: string, url: string, at: Date): Promise<void>
}
