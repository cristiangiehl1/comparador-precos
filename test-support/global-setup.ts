import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql'

let container: StartedPostgreSqlContainer | undefined

/**
 * Sobe UM Postgres em container Docker para toda a suíte (porta aleatória: não conflita com outros Postgres da máquina).
 * Cada teste cria o próprio DATABASE dentro dele (ver packages/db/src/testing.ts).
 * Para usar um Postgres já rodando: defina TEST_DATABASE_URL e o container não é criado.
 */
export async function globalSetup(): Promise<void> {
  if (process.env.TEST_DATABASE_URL) return
  container = await new PostgreSqlContainer('postgres:17-alpine').start()
  // No Windows 'localhost' pode resolver para ::1 enquanto o Docker publica só em IPv4: usa o IP explícito
  const url = new URL(container.getConnectionUri())
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1'
  process.env.TEST_DATABASE_URL = url.toString()
}

export async function globalTeardown(): Promise<void> {
  await container?.stop()
}
