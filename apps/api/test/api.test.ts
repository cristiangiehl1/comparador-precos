import { after, describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { PostgresClickRepository, PostgresOfferDirectory, ResolveOfferRedirect } from '@comparador/affiliate'
import { PostgresProductRepository, Product } from '@comparador/catalog'
import { createTestDb } from '@comparador/db'
import { PostgresReviewRepository, type ReviewEnqueue } from '@comparador/matching'
import { ListingKey, Offer, PostgresOfferRepository } from '@comparador/pricing'
import { Money } from '@comparador/shared'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'

const closers: (() => Promise<void>)[] = []
after(async () => { for (const c of closers) await c() })

const NOW = new Date(Date.UTC(2026, 11, 12, 12))
const KEY = 'chave-de-teste-com-16+'

async function setup(opts: { adminApiKey?: string; rateLimitPerMinute?: number; redirectPerMinute?: number } = {}) {
  const t = await createTestDb()
  const products = new PostgresProductRepository(t.db)
  const offers = new PostgresOfferRepository(t.db)
  const reviews = new PostgresReviewRepository(t.db)
  const clicks = new PostgresClickRepository(t.db)
  const policy = { storeId: 'lojaa', allowedHosts: ['lojaa.com'], params: { utm_source: 'comparador' } }
  const redirect = new ResolveOfferRedirect({ offers: new PostgresOfferDirectory(t.db), clicks, policies: [policy], clock: { now: () => NOW }, hashSecret: 'segredo-de-teste-1234' })
  const app = await buildApp({ db: t.db, products, reviews, clock: { now: () => NOW }, redirect, clicks, ...opts })
  closers.push(async () => { await app.close(); await t.close() })

  await products.add(Product.create({ id: 'catan', name: 'Catan', kind: 'BASE', gtins: ['7908704602335'] }))
  await products.add(Product.create({ id: 'catan-navegantes', name: 'Catan Navegantes', kind: 'EXPANSION' }))
  await products.add(Product.create({ id: 'carcassonne', name: 'Carcassonne', kind: 'BASE' }))

  const mk = async (store: string, path: string, toCents: number, pix: number | null, available: boolean, productId: string) => {
    const o = Offer.firstObserved(ListingKey.of(store, `https://${store}.com/${path}`), { priceFrom: Money.ofCents(30000), priceTo: Money.ofCents(toCents + 5000), pixPrice: null, available, observedAt: new Date(NOW.getTime() - 40 * 86_400_000) })
    o.assignProduct(productId, new Date(NOW.getTime() - 39 * 86_400_000))
    // mudança de preço 10 dias atrás
    o.observe({ priceFrom: Money.ofCents(30000), priceTo: Money.ofCents(toCents), pixPrice: pix === null ? null : Money.ofCents(pix), available, observedAt: new Date(NOW.getTime() - 10 * 86_400_000) })
    await offers.add(o)
  }
  await mk('lojaa', 'catan-p1', 20000, null, true, 'catan')
  await mk('lojab', 'catan-p2', 21000, 18000, true, 'catan') // Pix vence: efetivo 18000
  await mk('lojac', 'catan-p3', 15000, null, false, 'catan') // mais barata, mas indisponível
  return { app, t, products, reviews }
}

const json = (r: { body: string }) => JSON.parse(r.body)

describe('API pública', () => {
  it('health e documentação OpenAPI com as rotas, tags e segurança', async () => {
    const { app } = await setup()
    expect((await app.inject('/health')).statusCode).toBe(200)
    expect((await app.inject('/docs')).statusCode).toBeGreaterThanOrEqual(200)
    const spec = json(await app.inject('/docs/json'))
    expect(spec.openapi).toMatch(/^3\./)
    expect(Object.keys(spec.paths).sort()).toEqual(['/go/{offerId}', '/v1/admin/clicks', '/v1/admin/reviews', '/v1/admin/reviews/decision', '/v1/games', '/v1/games/{slug}', '/v1/games/{slug}/price-history', '/v1/stores'])
    expect(spec.components.securitySchemes.apiKey.name).toBe('x-api-key')
    expect(spec.paths['/v1/games'].get.responses['200']).toBeDefined()
  })

  it('lista, busca por relevância e pagina', async () => {
    const { app } = await setup()
    const all = json(await app.inject('/v1/games'))
    expect(all.items.map((g: { slug: string }) => g.slug)).toEqual(['carcassonne', 'catan', 'catan-navegantes'])
    expect(all.page).toEqual({ limit: 20, offset: 0, total: 3 })
    const catan = all.items.find((g: { slug: string }) => g.slug === 'catan')
    expect(catan).toMatchObject({ bestPriceCents: 18000, availableOffers: 2 }) // ignora a indisponível e usa o Pix
    expect(json(await app.inject('/v1/games?q=navegantes')).items.map((g: { slug: string }) => g.slug)).toEqual(['catan-navegantes'])
    const page = json(await app.inject('/v1/games?limit=1&offset=1'))
    expect(page.items.map((g: { slug: string }) => g.slug)).toEqual(['catan'])
    expect(page.page.total).toBe(3)
    expect(json(await app.inject('/v1/games?q=!!!')).items).toEqual([])
    expect(json(await app.inject('/v1/games?q=cata')).items.map((g: { slug: string }) => g.slug)).toEqual(['catan', 'catan-navegantes']) // prefixo
    expect((await app.inject('/v1/games')).headers['cache-control']).toBe('public, max-age=60')
  })

  it('jogo por slug: ofertas disponíveis primeiro e por preço efetivo', async () => {
    const { app } = await setup()
    const g = json(await app.inject('/v1/games/catan'))
    expect(g).toMatchObject({ id: 'catan', kind: 'BASE', gtins: ['07908704602335'] })
    expect(g.offers.map((o: { storeId: string }) => o.storeId)).toEqual(['lojab', 'lojaa', 'lojac'])
    expect(g.offers[0]).toMatchObject({ priceToCents: 21000, pixPriceCents: 18000, effectivePriceCents: 18000, available: true })
    expect(g.offers[2].available).toBe(false)
    expect(json(await app.inject('/v1/games/carcassonne')).offers).toEqual([])
  })

  it('histórico: só mudanças, por loja, respeitando a janela de dias', async () => {
    const { app } = await setup()
    const h = json(await app.inject('/v1/games/catan/price-history?days=365'))
    expect(h.series).toHaveLength(3)
    const a = h.series.find((s: { storeId: string }) => s.storeId === 'lojaa')
    expect(a.points.map((p: { priceToCents: number }) => p.priceToCents)).toEqual([25000, 20000])
    const recent = json(await app.inject('/v1/games/catan/price-history?days=20'))
    // janela de 20 dias: o preço vigente no início dela (25000, anterior à janela) entra como ponto inicial, e depois a mudança
    const pts = recent.series.find((s: { storeId: string }) => s.storeId === 'lojaa').points
    expect(pts.map((p: { priceToCents: number }) => p.priceToCents)).toEqual([25000, 20000])
    expect(pts[0].at).toBe(new Date(NOW.getTime() - 20 * 86_400_000).toISOString())
    expect(recent.truncated).toBe(false)
    // preço que NÃO mudou na janela continua aparecendo
    expect(json(await app.inject('/v1/games/catan/price-history?days=5')).series).toHaveLength(3)
  })

  it('lojas com contagens', async () => {
    const { app } = await setup()
    const s = json(await app.inject('/v1/stores'))
    expect(s.items).toHaveLength(3)
    expect(s.items[0]).toMatchObject({ id: 'lojaa', offers: 1, availableOffers: 1, matchedOffers: 1 })
  })

  it('erros padronizados: 404, validação 400 e rota inexistente', async () => {
    const { app } = await setup()
    const nf = await app.inject('/v1/games/nao-existe')
    expect(nf.statusCode).toBe(404)
    expect(json(nf)).toEqual({ error: { code: 'GAME_NOT_FOUND', message: 'Jogo não encontrado' } })
    const bad = await app.inject('/v1/games?limit=1000')
    expect(bad.statusCode).toBe(400)
    expect(json(bad).error.code).toBe('VALIDATION_ERROR')
    expect((await app.inject('/v1/games/Slug_Invalido')).statusCode).toBe(400)
    const none = await app.inject('/v1/nada')
    expect(none.statusCode).toBe(404)
    expect(json(none).error.code).toBe('NOT_FOUND')
  })

  it('SQL injection no texto de busca é tratado como texto', async () => {
    const { app } = await setup()
    const r = await app.inject({ method: 'GET', url: '/v1/games', query: { q: "x'; DROP TABLE products; --" } })
    expect(r.statusCode).toBe(200)
    expect((await app.inject('/v1/games')).statusCode).toBe(200)
  })

  it('limite de taxa responde 429 no formato padrão e não limita /health', async () => {
    const { app } = await setup({ rateLimitPerMinute: 3 })
    for (let i = 0; i < 3; i++) expect((await app.inject('/v1/stores')).statusCode).toBe(200)
    const limited = await app.inject('/v1/stores')
    expect(limited.statusCode).toBe(429)
    expect(json(limited).error.code).toBe('RATE_LIMITED')
    expect((await app.inject('/health')).statusCode).toBe(200)
  })
})

describe('API administrativa (revisão)', () => {
  const item: ReviewEnqueue = { listing: { storeId: 'lojaa', url: 'https://lojaa.com/catan-p1', title: 'Catan', gtin: null }, result: { kind: 'needs_review', reason: 'NAME_SIMILARITY', candidates: [{ productId: 'catan', score: 0.7 }], truncated: false } }

  it('sem ADMIN_API_KEY as rotas ficam desativadas (503); com chave errada, 401', async () => {
    const off = await setup()
    expect((await off.app.inject('/v1/admin/reviews')).statusCode).toBe(503)
    const on = await setup({ adminApiKey: KEY })
    expect((await on.app.inject('/v1/admin/reviews')).statusCode).toBe(401)
    const wrong = await on.app.inject({ url: '/v1/admin/reviews', headers: { 'x-api-key': 'outra-chave-com-16+++' } })
    expect(wrong.statusCode).toBe(401)
    expect(wrong.headers['cache-control']).toBe('no-store')
  })

  it('lista pendentes, aprova (grava mapeamento) e não decide duas vezes', async () => {
    const { app, reviews } = await setup({ adminApiKey: KEY })
    await reviews.enqueue(item)
    const headers = { 'x-api-key': KEY }
    const list = json(await app.inject({ url: '/v1/admin/reviews', headers }))
    expect(list.items).toEqual([{ storeId: 'lojaa', url: 'https://lojaa.com/catan-p1', title: 'Catan', kind: 'needs_review', reason: 'NAME_SIMILARITY', candidates: [{ productId: 'catan', score: 0.7 }] }])
    const decide = (payload: object) => app.inject({ method: 'POST', url: '/v1/admin/reviews/decision', headers, payload })
    const unknown = await decide({ action: 'approve', storeId: 'lojaa', url: 'https://lojaa.com/catan-p1', productId: 'nao-existe', decidedBy: 'ana' })
    expect(unknown.statusCode).toBe(422)
    expect((await decide({ action: 'approve', storeId: 'lojaa', url: 'https://lojaa.com/catan-p1', productId: 'catan', decidedBy: 'ana' })).statusCode).toBe(204)
    expect(json(await app.inject({ url: '/v1/admin/reviews', headers })).items).toEqual([])
    const again = await decide({ action: 'reject', storeId: 'lojaa', url: 'https://lojaa.com/catan-p1', decidedBy: 'bia' })
    expect(again.statusCode).toBe(409)
    expect(json(again).error.code).toBe('REVIEW_NOT_PENDING')
    expect((await decide({ action: 'approve', storeId: 'lojaa' })).statusCode).toBe(400)
    for (const bad of [{ url: 'ftp://lojaa.com/x' }, { url: 'mailto:a@b.com' }, { url: 'https://u:p@lojaa.com/x' }, { storeId: 'Loja A' }]) {
      const r = await decide({ action: 'reject', storeId: 'lojaa', url: 'https://lojaa.com/x', decidedBy: 'ana', ...bad })
      expect(r.statusCode, JSON.stringify(bad)).toBe(400)
      expect(json(r).error.code).toBe('VALIDATION_ERROR')
    }
  })
})

describe('redirecionamento de afiliado (/go)', () => {
  it('redireciona para a oferta com os parâmetros, registra o clique e nunca guarda o IP', async () => {
    const { app } = await setup({ adminApiKey: KEY })
    const g = json(await app.inject('/v1/games/catan'))
    const offer = g.offers.find((o: { storeId: string }) => o.storeId === 'lojaa')
    expect(offer.offerId).toMatch(/^[a-f0-9]{24}$/)
    const r = await app.inject({ url: `/go/${offer.offerId}`, headers: { 'user-agent': 'Teste/1.0' }, remoteAddress: '203.0.113.9' })
    expect(r.statusCode).toBe(302)
    expect(r.headers.location).toBe('https://lojaa.com/catan-p1?utm_source=comparador')
    expect(r.headers['cache-control']).toBe('no-store')
    expect(r.headers['x-robots-tag']).toContain('noindex')
    const s = json(await app.inject({ url: '/v1/admin/clicks?days=1', headers: { 'x-api-key': KEY } }))
    expect(s).toEqual({ days: 1, byStore: [{ storeId: 'lojaa', clicks: 1, uniques: 1 }], topProducts: [{ productId: 'catan', clicks: 1 }] })
  })
  it('id desconhecido, malformado ou de loja sem política: 404/400, nunca redireciona (sem open redirect)', async () => {
    const { app } = await setup()
    const g = json(await app.inject('/v1/games/catan'))
    const semPolitica = g.offers.find((o: { storeId: string }) => o.storeId === 'lojab')
    expect((await app.inject(`/go/${semPolitica.offerId}`)).statusCode).toBe(404)
    expect((await app.inject(`/go/${'0'.repeat(24)}`)).statusCode).toBe(404)
    for (const bad of ['https://evil.com', '..%2F..%2Fx', 'XYZ', `${'a'.repeat(23)}`]) {
      const r = await app.inject(`/go/${bad}`)
      expect(r.statusCode, bad).toBeGreaterThanOrEqual(400)
      expect(r.headers.location).toBeUndefined()
    }
    expect((await app.inject({ url: '/go/?next=https://evil.com' })).headers.location).toBeUndefined()
  })
  it('limite de taxa próprio no /go', async () => {
    const { app } = await setup({ redirectPerMinute: 2 })
    const id = json(await app.inject('/v1/games/catan')).offers.find((o: { storeId: string }) => o.storeId === 'lojaa').offerId
    expect((await app.inject(`/go/${id}`)).statusCode).toBe(302)
    expect((await app.inject(`/go/${id}`)).statusCode).toBe(302)
    expect((await app.inject(`/go/${id}`)).statusCode).toBe(429)
  })
  it('resumo de cliques exige a chave', async () => {
    const { app } = await setup({ adminApiKey: KEY })
    expect((await app.inject('/v1/admin/clicks')).statusCode).toBe(401)
  })
})

describe('configuração da API', () => {
  it('valida o ambiente sem ecoar segredos', () => {
    expect(loadConfig({ DATABASE_URL: 'postgres://u:p@h/db' })).toMatchObject({ PORT: 3333, HOST: '127.0.0.1', RATE_LIMIT_PER_MINUTE: 120 })
    expect(() => loadConfig({ DATABASE_URL: 'mysql://u:senha-secreta@h/db' })).toThrow(/Configuração inválida/)
    let msg = ''
    try { loadConfig({ DATABASE_URL: 'postgres://u:p@h/db', ADMIN_API_KEY: 'curta-demais' }) } catch (e) { msg = String(e) }
    expect(msg).toMatch(/ADMIN_API_KEY/)
    expect(msg).not.toContain('curta-demais')
  })
})
