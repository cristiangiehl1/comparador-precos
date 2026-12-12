import type { SqlExecutor } from '@comparador/shared'
import { MIGRATIONS, type Migration } from './migrations.ts'

/** Aplica as migrações pendentes, cada uma em sua transação. Idempotente. Devolve os ids aplicados agora. */
export async function runMigrations(db: SqlExecutor, migrations: Migration[] = MIGRATIONS): Promise<string[]> {
  await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
  const done = new Set((await db.query<{ id: string }>('SELECT id FROM schema_migrations')).rows.map((r) => r.id))
  const applied: string[] = []
  for (const m of migrations) {
    if (done.has(m.id)) continue
    let ran = false
    await db.transaction(async (tx) => {
      // lock global: dois processos subindo juntos não aplicam a mesma migração; relê dentro do lock
      await tx.query('SELECT pg_advisory_xact_lock(7243001)')
      const already = await tx.query('SELECT 1 FROM schema_migrations WHERE id = $1', [m.id])
      if (already.rowCount > 0) return
      ran = true
      for (const statement of splitStatements(m.sql)) await tx.query(statement)
      await tx.query('INSERT INTO schema_migrations (id) VALUES ($1)', [m.id])
    })
    if (ran) applied.push(m.id)
  }
  return applied
}

/** Separa por ';' fora de strings. As migrações aqui não usam funções com corpo ($$), então basta isso. */
function splitStatements(sql: string): string[] {
  return sql.split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean)
}
