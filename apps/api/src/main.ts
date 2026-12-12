import { PostgresProductRepository } from '@comparador/catalog'
import { createPgExecutor } from '@comparador/db'
import { PostgresReviewRepository } from '@comparador/matching'
import { systemClock } from '@comparador/shared'
import { buildApp } from './app.ts'
import { loadConfig } from './config.ts'

async function main(): Promise<void> {
  const config = loadConfig(process.env)
  const db = createPgExecutor(config.DATABASE_URL, { max: 10 })
  const app = await buildApp({
    db, products: new PostgresProductRepository(db), reviews: new PostgresReviewRepository(db), clock: systemClock,
    adminApiKey: config.ADMIN_API_KEY, rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
    logger: { level: config.LOG_LEVEL },
  })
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
