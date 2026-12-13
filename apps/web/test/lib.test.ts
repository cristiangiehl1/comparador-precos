import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { ApiError, createApiClient, fetchJson, searchParams, type FetchLike } from '../src/lib/api.ts'
import { buildChart, uniqueLabels } from '../src/lib/chart.ts'
import { discountPercent, formatBRL, formatDate } from '../src/lib/format.ts'
import { gameJsonLd, jsonLdScript } from '../src/lib/seo.ts'
import { z } from 'zod'

const res = (status: number, body: unknown) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body })

describe('format', () => {
  it('formata centavos em reais e recusa valores inválidos', () => {
    expect(formatBRL(123456).replace(/\s/g, ' ')).toBe('R$ 1.234,56')
    expect(formatBRL(0).replace(/\s/g, ' ')).toBe('R$ 0,00')
    expect(() => formatBRL(-1)).toThrow(RangeError)
    expect(() => formatBRL(1.5)).toThrow(RangeError)
  })
  it('data inválida vira traço e desconto só quando há', () => {
    expect(formatDate('lixo')).toBe('—')
    expect(formatDate('2026-12-12T12:00:00Z')).toMatch(/2026/)
    expect(discountPercent(10000, 7500)).toBe(25)
    expect(discountPercent(10000, 10000)).toBe(0)
    expect(discountPercent(0, 5)).toBe(0)
  })
})

describe('cliente da API', () => {
  it('monta a query só com o que foi informado', () => {
    expect(searchParams({ q: 'catan', limit: 5, offset: undefined, x: '' })).toBe('?q=catan&limit=5')
    expect(searchParams({})).toBe('')
  })
  it('valida a resposta pelo contrato e rejeita fora do contrato', async () => {
    const ok = await fetchJson(res(200, { a: 1 }) as FetchLike, 'u', z.object({ a: z.number() }))
    expect(ok).toEqual({ a: 1 })
    await expect(fetchJson(res(200, { a: 'x' }) as FetchLike, 'u', z.object({ a: z.number() }))).rejects.toMatchObject({ code: 'CONTRACT_MISMATCH' })
  })
  it('traduz o erro padronizado da API e falhas de rede', async () => {
    const e = await fetchJson(res(404, { error: { code: 'GAME_NOT_FOUND', message: 'Jogo não encontrado' } }) as FetchLike, 'u', z.object({})).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(ApiError)
    expect(e).toMatchObject({ status: 404, code: 'GAME_NOT_FOUND', message: 'Jogo não encontrado' })
    const net = await fetchJson((async () => { throw new TypeError('fetch failed') }) as FetchLike, 'u', z.object({})).catch((x: unknown) => x)
    expect(net).toMatchObject({ status: 0, code: 'NETWORK' })
    const bad = await fetchJson((async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('x') } })) as FetchLike, 'u', z.object({})).catch((x: unknown) => x)
    expect(bad).toMatchObject({ code: 'INVALID_RESPONSE' })
  })
  it('codifica o slug na URL', async () => {
    const urls: string[] = []
    const client = createApiClient('/api', (async (u: string) => { urls.push(u); return { ok: false, status: 404, json: async () => ({}) } }) as FetchLike)
    await client.getGame('a/../b').catch(() => {})
    expect(urls[0]).toBe('/api/v1/games/a%2F..%2Fb')
  })
})

describe('gráfico', () => {
  const now = new Date('2026-12-12T00:00:00Z')
  it('sem pontos disponíveis, não há linhas', () => {
    expect(buildChart([], now).lines).toEqual([])
  })
  it('degrau: cada mudança vira H e V, e o último valor se estende até agora; escala comum', () => {
    const c = buildChart([
      { label: 'A', points: [{ at: '2026-10-01T00:00:00Z', effectivePriceCents: 20000, available: true }, { at: '2026-11-01T00:00:00Z', effectivePriceCents: 18000, available: true }] },
      { label: 'B', points: [{ at: '2026-10-15T00:00:00Z', effectivePriceCents: 25000, available: true }] },
    ], now)
    expect(c.lines).toHaveLength(2)
    expect(c.lines[0]!.path).toMatch(/^M[\d.]+ [\d.]+ H[\d.]+ V[\d.]+ H[\d.]+$/)
    const ys = c.yTicks.map((t) => t.cents)
    expect(ys).toEqual([...ys].sort((a, b) => a - b))
    expect(Math.min(...ys)).toBeLessThan(18000)
    expect(Math.max(...ys)).toBeGreaterThan(25000)
    expect(c.lines[0]!.lastY).toBeGreaterThan(c.lines[1]!.lastY) // A (mais barata) fica mais embaixo (y maior)
  })
  it('oferta que ficou indisponível termina a linha ali (não se estende até hoje) e volta a começar quando reaparece', () => {
    const c = buildChart([{ label: 'A', points: [
      { at: '2026-09-01T00:00:00Z', effectivePriceCents: 10000, available: true },
      { at: '2026-10-01T00:00:00Z', effectivePriceCents: 10000, available: false },
      { at: '2026-11-15T00:00:00Z', effectivePriceCents: 12000, available: true },
    ] }], now)
    const path = c.lines[0]!.path
    expect(path.match(/M/g)).toHaveLength(2) // dois trechos
    expect(path.split('M')[1]!.trim()).toMatch(/^[\d.]+ [\d.]+ H[\d.]+$/) // 1º trecho termina no ponto indisponível
  })
  it('só indisponível: sem linhas', () => {
    expect(buildChart([{ label: 'A', points: [{ at: '2026-09-01T00:00:00Z', effectivePriceCents: 1, available: false }] }], now).lines).toEqual([])
  })
  it('rótulos únicos quando há várias ofertas da mesma loja', () => {
    expect(uniqueLabels(['a', 'b', 'a'])).toEqual(['a (1)', 'b', 'a (2)'])
    expect(uniqueLabels(['a', 'b'])).toEqual(['a', 'b'])
  })
  it('preço constante não gera escala degenerada nem NaN', () => {
    const c = buildChart([{ label: 'A', points: [{ at: '2026-12-12T00:00:00Z', effectivePriceCents: 5000, available: true }] }], now)
    expect(c.lines[0]!.path).not.toMatch(/NaN/)
    expect(c.yTicks[0]!.cents).toBeLessThan(5000)
  })
})

describe('SEO', () => {
  const game = { id: 'c', slug: 'catan', name: 'Catan', kind: 'BASE' as const, gtins: ['07908704602335'], offers: [
    { offerId: 'a'.repeat(24), storeId: 's', url: 'https://x', available: true, priceFromCents: 30000, priceToCents: 21000, pixPriceCents: 18000, effectivePriceCents: 18000, lowestEffectivePriceCents: 17000, observedAt: '2026-12-12T00:00:00Z' },
    { offerId: 'b'.repeat(24), storeId: 't', url: 'https://y', available: false, priceFromCents: 1, priceToCents: 1, pixPriceCents: null, effectivePriceCents: 100, lowestEffectivePriceCents: null, observedAt: '2026-12-12T00:00:00Z' },
  ] }
  it('Product com AggregateOffer só das ofertas disponíveis', () => {
    const j = gameJsonLd(game, 'https://site.com/') as { offers: Record<string, unknown>; url: string; gtin: string }
    expect(j.url).toBe('https://site.com/jogos/catan')
    expect(j.gtin).toBe('07908704602335')
    expect(j.offers).toMatchObject({ lowPrice: '180.00', highPrice: '180.00', offerCount: 1, priceCurrency: 'BRL' })
  })
  it('sem oferta disponível, não declara preço', () => {
    expect('offers' in gameJsonLd({ ...game, offers: [] }, 'https://site.com')).toBe(false)
  })
  it('o JSON-LD nunca fecha a tag <script>', () => {
    expect(jsonLdScript({ name: '</script><script>alert(1)</script>' })).not.toContain('</script>')
  })
})
