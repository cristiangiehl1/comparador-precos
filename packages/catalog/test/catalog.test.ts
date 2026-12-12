import { after, describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { createTestDb } from '@comparador/db'
import { CatalogProductIndex, InMemoryProductRepository, PostgresProductRepository, Product, ProductAlreadyExistsError, searchTokens, slugify, toGtin14, type ProductRepository } from '../src/index.ts'

const closers: (() => Promise<void>)[] = []
after(async () => { for (const c of closers) await c() })

describe('Product', () => {
  it('normaliza nome, slug e GTINs', () => {
    const p = Product.create({ id: 'cuco', name: '  Cuco!   Cuco! ', kind: 'BASE', gtins: ['7898000000017', '07898000000017'] })
    expect(p.name).toBe('Cuco! Cuco!')
    expect(p.slug).toBe('cuco-cuco')
    expect(p.gtins).toEqual(['07898000000017']) // duplicado após normalização some
  })
  it('rejeita dados inválidos', () => {
    expect(() => Product.create({ id: 'X Y', name: 'a', kind: 'BASE' })).toThrow(RangeError)
    expect(() => Product.create({ id: 'a', name: '   ', kind: 'BASE' })).toThrow(RangeError)
    expect(() => Product.create({ id: 'a', name: 'a'.repeat(201), kind: 'BASE' })).toThrow(RangeError)
    expect(() => Product.create({ id: 'a', name: 'a', kind: 'KIT' as never })).toThrow(RangeError)
    expect(() => Product.create({ id: 'a', name: 'a', kind: 'BASE', gtins: ['123'] })).toThrow(RangeError)
    expect(() => Product.create({ id: 'a', name: '!!!', kind: 'BASE' })).toThrow(RangeError) // slug vazio
  })
  it('toGtin14 só aceita 8, 12, 13 ou 14 dígitos', () => {
    expect(toGtin14('12345670')).toBe('00000012345670')
    expect(() => toGtin14('1234567')).toThrow(RangeError)
    expect(() => toGtin14('12345678901a')).toThrow(RangeError)
  })
  it('busca ignora acento e pontuação', () => {
    expect(searchTokens('Ração: São João!')).toEqual(['racao', 'sao', 'joao'])
    expect(slugify('Catan: Edição 2020')).toBe('catan-edicao-2020')
  })
})

const impls: [string, () => Promise<ProductRepository>][] = [
  ['em memória', async () => new InMemoryProductRepository()],
  ['Postgres', async () => { const t = await createTestDb(); closers.push(t.close); return new PostgresProductRepository(t.db) }],
]

for (const [nome, make] of impls) {
  describe(`ProductRepository (${nome})`, () => {
    it('add + findById + findByGtin', async () => {
      const repo = await make()
      await repo.add(Product.create({ id: 'catan', name: 'Catan', kind: 'BASE', gtins: ['7898000000017'] }))
      expect((await repo.findById('catan'))?.snapshot()).toEqual({ id: 'catan', slug: 'catan', name: 'Catan', kind: 'BASE', gtins: ['07898000000017'] })
      expect(await repo.findById('x')).toBe(null)
      expect((await repo.findByGtin('07898000000017')).map((p) => p.id)).toEqual(['catan'])
      expect(await repo.findByGtin('00000000000000')).toEqual([])
    })
    it('GTIN compartilhado devolve todos os jogos (ambiguidade é do matching)', async () => {
      const repo = await make()
      await repo.add(Product.create({ id: 'a', name: 'Jogo A', kind: 'BASE', gtins: ['7898000000017'] }))
      await repo.add(Product.create({ id: 'b', name: 'Jogo B', kind: 'BASE', gtins: ['7898000000017'] }))
      expect((await repo.findByGtin('07898000000017')).map((p) => p.id)).toEqual(['a', 'b'])
    })
    it('id e slug duplicados são recusados com erro tipado, sem deixar GTIN órfão', async () => {
      const repo = await make()
      await repo.add(Product.create({ id: 'catan', name: 'Catan', kind: 'BASE' }))
      await expect(repo.add(Product.create({ id: 'catan', name: 'Outro', kind: 'BASE' }))).rejects.toBeInstanceOf(ProductAlreadyExistsError)
      const e = await repo.add(Product.create({ id: 'catan2', name: 'Catan', kind: 'BASE', gtins: ['7898000000017'] })).catch((x: unknown) => x)
      expect(e).toBeInstanceOf(ProductAlreadyExistsError)
      expect((e as ProductAlreadyExistsError).field).toBe('slug')
      expect(await repo.findByGtin('07898000000017')).toEqual([])
    })
    it('search: relevância primeiro, limite aplicado depois do ranking, sem operador injetável', async () => {
      const repo = await make()
      await repo.add(Product.create({ id: 'catan', name: 'Catan', kind: 'BASE' }))
      await repo.add(Product.create({ id: 'catan-navegantes', name: 'Catan Navegantes', kind: 'EXPANSION' }))
      await repo.add(Product.create({ id: 'carcassonne', name: 'Carcassonne', kind: 'BASE' }))
      const r = await repo.search(['catan', 'navegantes'], 10)
      expect(r.map((p) => p.id)).toEqual(['catan-navegantes', 'catan'])
      expect((await repo.search(['catan'], 1)).length).toBe(1)
      expect(await repo.search([], 5)).toEqual([])
      expect(await repo.search(["x' | '"], 5)).toEqual([])
      expect(await repo.search(['zzz'], 5)).toEqual([])
    })
    it('CatalogProductIndex entrega DTOs para o matching', async () => {
      const repo = await make()
      await repo.add(Product.create({ id: 'catan', name: 'Catan: Edição Básica', kind: 'BASE', gtins: ['7898000000017'] }))
      const index = new CatalogProductIndex(repo)
      expect(await index.findByGtin('07898000000017')).toEqual([{ productId: 'catan', name: 'Catan: Edição Básica', gtins: ['07898000000017'] }])
      expect((await index.searchByTitle('CATAN edicao basica!', 5)).map((c) => c.productId)).toEqual(['catan'])
    })
  })
}
