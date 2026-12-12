import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { createPgExecutor } from './pg-executor.ts'
import { runMigrations } from './migrate.ts'
import type { SqlExecutor } from '@comparador/shared'

/** URL do Postgres de teste. Definida pelo globalSetup (container Docker) ou, para usar um Postgres já rodando, por TEST_DATABASE_URL. */
function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL
  if (!url) throw new Error('TEST_DATABASE_URL ausente: rode via `pnpm test` (o globalSetup sobe o container Postgres) ou aponte para um Postgres de teste.')
  return url
}

/**
 * Banco isolado por chamada: cria um DATABASE novo no Postgres de teste, aplica as migrações e o derruba no `close`.
 * Dá para abrir conexões extras (`connect`) para testar concorrência real entre sessões.
 */
export async function createTestDb(): Promise<{ db: SqlExecutor; close: () => Promise<void>; connect: () => SqlExecutor; url: string }> {
  const admin = new pg.Client({ connectionString: adminUrl() })
  await admin.connect()
  const name = `t_${randomBytes(6).toString('hex')}`
  await admin.query(`CREATE DATABASE ${name}`)
  await admin.end()

  const url = new URL(adminUrl())
  url.pathname = `/${name}`
  const primary = createPgExecutor(url.toString(), { max: 10 })
  const extra: { close(): Promise<void> }[] = []
  await runMigrations(primary)
  return {
    db: primary,
    url: url.toString(),
    connect: () => {
      const e = createPgExecutor(url.toString(), { max: 5 })
      extra.push(e)
      return e
    },
    close: async () => {
      await Promise.all(extra.map((e) => e.close()))
      await primary.close()
      const a = new pg.Client({ connectionString: adminUrl() })
      await a.connect()
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      await a.end()
    },
  }
}
