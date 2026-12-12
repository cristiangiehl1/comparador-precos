import { after, describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { createTestDb } from '@comparador/db'
import { ListingKey, Offer, PostgresOfferRepository } from '../../pricing/src/index.ts'
import { Money } from '@comparador/shared'
import { buildDestination, DestinationNotAllowedError, hashIp, InMemoryClickRepository, InMemoryOfferDirectory, OfferNotFoundForRedirectError, PostgresClickRepository, PostgresOfferDirectory, ResolveOfferRedirect, truncateUserAgent, type ClickRepository, type OfferDirectory, type StoreLinkPolicy } from '../src/index.ts'

const closers: (() => Promise<void>)[] = []
after(async () => { for (const c of closers) await c() })

const policy: StoreLinkPolicy = { storeId: 'loja', allowedHosts: ['www.loja.com', 'loja.com'], params: { partnerTag: 'meutag-20', utm_source: 'comparador' } }
const NOW = new Date(Date.UTC(2026, 11, 12, 12))

describe('buildDestination', () => {
  it('acrescenta os parâmetros e substitui homônimos', () => {
    expect(buildDestination(policy, 'https://www.loja.com/catan-p1?partnerTag=outro&x=1')).toBe('https://www.loja.com/catan-p1?partnerTag=meutag-20&x=1&utm_source=comparador')
  })
  it('recusa host fora da lista, http, credenciais, porta e lixo', () => {
    for (const bad of ['https://evil.com/x', 'https://www.loja.com.evil.com/x', 'http://www.loja.com/x', 'https://u:p@www.loja.com/x', 'https://www.loja.com:8443/x', 'javascript:alert(1)', '//evil.com', 'não é url', 'https://loja2.com/x']) {
      expect(() => buildDestination(policy, bad), bad).toThrow(DestinationNotAllowedError)
    }
  })
})

describe('pseudonimização', () => {
  it('hash depende do dia e do segredo e não contém o IP', () => {
    const a = hashIp('203.0.113.7', 'segredo-1234567890', NOW)
    expect(a).toMatch(/^[a-f0-9]{32}$/)
    expect(a).not.toContain('203')
    expect(hashIp('203.0.113.7', 'segredo-1234567890', NOW)).toBe(a)
    expect(hashIp('203.0.113.7', 'segredo-1234567890', new Date(NOW.getTime() + 86_400_000))).not.toBe(a)
    expect(hashIp('203.0.113.7', 'outro-segredo-123456', NOW)).not.toBe(a)
  })
  it('user agent é truncado e sem controle', () => {
    expect(truncateUserAgent(undefined)).toBe(null)
    expect(truncateUserAgent('a\nb\u0000c')).toBe('abc')
    expect(truncateUserAgent('x'.repeat(500))!.length).toBe(200)
  })
})

function makeUseCase(offers: OfferDirectory, clicks: ClickRepository, extra: { onClickError?: (e: unknown) => void } = {}) {
  return new ResolveOfferRedirect({ offers, clicks, policies: [policy], clock: { now: () => NOW }, hashSecret: 'segredo-1234567890', ...extra })
}

describe('ResolveOfferRedirect', () => {
  it('redireciona para a oferta conhecida e registra o clique pseudonimizado', async () => {
    const dir = new InMemoryOfferDirectory()
    dir.add('a'.repeat(24), { storeId: 'loja', url: 'https://www.loja.com/catan-p1', productId: 'catan', available: true })
    const clicks = new InMemoryClickRepository()
    const url = await makeUseCase(dir, clicks).execute({ offerId: 'a'.repeat(24), ip: '203.0.113.7', userAgent: 'Mozilla' })
    expect(url).toBe('https://www.loja.com/catan-p1?partnerTag=meutag-20&utm_source=comparador')
    expect(clicks.clicks).toHaveLength(1)
    expect(clicks.clicks[0]).toMatchObject({ storeId: 'loja', productId: 'catan', userAgent: 'Mozilla' })
    expect(JSON.stringify(clicks.clicks[0])).not.toContain('203.0.113.7')
  })
  it('oferta desconhecida, loja sem política ou destino inválido: não redireciona nem registra', async () => {
    const dir = new InMemoryOfferDirectory()
    dir.add('b'.repeat(24), { storeId: 'sem-politica', url: 'https://www.loja.com/x', productId: null, available: true })
    dir.add('c'.repeat(24), { storeId: 'loja', url: 'https://evil.com/x', productId: null, available: true })
    const clicks = new InMemoryClickRepository()
    const uc = makeUseCase(dir, clicks)
    for (const id of ['z'.repeat(24), 'b'.repeat(24), 'c'.repeat(24)]) await expect(uc.execute({ offerId: id, ip: '1.1.1.1' })).rejects.toBeInstanceOf(OfferNotFoundForRedirectError)
    expect(clicks.clicks).toHaveLength(0)
  })
  it('falha ao registrar o clique NUNCA impede o redirecionamento', async () => {
    const dir = new InMemoryOfferDirectory()
    dir.add('a'.repeat(24), { storeId: 'loja', url: 'https://www.loja.com/catan-p1', productId: null, available: true })
    const errors: unknown[] = []
    const failing: ClickRepository = { record: async () => { throw new Error('db fora') }, summary: async () => ({ byStore: [], topProducts: [] }) }
    expect(await makeUseCase(dir, failing, { onClickError: (e) => errors.push(e) }).execute({ offerId: 'a'.repeat(24), ip: '1.1.1.1' })).toMatch(/^https:\/\/www\.loja\.com\//)
    expect(errors).toHaveLength(1)
  })
  it('recusa política inválida e segredo curto na construção', () => {
    const dir = new InMemoryOfferDirectory()
    expect(() => new ResolveOfferRedirect({ offers: dir, clicks: new InMemoryClickRepository(), policies: [{ ...policy, allowedHosts: [] }], clock: { now: () => NOW }, hashSecret: 'segredo-1234567890' })).toThrow(RangeError)
    expect(() => new ResolveOfferRedirect({ offers: dir, clicks: new InMemoryClickRepository(), policies: [policy], clock: { now: () => NOW }, hashSecret: 'curto' })).toThrow(RangeError)
    expect(() => new ResolveOfferRedirect({ offers: dir, clicks: new InMemoryClickRepository(), policies: [{ ...policy, params: { 'a b': 'x' } }], clock: { now: () => NOW }, hashSecret: 'segredo-1234567890' })).toThrow(RangeError)
  })
})

describe('Postgres', () => {
  it('encontra a oferta pelo id público (coluna gerada), rejeita formato inválido e soma cliques', async () => {
    const t = await createTestDb()
    closers.push(t.close)
    const offers = new PostgresOfferRepository(t.db)
    const key = ListingKey.of('loja', 'https://www.loja.com/catan-p1')
    const o = Offer.firstObserved(key, { priceFrom: Money.ofCents(2000), priceTo: Money.ofCents(1000), pixPrice: null, available: true, observedAt: new Date(NOW.getTime() - 1000) })
    o.assignProduct('catan', new Date(NOW.getTime() - 500))
    await offers.add(o)
    const { rows } = await t.db.query<{ public_id: string }>('SELECT public_id FROM offers')
    const id = rows[0]!.public_id
    expect(id).toMatch(/^[a-f0-9]{24}$/)
    const dir = new PostgresOfferDirectory(t.db)
    expect(await dir.findByPublicId(id)).toEqual({ storeId: 'loja', url: 'https://loja.com/catan-p1', productId: 'catan', available: true })
    expect(await dir.findByPublicId('0'.repeat(24))).toBe(null)
    expect(await dir.findByPublicId("x' OR 1=1 --")).toBe(null)

    const clicks = new PostgresClickRepository(t.db)
    const uc = makeUseCase(dir, clicks)
    await uc.execute({ offerId: id, ip: '1.1.1.1' })
    await uc.execute({ offerId: id, ip: '1.1.1.1' })
    await uc.execute({ offerId: id, ip: '2.2.2.2' })
    const s = await clicks.summary(new Date(NOW.getTime() - 3600_000))
    expect(s.byStore).toEqual([{ storeId: 'loja', clicks: 3, uniques: 2 }])
    expect(s.topProducts).toEqual([{ productId: 'catan', clicks: 3 }])
    expect((await clicks.summary(new Date(NOW.getTime() + 3600_000))).byStore).toEqual([])
  })
})
