import type { Clock } from '@comparador/shared'
import {
  scheduleAfterFailure, scheduleAfterSuccess, StoreFetchError,
  type CrawlTarget, type CrawlTargetRepository, type ObservedOffer, type StoreAdapter,
} from '@comparador/ingestion'
import { type MatchListing } from '@comparador/matching'
import { ProductConflictError, type AssignProductToOffer, type PublishPendingEvents, type RecordFetchFailure, type RecordObservedOffer, type RecordObservedOfferInput } from '@comparador/pricing'
import type { ReviewQueue } from './review-queue.ts'

export interface Logger {
  warn(msg: string, meta?: Record<string, unknown>): void
  error(msg: string, meta?: Record<string, unknown>): void
}
const consoleLogger: Logger = {
  warn: (m, meta) => console.warn(m, meta ?? ''),
  error: (m, meta) => console.error(m, meta ?? ''),
}

export interface CrawlCycleDeps {
  targets: CrawlTargetRepository
  adapters: ReadonlyMap<string, StoreAdapter>
  record: RecordObservedOffer
  fail: RecordFetchFailure
  assign: AssignProductToOffer
  match: MatchListing
  review: ReviewQueue
  publish: PublishPendingEvents
  clock: Clock
  /** [0,1): injetado para tornar o jitter determinístico em teste. */
  random?: () => number
  logger?: Logger
}

export interface CycleSummary {
  claimed: number
  ok: number
  /** Falhas ao buscar/ler a loja. */
  fetchFailed: number
  /** Erros internos (pricing/matching/persistência): não marcam a oferta como indisponível. */
  internalErrors: number
  matched: number
  needsReview: number
  eventsPublished: number
  /** Lojas cujo circuito abriu neste ciclo (falha em massa = provável bloqueio): nenhuma oferta foi degradada. */
  circuitOpen: string[]
  publishError: string | null
}

const LEASE_MS = 10 * 60_000
const MAX_PUBLISH_ROUNDS = 100
/** Falha em massa: com ao menos MIN_SAMPLES alvos da loja no ciclo e mais de MAX_FAILURE_RATE falhando, não degrada ofertas. */
export const BREAKER_MIN_SAMPLES = 10
export const BREAKER_MAX_FAILURE_RATE = 0.3

type FailureKind = 'GONE' | 'BLOCKED' | 'OTHER'
/** 404/410 = o produto sumiu. 403/429 = bloqueio/limite (jamais prova que sumiu). Resto: rede/5xx/layout. */
export function classifyFailure(e: unknown): FailureKind {
  if (e instanceof StoreFetchError) {
    if (e.httpStatus === 404 || e.httpStatus === 410) return 'GONE'
    if (e.httpStatus === 401 || e.httpStatus === 403 || e.httpStatus === 429) return 'BLOCKED'
  }
  return 'OTHER'
}

/** ACL ingestion -> pricing: o domínio de preços recebe só primitivos (centavos), nunca ObservedOffer. */
export function toRecordInput(o: ObservedOffer): RecordObservedOfferInput {
  return {
    storeId: o.storeId,
    url: o.sourceUrl,
    priceFromCents: o.priceFrom.cents,
    priceToCents: o.priceTo.cents,
    pixPriceCents: o.pixPrice?.cents ?? null,
    available: o.available,
    observedAt: o.observedAt,
  }
}

interface StoreStats { total: number; failed: number; deferred: { target: CrawlTarget }[] }

/**
 * Um ciclo de coleta: reserva alvos vencidos (HOT antes de COLD), busca na loja, registra preço, tenta vincular o jogo,
 * reagenda e publica o outbox. Cada alvo é isolado: nenhum erro (nem de persistência) derruba os demais.
 * Falhas que não são 404/410 só degradam a oferta ao fim do ciclo e se a loja NÃO estiver falhando em massa.
 */
export class RunCrawlCycle {
  private readonly log: Logger
    private readonly deps: CrawlCycleDeps
  constructor(deps: CrawlCycleDeps) {
    this.deps = deps
    this.log = deps.logger ?? consoleLogger
  }

  async execute(limit = 50): Promise<CycleSummary> {
    const { targets, clock } = this.deps
    const summary: CycleSummary = { claimed: 0, ok: 0, fetchFailed: 0, internalErrors: 0, matched: 0, needsReview: 0, eventsPublished: 0, circuitOpen: [], publishError: null }
    const claimed = await targets.claimDue(limit, clock.now(), LEASE_MS)
    summary.claimed = claimed.length
    const stats = new Map<string, StoreStats>()

    for (const target of claimed) {
      try {
        await this.crawlOne(target, summary, stats)
      } catch (e) {
        summary.internalErrors++
        this.log.error('crawl: erro inesperado no alvo', { storeId: target.storeId, url: target.url, error: String(e) })
      }
    }
    await this.applyDeferredFailures(stats, summary)

    try {
      for (let round = 0; round < MAX_PUBLISH_ROUNDS; round++) {
        const n = await this.deps.publish.execute()
        if (n === 0) break
        summary.eventsPublished += n
      }
    } catch (e) {
      summary.publishError = String(e) // o outbox continua pendente; o próximo ciclo tenta de novo
      this.log.error('crawl: falha ao publicar eventos', { error: String(e) })
    }
    return summary
  }

  private async crawlOne(target: CrawlTarget, summary: CycleSummary, stats: Map<string, StoreStats>): Promise<void> {
    const { clock } = this.deps
    const st = stats.get(target.storeId) ?? { total: 0, failed: 0, deferred: [] }
    stats.set(target.storeId, st)
    st.total++

    let offers: ObservedOffer[]
    try {
      const adapter = this.deps.adapters.get(target.storeId)
      if (!adapter) {
        // loja sem adapter: configuração, não evidência sobre o produto. Só reagenda.
        summary.fetchFailed++
        this.log.warn('crawl: loja sem adapter', { storeId: target.storeId })
        await this.reschedule(target, 'failure', summary)
        return
      }
      offers = await adapter.fetchOffers({ url: target.url })
    } catch (e) {
      summary.fetchFailed++
      st.failed++
      const kind = classifyFailure(e)
      this.log.warn('crawl: falha ao coletar', { storeId: target.storeId, url: target.url, kind, error: String(e) })
      if (kind === 'GONE') {
        await this.safely(summary, 'fail(NOT_FOUND)', () => this.deps.fail.execute({ storeId: target.storeId, url: target.url, at: clock.now(), reason: 'NOT_FOUND' }))
      } else if (kind === 'OTHER') {
        st.deferred.push({ target }) // decide no fim do ciclo, olhando a taxa de falha da loja
      } // BLOCKED: nunca degrada a oferta
      await this.reschedule(target, 'failure', summary)
      return
    }

    // preço gravado: erros daqui em diante NÃO são falha de coleta
    try {
      for (const offer of offers) await this.deps.record.execute(toRecordInput(offer))
    } catch (e) {
      summary.internalErrors++
      this.log.error('crawl: falha ao registrar preço', { storeId: target.storeId, url: target.url, error: String(e) })
      await this.reschedule(target, 'failure', summary)
      return
    }
    for (const offer of offers) {
      try {
        await this.link(offer, summary)
      } catch (e) {
        summary.internalErrors++ // matching/vínculo falhou, mas o preço está salvo: reagenda como sucesso
        this.log.error('crawl: falha no matching', { storeId: target.storeId, url: offer.sourceUrl, error: String(e) })
      }
    }
    summary.ok++
    await this.reschedule(target, 'success', summary)
  }

  private async applyDeferredFailures(stats: Map<string, StoreStats>, summary: CycleSummary): Promise<void> {
    for (const [storeId, st] of stats) {
      if (st.deferred.length === 0) continue
      if (st.total >= BREAKER_MIN_SAMPLES && st.failed / st.total > BREAKER_MAX_FAILURE_RATE) {
        summary.circuitOpen.push(storeId)
        this.log.error('crawl: circuito aberto (falha em massa); ofertas NÃO degradadas', { storeId, failed: st.failed, total: st.total })
        continue
      }
      for (const { target } of st.deferred) {
        await this.safely(summary, 'fail(TRANSIENT)', () =>
          this.deps.fail.execute({ storeId, url: target.url, at: this.deps.clock.now(), reason: 'TRANSIENT' }),
        )
      }
    }
  }

  private async link(offer: ObservedOffer, summary: CycleSummary): Promise<void> {
    const listing = { storeId: offer.storeId, url: offer.sourceUrl, title: offer.title, gtin: offer.gtin }
    const result = await this.deps.match.execute(listing)
    if (result.kind === 'matched') {
      try {
        await this.deps.assign.execute({ storeId: offer.storeId, url: offer.sourceUrl, productId: result.productId, at: this.deps.clock.now() })
        summary.matched++
      } catch (e) {
        if (!(e instanceof ProductConflictError)) throw e
        // o match automático discorda do vínculo atual: não sobrescreve, manda para revisão humana
        await this.deps.review.enqueue({ listing, result: { kind: 'needs_review', reason: 'GTIN_TITLE_CONFLICT', candidates: [{ productId: result.productId, score: null }], truncated: false } })
        summary.needsReview++
      }
    } else {
      await this.deps.review.enqueue({ listing, result })
      summary.needsReview++
    }
  }

  private async reschedule(target: CrawlTarget, outcome: 'success' | 'failure', summary: CycleSummary): Promise<void> {
    const random = this.deps.random ?? Math.random
    const now = this.deps.clock.now()
    const next = outcome === 'success' ? scheduleAfterSuccess(target, now, random()) : scheduleAfterFailure(target, now, random())
    await this.safely(summary, 'save(target)', () => this.deps.targets.save(next))
  }

  private async safely(summary: CycleSummary, what: string, op: () => Promise<void>): Promise<void> {
    try {
      await op()
    } catch (e) {
      summary.internalErrors++
      this.log.error(`crawl: ${what} falhou`, { error: String(e) })
    }
  }
}
