/**
 * Seed do catálogo a partir da Meca dos Jogos (loja listada no comparajogos.com.br).
 *
 *   DATABASE_URL=postgres://comparador:comparador@127.0.0.1:5433/comparador node scripts/seed-catalog.ts [--limit N]
 *
 * Descobre as URLs de produto pelo sitemap, busca cada página (1 requisição/s, User-Agent identificado, robots.txt
 * respeitado) e cria no catálogo os jogos com GTIN válido. Idempotente. Sem --limit, processa todas as URLs.
 */
import { PostgresProductRepository } from '../packages/catalog/src/index.ts'
import { createPgExecutor, runMigrations } from '../packages/db/src/index.ts'
import { MecaDosJogosAdapter, MecaDosJogosDiscoverer, nodeFetcher, withThrottle } from '../packages/ingestion/src/index.ts'
import { seedCatalogFromOffers, type SeedSummary } from '../apps/worker/src/seed-catalog.ts'

const url = process.env.DATABASE_URL
if (!url) { console.error('Defina DATABASE_URL (ex.: o Postgres do docker-compose, porta 5433).'); process.exit(1) }
const li = process.argv.indexOf('--limit')
const limit = li >= 0 ? Number(process.argv[li + 1]) : Infinity
if (!(limit > 0)) { console.error('--limit deve ser um número positivo'); process.exit(1) }

const db = createPgExecutor(url)
try {
  await runMigrations(db)
  const products = new PostgresProductRepository(db)
  const fetcher = withThrottle(nodeFetcher, 1000)
  const discovery = await new MecaDosJogosDiscoverer({ fetcher }).discoverProductUrls()
  const targets = discovery.products.slice(0, limit)
  console.log(`URLs descobertas: ${discovery.products.length} (processando ${targets.length}); erros de descoberta: ${discovery.errors.length}`)

  const adapter = new MecaDosJogosAdapter({ fetcher, clock: { now: () => new Date() } })
  const total: SeedSummary = { created: 0, skippedNoGtin: 0, skippedExisting: 0, skippedNotAGame: 0, skippedInvalid: 0 }
  let fetchErrors = 0
  for (const [i, t] of targets.entries()) {
    try {
      const s = await seedCatalogFromOffers(products, await adapter.fetchOffers({ url: t.url }), (title, reason) => console.warn(`ignorado "${title}": ${reason}`))
      for (const k of Object.keys(total) as (keyof SeedSummary)[]) total[k] += s[k]
    } catch (e) {
      fetchErrors++
      console.warn(`falha em ${t.url}: ${e instanceof Error ? e.message : String(e)}`)
    }
    if ((i + 1) % 25 === 0) console.log(`${i + 1}/${targets.length}`, total)
  }
  console.log('concluído', { ...total, fetchErrors })
} finally {
  await db.close()
}
