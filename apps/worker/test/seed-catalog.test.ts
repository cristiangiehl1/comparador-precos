import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { InMemoryProductRepository } from '@comparador/catalog'
import type { ObservedOffer } from '@comparador/ingestion'
import { Money } from '@comparador/shared'
import { seedCatalogFromOffers } from '../src/seed-catalog.ts'

const offer = (title: string, gtin: string | null): ObservedOffer =>
  ({ storeId: 'loja', sourceUrl: 'https://loja.com/x-p1', title, gtin, priceFrom: Money.ofCents(2000), priceTo: Money.ofCents(1000), pixPrice: null, available: true, observedAt: new Date() }) as ObservedOffer

describe('seedCatalogFromOffers', () => {
  it('cria jogo com GTIN válido, ignora sem GTIN/inválido e é idempotente', async () => {
    const repo = new InMemoryProductRepository()
    const offers = [offer('Catan', '7908704602335'), offer('Sem código', null), offer('GTIN falso', '1234567890123')]
    expect(await seedCatalogFromOffers(repo, offers)).toMatchObject({ created: 1, skippedNoGtin: 2 })
    expect(await seedCatalogFromOffers(repo, offers)).toMatchObject({ created: 0, skippedExisting: 1 })
    const [p] = await repo.findByGtin('07908704602335')
    expect(p).toMatchObject({ name: 'Catan', kind: 'BASE' })
    expect(p!.id).toBe('catan-602335')
  })
  it('classifica expansão e ignora kit/pacote/promo', async () => {
    const repo = new InMemoryProductRepository()
    const s = await seedCatalogFromOffers(repo, [offer('Catan: Expansão Navegantes', '7908704602335'), offer('Kit Catan + Sleeves', '3558380104711')])
    expect(s).toMatchObject({ created: 1, skippedNotAGame: 1 })
    expect((await repo.findByGtin('07908704602335'))[0]!.kind).toBe('EXPANSION')
  })
  it('dois jogos com o mesmo nome mas GTINs diferentes não colidem', async () => {
    const repo = new InMemoryProductRepository()
    const s = await seedCatalogFromOffers(repo, [offer('Catan', '7908704602335'), offer('Catan', '3558380104711')])
    expect(s.created).toBe(2)
  })
  it('título longo ou não latino não é descartado e os descartes são reportados', async () => {
    const repo = new InMemoryProductRepository()
    const longo = 'Catan - Jogo de Tabuleiro Base Edição Especial Comemorativa de Aniversário Galápagos Jogos'
    const skipped: string[] = []
    const s = await seedCatalogFromOffers(repo, [offer(longo, '7908704602335'), offer('カタン', '3558380104711')], (t) => skipped.push(t))
    expect(s).toMatchObject({ created: 2, skippedInvalid: 0 })
    expect((await repo.findByGtin('07908704602335'))[0]!.id.length).toBeLessThanOrEqual(64)
    expect((await repo.findByGtin('03558380104711'))[0]!.id).toBe('jogo-104711')
    expect(skipped).toEqual([])
  })
})
