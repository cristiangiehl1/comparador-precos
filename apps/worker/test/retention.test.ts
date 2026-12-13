import { after, describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { createTestDb } from '@comparador/db'
import { runRetention } from '../src/retention.ts'

const closers: (() => Promise<void>)[] = []
after(async () => { for (const c of closers) await c() })
const silent = { info: () => {}, warn: () => {}, error: () => {} }
const NOW = new Date(Date.UTC(2026, 11, 12, 12))
const ago = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString()

describe('retenção', () => {
  it('apaga só o que passou do prazo: publicados antigos e cliques antigos; preserva pendentes e quarentena', async () => {
    const t = await createTestDb()
    closers.push(t.close)
    const ev = (id: string, published: string | null, dead: string | null) =>
      t.db.query("INSERT INTO outbox (event_id, listing_key, type, payload, occurred_at, published_at, dead_at) VALUES ($1, 'k', 'PriceChanged', '{}'::jsonb, $2, $3, $4)", [id, ago(30), published, dead])
    await ev('velho-publicado', ago(20), null)
    await ev('recente-publicado', ago(2), null)
    await ev('pendente-antigo', null, null)
    await ev('quarentena-antiga', null, ago(40))
    const click = (at: string) => t.db.query("INSERT INTO affiliate_clicks (store_id, url, clicked_at, ip_hash) VALUES ('s', 'https://x', $1, 'h')", [at])
    await click(ago(500))
    await click(ago(10))

    expect(await runRetention(t.db, NOW, { outboxPublishedDays: 14, clicksDays: 400 }, silent)).toEqual({ outbox: 1, clicks: 1 })
    const left = await t.db.query<{ event_id: string }>('SELECT event_id FROM outbox ORDER BY event_id')
    expect(left.rows.map((r) => r.event_id)).toEqual(['pendente-antigo', 'quarentena-antiga', 'recente-publicado'])
    expect((await t.db.query('SELECT 1 FROM affiliate_clicks')).rows).toHaveLength(1)
    expect(await runRetention(t.db, NOW, { outboxPublishedDays: 14, clicksDays: 400 }, silent)).toEqual({ outbox: 0, clicks: 0 }) // idempotente
  })
  it('apaga em vários lotes e recusa prazo inválido', async () => {
    const t = await createTestDb()
    closers.push(t.close)
    await t.db.query("INSERT INTO affiliate_clicks (store_id, url, clicked_at, ip_hash) SELECT 's', 'https://x', $1::timestamptz, 'h' FROM generate_series(1, 12000)", [ago(900)])
    expect((await runRetention(t.db, NOW, { outboxPublishedDays: 14, clicksDays: 400 }, silent)).clicks).toBe(12000)
    await expect(runRetention(t.db, NOW, { outboxPublishedDays: 0, clicksDays: 1 }, silent)).rejects.toBeInstanceOf(RangeError)
  })
})
