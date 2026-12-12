import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { createTestDb, runMigrations } from '../src/index.ts'

describe('migrações', () => {
  it('criam as tabelas e são idempotentes', async () => {
    const { db, close } = await createTestDb()
    expect(await runMigrations(db)).toEqual([]) // já aplicadas
    const tables = (await db.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")).rows.map((r) => r.table_name)
    for (const t of ['offers', 'price_points', 'outbox', 'crawl_targets', 'schema_migrations']) expect(tables).toContain(t)
    await close()
  })

  it('constraints protegem invariantes (preço "por" > "de", versão 0)', async () => {
    const { db, close } = await createTestDb()
    const insert = (version: number, from: number, to: number) =>
      db.query(
        `INSERT INTO offers (listing_key, store_id, url, version, price_from_cents, price_to_cents, available, observed_at, last_event_at, consecutive_failures, incarnation)
         VALUES ($4, 's', 'https://a.com/x', $1, $2, $3, true, now(), now(), 0, 0)`,
        [version, from, to, `k${version}-${from}-${to}`],
      )
    await expect(insert(1, 100, 200)).rejects.toThrow()
    await expect(insert(0, 200, 100)).rejects.toThrow()
    await insert(1, 200, 100)
    await close()
  })

  it('transação faz rollback quando a função lança', async () => {
    const { db, close } = await createTestDb()
    await expect(db.transaction(async (tx) => {
      await tx.query("INSERT INTO schema_migrations (id) VALUES ('x')")
      throw new Error('falhou')
    })).rejects.toThrow('falhou')
    expect((await db.query('SELECT 1 FROM schema_migrations WHERE id = $1', ['x'])).rowCount).toBe(0)
    await close()
  })
})
