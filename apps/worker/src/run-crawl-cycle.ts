import type { Clock } from '@comparador/shared'
import {
  GONE_AFTER_NOT_FOUND, scheduleAfterFailure, scheduleAfterSuccess, StoreFetchError,
  type CrawlTarget, type CrawlTargetRepository, type ObservedOffer, type StoreAdapter,
} from '@comparador/ingestion'
import { type MatchListing } from '@comparador/matching'
import { ProductConflictError, type AssignProductToOffer, type PublishPendingEvents, type RecordFetchFailure, type RecordObservedOffer, type RecordObservedOfferInput } from '@comparador/pricing'
import type { ReviewQueue } from './review-queue.ts'

export interface Logger {
  info(msg: string, meta?: Record<string, unknown>): void
  warn(msg: string, meta?: Record<string, unknown>): void
  error(msg: string, meta?: Record<string, unknown>): void
}
const consoleLogger: Logger = {
  info: (m, meta) => console.info(m, meta ?? ''),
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
  /** Orçamento de tempo do ciclo (precisa ser MENOR que o lease): o que sobrar é devolvido, não processado com lease vencido. */
  maxCycleMs?: number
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
  /** Alvos cujo lease foi perdido (outro worker reclamou): resultado descartado. */
  leaseLost: number
  /** Alvos devolvidos sem processar por estouro do orçamento de tempo. */
  released: number
  /** Alvos marcados GONE (404/410 repetidos). */
  gone: number
}

const LEASE_MS = 10 * 60_000
const DEFAULT_MAX_CYCLE_MS = 8 * 60_000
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

interface StoreStats { total: number; failed: number; deferred: { target: CrawlTarget; kind: 'GONE' | 'OTHER' }[] }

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
    const summary: CycleSummary = { claimed: 0, ok: 0, fetchFailed: 0, internalErrors: 0, matched: 0, needsReview: 0, eventsPublished: 0, circuitOpen: [], publishError: null, leaseLost: 0, released: 0, gone: 0 }
    const claimed = await targets.claimDue(limit, clock.now(), LEASE_MS)
    summary.claimed = claimed.length
    const stats = new Map<string, StoreStats>()

    const deadline = clock.now().getTime() + (this.deps.maxCycleMs ?? DEFAULT_MAX_CYCLE_MS)
    for (const [i, target] of claimed.entries()) {
      if (clock.now().getTime() > deadline) {
        const rest = claimed.slice(i)
        summary.released = rest.length
        await this.safely(summary, 'release', () => targets.release(rest))
        break
      }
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
      if (kind === 'BLOCKED') {
        // bloqueio/limite: nunca degrada a oferta nem conta como 404
        await this.reschedule(target, 'failure', summary, { consecutiveNotFound: 0 })
      } else {
        // 404/410 e demais falhas: a decisão (degradar, GONE ou nada) espera o fim do ciclo, olhando a taxa de falha da loja
        st.deferred.push({ target, kind })
      }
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
      // falha em massa (inclui 404/410: loja que muda o esquema de URL ou bloqueia respondendo 404) não degrada nada
      const open = st.total >= BREAKER_MIN_SAMPLES && st.failed / st.total > BREAKER_MAX_FAILURE_RATE
      if (open) {
        summary.circuitOpen.push(storeId)
        this.log.error('crawl: circuito aberto (falha em massa); ofertas NÃO degradadas e nenhum alvo marcado como GONE', { storeId, failed: st.failed, total: st.total })
      }
      for (const { target, kind } of st.deferred) {
        try {
          await this.settleFailure(target, kind, open, summary)
        } catch (e) {
          summary.internalErrors++
          this.log.error('crawl: erro ao tratar falha do alvo', { storeId, url: target.url, error: String(e) })
        }
      }
    }
  }

  private async settleFailure(target: CrawlTarget, kind: 'GONE' | 'OTHER', open: boolean, summary: CycleSummary): Promise<void> {
    const { clock, fail } = this.deps
    if (open) {
      await this.reschedule(target, 'failure', summary, { consecutiveNotFound: 0 }) // só recua; não conta como 404 confirmado
      return
    }
    if (kind === 'OTHER') {
      await this.safely(summary, 'fail(TRANSIENT)', () => fail.execute({ storeId: target.storeId, url: target.url, at: clock.now(), reason: 'TRANSIENT' }))
      await this.reschedule(target, 'failure', summary, { consecutiveNotFound: 0 })
      return
    }
    await this.safely(summary, 'fail(NOT_FOUND)', () => fail.execute({ storeId: target.storeId, url: target.url, at: clock.now(), reason: 'NOT_FOUND' }))
    const notFound = target.consecutiveNotFound + 1
    if (notFound >= GONE_AFTER_NOT_FOUND) {
      // 404/410 SEGUIDOS: sai da fila (volta se o sitemap indicar mudança). Recusado se perdeu o lease ou o sitemap avançou na coleta.
      const ok = await this.guard(summary, 'markGone', () => this.deps.targets.markGone({ ...target, consecutiveErrors: target.consecutiveErrors + 1, consecutiveNotFound: notFound }))
      if (ok) {
        summary.gone++
        return
      }
    }
    await this.reschedule(target, 'failure', summary, { consecutiveNotFound: notFound })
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

  private async reschedule(target: CrawlTarget, outcome: 'success' | 'failure', summary: CycleSummary, patch: Partial<CrawlTarget> = {}): Promise<void> {
    const random = this.deps.random ?? Math.random
    const now = this.deps.clock.now()
    const next = outcome === 'success' ? scheduleAfterSuccess(target, now, random()) : { ...scheduleAfterFailure(target, now, random()), ...patch }
    const saved = await this.guard(summary, 'save(target)', () => this.deps.targets.save(next))
    if (saved === false) {
      summary.leaseLost++
      this.log.warn('crawl: lease perdido; resultado do alvo descartado', { storeId: target.storeId, url: target.url })
    }
  }

  private async guard<T>(summary: CycleSummary, what: string, op: () => Promise<T>): Promise<T | undefined> {
    try {
      return await op()
    } catch (e) {
      summary.internalErrors++
      this.log.error(`crawl: ${what} falhou`, { error: String(e) })
      return undefined
    }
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
