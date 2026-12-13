import { createPgExecutor, runMigrations } from '@comparador/db'
import { MecaDosJogosAdapter, MecaDosJogosDiscoverer, PostgresCrawlTargetRepository, nodeFetcher, withThrottle, type StoreAdapter } from '@comparador/ingestion'
import { CatalogProductIndex, PostgresProductRepository } from '@comparador/catalog'
import { MatchListing, PostgresManualMappings, PostgresReviewRepository } from '@comparador/matching'
import { AssignProductToOffer, PostgresOfferRepository, PublishPendingEvents, RecordFetchFailure, RecordObservedOffer } from '@comparador/pricing'
import { systemClock } from '@comparador/shared'
import { applyReviewDecisions } from './apply-review-decisions.ts'
import { loadConfig } from './config.ts'
import { runRetention } from './retention.ts'
import { createLogger } from './logger.ts'
import { RunCrawlCycle } from './run-crawl-cycle.ts'
import { Scheduler } from './scheduler.ts'
import { syncDiscovery } from './sync-discovery.ts'

/** Composition root: monta as dependências reais e mantém o worker rodando até SIGINT/SIGTERM. */
async function main(): Promise<void> {
  const config = loadConfig(process.env)
  const log = createLogger(config.LOG_LEVEL)

  const db = createPgExecutor(config.DATABASE_URL, { onPoolError: (e) => log.warn('pg: erro em conexão ociosa', { error: e.message }) })
  await runMigrations(db)

  // um único fetcher com limite de taxa por site, compartilhado pela descoberta e pelas coletas
  const fetcher = withThrottle(nodeFetcher, config.STORE_MIN_INTERVAL_MS)
  const offers = new PostgresOfferRepository(db)
  const targets = new PostgresCrawlTargetRepository(db)
  const discoverer = new MecaDosJogosDiscoverer({ fetcher })
  const adapters = new Map<string, StoreAdapter>([[discoverer.storeId, new MecaDosJogosAdapter({ fetcher, clock: systemClock })]])

  const reviews = new PostgresReviewRepository(db)
  const assign = new AssignProductToOffer(offers, systemClock)
  const cycle = new RunCrawlCycle({
    targets, adapters, clock: systemClock, logger: log, review: reviews,
    record: new RecordObservedOffer(offers, systemClock),
    fail: new RecordFetchFailure(offers, systemClock),
    assign,
    match: new MatchListing(new PostgresManualMappings(db), new CatalogProductIndex(new PostgresProductRepository(db))),
    // sem broker ainda: o relay MARCA os eventos como publicados, então o payload inteiro vai para o log (única cópia). Troque por um publisher real antes de depender dos eventos.
    publish: new PublishPendingEvents(offers, { publish: async (batch) => batch.forEach((e) => log.info('evento', { type: e.type, eventId: e.eventId, event: e })) }, { clock: systemClock }),
    maxCycleMs: config.CRAWL_MAX_CYCLE_SECONDS * 1000,
  })

  const scheduler = new Scheduler(log)
  scheduler.every(
    { name: 'discovery', intervalMs: config.DISCOVERY_INTERVAL_MINUTES * 60_000, task: async () => log.info('descoberta concluída', { ...(await syncDiscovery(discoverer, targets, systemClock)) }) },
    { immediately: true },
  )
  scheduler.every(
    { name: 'crawl', intervalMs: config.CRAWL_INTERVAL_SECONDS * 1000, task: async () => {
        const decisions = await applyReviewDecisions({ reviews, assign, clock: systemClock, logger: log })
        if (decisions.applied + decisions.failed + decisions.offerMissing > 0) log.info('decisões de revisão aplicadas', { ...decisions })
        log.info('ciclo concluído', { ...(await cycle.execute(config.CRAWL_BATCH_SIZE)) })
      } },
    { immediately: true },
  )
  scheduler.every(
    { name: 'retention', intervalMs: 24 * 3_600_000, task: async () => void (await runRetention(db, new Date(), { outboxPublishedDays: config.RETENTION_OUTBOX_DAYS, clicksDays: config.RETENTION_CLICKS_DAYS }, log)) },
    { immediately: false },
  )
  log.info('worker iniciado')

  let stopping = false
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return
    stopping = true
    log.info('worker: encerrando', { signal })
    await scheduler.stop() // espera o ciclo em andamento terminar
    await db.close()
    log.flush()
  }
  process.once('SIGINT', () => void shutdown('SIGINT'))
  process.once('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((e: unknown) => {
  // falha de configuração/boot: mensagem legível e saída com erro (não imprime a DATABASE_URL)
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
