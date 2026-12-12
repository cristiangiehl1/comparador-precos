import { PostgresClickRepository, PostgresOfferDirectory, ResolveOfferRedirect } from '@comparador/affiliate'
import { PostgresProductRepository } from '@comparador/catalog'
import { createPgExecutor } from '@comparador/db'
import { PostgresReviewRepository } from '@comparador/matching'
import { systemClock } from '@comparador/shared'
import { randomBytes } from 'node:crypto'
import { buildPolicies } from './affiliate-config.ts'
import { buildApp } from './app.ts'
import { loadConfig } from './config.ts'

async function main(): Promise<void> {
  const config = loadConfig(process.env)
  const db = createPgExecutor(config.DATABASE_URL, { max: 10 })
  const clicks = new PostgresClickRepository(db)
  const policies = buildPolicies(config.AFFILIATE_PARAMS) // valida antes de subir
  const hashSecret = config.CLICK_HASH_SECRET ?? randomBytes(32).toString('hex')
  const app = await buildApp({
    db, products: new PostgresProductRepository(db), reviews: new PostgresReviewRepository(db), clock: systemClock, clicks,
    redirect: new ResolveOfferRedirect({ offers: new PostgresOfferDirectory(db), clicks, policies, clock: systemClock, hashSecret, onClickError: (e) => app.log.error({ err: e }, 'falha ao registrar clique') }),
    trustProxy: config.TRUST_PROXY,
    adminApiKey: config.ADMIN_API_KEY, rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
    logger: { level: config.LOG_LEVEL },
  })
  if (!config.CLICK_HASH_SECRET) app.log.warn('CLICK_HASH_SECRET não definida: usando segredo aleatório por processo')
  if (!config.ADMIN_API_KEY) app.log.warn('ADMIN_API_KEY não definida: rotas administrativas desativadas')
  // o esquema é migrado pelo worker; a API só lê/escreve nas tabelas existentes
  const stop = async (): Promise<void> => {
    await app.close()
    await db.close()
  }
  process.once('SIGINT', () => void stop())
  process.once('SIGTERM', () => void stop())
  await app.listen({ port: config.PORT, host: config.HOST })
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
