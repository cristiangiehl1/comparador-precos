import pg from 'pg'
import type { SqlExecutor, SqlResult } from '@comparador/shared'

type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>

function wrap(q: Queryable, tx: SqlExecutor['transaction']): SqlExecutor {
  return {
    async query<T>(sql: string, params: readonly unknown[] = []): Promise<SqlResult<T>> {
      const res = await q.query(sql, [...params])
      return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length }
    },
    transaction: tx,
  }
}

export interface PgExecutor extends SqlExecutor {
  /** Fecha o pool (aguarda as conexões em uso). */
  close(): Promise<void>
}

/**
 * Executor sobre um `pg.Pool`. Cada transação usa UMA conexão exclusiva do pool (BEGIN/COMMIT/ROLLBACK
 * na mesma conexão); fora de transação cada `query` pega uma conexão qualquer. Transações aninhadas são
 * recusadas (sem savepoints).
 */
export function pgExecutor(pool: pg.Pool): PgExecutor {
  const root = wrap(pool, async (fn) => {
    const client = await pool.connect()
    let broken: Error | undefined
    try {
      await client.query('BEGIN')
      const inner = wrap(client, async () => {
        throw new Error('Transações aninhadas não são suportadas')
      })
      const result = await fn(inner)
      await client.query('COMMIT')
      return result
    } catch (e) {
      try {
        await client.query('ROLLBACK')
      } catch (rollbackError) {
        broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError))
      }
      throw e
    } finally {
      client.release(broken) // com erro, o pool descarta a conexão em vez de reutilizá-la
    }
  })
  return Object.assign(root, { close: () => pool.end() })
}

/** Cria o pool a partir de uma connection string (ex.: `DATABASE_URL`). */
export function createPgExecutor(connectionString: string, opts: { max?: number; onPoolError?: (e: Error) => void } = {}): PgExecutor {
  // timeouts: um socket pendurado não pode travar o ciclo para sempre (o agendador não sobrepõe execuções)
  const pool = new pg.Pool({
    connectionString,
    max: opts.max ?? 10,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 60_000,
    idle_in_transaction_session_timeout: 120_000,
  })
  // erro em conexão ociosa não pode derrubar o processo; a próxima query reconecta
  pool.on('error', (e) => opts.onPoolError?.(e))
  return pgExecutor(pool)
}
