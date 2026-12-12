export interface SqlResult<T> {
  rows: T[]
  /** Linhas afetadas por INSERT/UPDATE/DELETE; para SELECT, o número de linhas devolvidas. */
  rowCount: number
}

/** Porta de acesso a SQL (Postgres). Implementações: PGlite (testes) e `pg` (produção, ainda não escrita). */
export interface SqlExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<SqlResult<T>>
  /** Executa `fn` numa transação: COMMIT se resolver, ROLLBACK se lançar. */
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>
}
