import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { createTestDb } from '@comparador/db'
import { MecaDosJogosAdapter, MecaDosJogosDiscoverer, PostgresCrawlTargetRepository, type HttpFetcher, type StoreAdapter } from '@comparador/ingestion'
import { InMemoryManualMappings, InMemoryProductIndex, MatchListing } from '@comparador/matching'
import {
  AssignProductToOffer, ListingKey, PostgresOfferRepository, PublishPendingEvents, RecordFetchFailure, RecordObservedOffer, type OfferEventRecord,
} from '@comparador/pricing'
import { InMemoryReviewQueue, RunCrawlCycle, syncDiscovery } from '../src/index.ts'

const fx = (n: string) => new Uint8Array(readFileSync(join(import.meta.dirname, '../../../packages/ingestion/test/fixtures', n)))
const enc = (s: string) => new TextEncoder().encode(s)
const BASE = 'https://www.mecadosjogos.com.br'
const closers: (() => Promise<void>)[] = []
after(async () => { for (const c of closers) await c() })

async function build() {
  const { db, close } = await createTestDb()
  closers.push(close)
  let now = new Date(Date.UTC(2026, 11, 12, 12, 0))
  const clock = { now: () => now }
  const store = new Map<string, { status: number; body: Uint8Array }>([
    [`${BASE}/sitemap.xml`, { status: 200, body: enc(`<sitemapindex><sitemap><loc>${BASE}/sitemap.products.xml?p=1</loc></sitemap></sitemapindex>`) }],
    [`${BASE}/sitemap.products.xml?p=1`, { status: 200, body: enc(`<urlset>
      <url><loc>${BASE}/cuco-cuco-p918</loc><lastmod>2026-10-04T00:00:00-03:00</lastmod></url>
      <url><loc>${BASE}/frosthaven-p702</loc></url>
      <url><loc>${BASE}/sumiu-p5</loc></url></urlset>`) }],
    [`${BASE}/cuco-cuco-p918`, { status: 200, body: fx('cuco-cuco-p918.html') }],
    [`${BASE}/frosthaven-p702`, { status: 200, body: fx('frosthaven-p702.html') }],
  ])
  const requested: string[] = []
  const fetcher: HttpFetcher = async (url) => { requested.push(url); return store.get(url) ?? { status: 404, body: new Uint8Array() } }

  const offers = new PostgresOfferRepository(db)
  const targets = new PostgresCrawlTargetRepository(db)
  const delivered: OfferEventRecord[] = []
  const review = new InMemoryReviewQueue()
  const adapters = new Map<string, StoreAdapter>([['mecadosjogos', new MecaDosJogosAdapter({ fetcher, clock })]])
  const index = new InMemoryProductIndex([
    { productId: 'p-cuco', name: 'Cuco! Cuco!', gtins: ['7908704602335'] },
    { productId: 'p-frost', name: 'Frosthaven', gtins: ['3558380104711'] },
  ])
  const cycle = new RunCrawlCycle({
    targets, adapters, clock, review, random: () => 0.5,
    record: new RecordObservedOffer(offers, clock), fail: new RecordFetchFailure(offers, clock), assign: new AssignProductToOffer(offers, clock),
    match: new MatchListing(new InMemoryManualMappings(), index),
    publish: new PublishPendingEvents(offers, { publish: async (e) => void delivered.push(...e) }, { clock: { now: () => new Date() } }),
  })
  return { db, offers, targets, cycle, review, delivered, store, requested, clock, setNow: (d: Date) => { now = d }, discoverer: new MecaDosJogosDiscoverer({ fetcher }) }
}
const key = (slug: string) => ListingKey.of('mecadosjogos', `${BASE}/${slug}`)
const hours = (h: number) => new Date(Date.UTC(2026, 11, 12, 12, 0) + h * 3_600_000)

describe('pipeline: descoberta -> coleta -> pricing -> matching -> outbox (Postgres)', () => {
  it('descobre, coleta, vincula por GTIN, publica eventos e reagenda', async () => {
    const t = await build()
    expect(await syncDiscovery(t.discoverer, t.targets, t.clock)).toMatchObject({ discovered: 3, inserted: 3, truncated: false, errors: [] })

    const s = await t.cycle.execute()
    expect(s).toMatchObject({ claimed: 3, ok: 2, fetchFailed: 1, internalErrors: 0, matched: 2, needsReview: 0 })
    expect(s.eventsPublished).toBeGreaterThanOrEqual(4)

    const cuco = (await t.offers.findByKey(key('cuco-cuco-p918')))!
    expect(cuco.productId).toBe('p-cuco')
    expect(cuco.current.priceTo.cents).toBe(2910)
    expect(cuco.effectivePrice.cents).toBe(2619)
    expect((await t.offers.findByKey(key('frosthaven-p702')))!.productId).toBe('p-frost')
    expect(await t.offers.findByKey(key('sumiu-p5'))).toBeNull() // 404 sem oferta prévia: nada a degradar
    expect(t.delivered.map((e) => e.type)).toEqual(expect.arrayContaining(['PriceChanged', 'OfferMatched']))

    // ninguém está vencido logo depois; todos foram reagendados
    expect((await t.cycle.execute()).claimed).toBe(0)
  })

  it('preço cai -> novo menor preço e histórico; 404 depois -> oferta indisponível', async () => {
    const t = await build()
    await syncDiscovery(t.discoverer, t.targets, t.clock)
    await t.cycle.execute()
    t.delivered.length = 0

    const cheaper = new TextDecoder('windows-1252').decode(t.store.get(`${BASE}/cuco-cuco-p918`)!.body).replace(/itemprop="price" content="[^"]*"/g, 'itemprop="price" content="19.90"')
    t.store.set(`${BASE}/cuco-cuco-p918`, { status: 200, body: Uint8Array.from(cheaper, (c) => c.charCodeAt(0) & 0xff) })
    t.setNow(hours(26))
    const s2 = await t.cycle.execute()
    expect(s2.ok).toBeGreaterThanOrEqual(2)
    const cuco = (await t.offers.findByKey(key('cuco-cuco-p918')))!
    expect(cuco.current.priceTo.cents).toBe(1990)
    expect(cuco.lowestEffectivePrice?.cents).toBe(1990)
    expect(t.delivered.map((e) => e.type)).toEqual(expect.arrayContaining(['PriceChanged', 'NewLowestPrice']))
    expect((await t.offers.history(key('cuco-cuco-p918'))).map((p) => p.priceTo.cents)).toEqual([2910, 1990])

    t.store.set(`${BASE}/cuco-cuco-p918`, { status: 404, body: new Uint8Array() })
    t.setNow(hours(60))
    const s3 = await t.cycle.execute()
    expect(s3.fetchFailed).toBeGreaterThanOrEqual(1)
    expect((await t.offers.findByKey(key('cuco-cuco-p918')))!.available).toBe(false)
    expect(t.delivered.some((e) => e.type === 'AvailabilityChanged' && !e.available)).toBe(true)
  })

  it('anúncio sem jogo conhecido vai para a fila de revisão, sem vincular', async () => {
    const t = await build()
    // catálogo vazio de GTIN conhecido: reconstrói o ciclo com outro índice
    const review = new InMemoryReviewQueue()
    const cycle = new RunCrawlCycle({
      ...(t.cycle as unknown as { deps: ConstructorParameters<typeof RunCrawlCycle>[0] }).deps,
      match: new MatchListing(new InMemoryManualMappings(), new InMemoryProductIndex([])), review,
    })
    await syncDiscovery(t.discoverer, t.targets, t.clock)
    const s = await cycle.execute()
    expect(s.matched).toBe(0)
    expect(s.needsReview).toBe(2)
    expect(review.list().map((i) => i.result.kind)).toEqual(['unmatched', 'unmatched'])
    expect((await t.offers.findByKey(key('cuco-cuco-p918')))!.productId).toBeNull()
  })

  it('um alvo que falha não derruba os outros e é reagendado com backoff', async () => {
    const t = await build()
    await syncDiscovery(t.discoverer, t.targets, t.clock)
    const s = await t.cycle.execute()
    expect(s.fetchFailed).toBe(1)
    const rows = await t.db.query<{ url: string; consecutive_errors: number; next_run_at: Date }>('SELECT url, consecutive_errors, next_run_at FROM crawl_targets ORDER BY url')
    const failed = rows.rows.find((r) => r.url.endsWith('sumiu-p5'))!
    expect(failed.consecutive_errors).toBe(1)
    expect(new Date(failed.next_run_at).getTime()).toBeLessThan(hours(1).getTime()) // ~5 min, não 24h
  })
})
