import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { itEach } from '../../../test-support/each.ts'
import { Money } from '@comparador/shared'
import { decodeLatin1, parseProductPage } from '../src/infra/mecadosjogos/parse-product-page.ts'
import { OfferParseError, StoreFetchError } from '../src/domain/store-adapter.ts'
import { MecaDosJogosAdapter } from '../src/infra/mecadosjogos/mecadosjogos-adapter.ts'

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(import.meta.dirname, 'fixtures', name)))
const html = (name: string): string => decodeLatin1(fixture(name))
const NOW = new Date('2026-12-12T15:00:00Z')

describe('parseProductPage (Meca dos Jogos)', () => {
  it('extrai preço de/por, Pix, EAN e SKU de um produto com desconto', () => {
    const o = parseProductPage(html('cuco-cuco-p918.html'), 'https://www.mecadosjogos.com.br/cuco-cuco-p918', NOW)
    expect(o.storeId).toBe('mecadosjogos')
    expect(o.title).toBe('Cuco! Cuco!')
    expect(o.gtin).toBe('7908704602335')
    expect(o.priceFrom.cents).toBe(7999)
    expect(o.priceTo.cents).toBe(2910)
    expect(o.pixPrice?.cents).toBe(2619)
    expect(o.available).toBe(true)
    expect(o.condition).toBe('NEW')
    expect(o.observedAt).toEqual(NOW)
    expect(o.sourceUrl).toBe('https://www.mecadosjogos.com.br/cuco-cuco-p918')
    expect(o.sourceSku).toBeTruthy()
  })

  it('decodifica acentos (ISO-8859-1) no título', () => {
    const o = parseProductPage(html('frosthaven-p702.html'), 'https://www.mecadosjogos.com.br/frosthaven-p702', NOW)
    expect(o.title).toContain('Português BR')
  })

  it('usa preço de lista como "de" e valores corretos em produto caro', () => {
    const o = parseProductPage(html('frosthaven-p702.html'), 'https://www.mecadosjogos.com.br/frosthaven-p702', NOW)
    expect(o.priceFrom.equals(Money.ofCents(219999))).toBe(true)
    expect(o.priceTo.equals(Money.ofCents(208790))).toBe(true)
    expect(o.pixPrice?.cents).toBe(187911)
    expect(o.gtin).toBe('3558380104711')
  })

  it('marca indisponível quando a disponibilidade não é InStock', () => {
    const out = html('cuco-cuco-p918.html').replace('schema.org/InStock', 'schema.org/OutOfStock')
    const o = parseProductPage(out, 'https://www.mecadosjogos.com.br/cuco-cuco-p918', NOW)
    expect(o.available).toBe(false)
  })

  it('quando não há preço de lista, "de" = "por"', () => {
    const out = html('cuco-cuco-p918.html').replace(/data-element="list-price"/g, 'data-x="removido"')
    const o = parseProductPage(out, 'https://www.mecadosjogos.com.br/cuco-cuco-p918', NOW)
    expect(o.priceFrom.equals(o.priceTo)).toBe(true)
  })

  it('escopa ao produto principal: preço/disponibilidade de "relacionados" fora do bloco não entram', () => {
    const main = html('cuco-cuco-p918.html')
    const polluted = main.replace('<body', '<body><div><h1>Rel</h1><meta itemprop="price" content="5.00"><link itemprop="availability" href="http://schema.org/OutOfStock"></div><x')
    const o = parseProductPage(polluted, 'https://www.mecadosjogos.com.br/cuco-cuco-p918', NOW)
    expect(o.priceTo.cents).toBe(2910)
    expect(o.available).toBe(true)
  })

  itEach([
    ['preço zerado', (h: string) => h.replace(/itemprop="price" content="[^"]*"/g, 'itemprop="price" content="0.00"')],
    ['sem disponibilidade', (h: string) => h.replace(/<link itemprop="availability"[^>]*>/g, '')],
    ['preços divergentes no bloco', (h: string) => h.replace(/itemprop="price" content="[^"]*"/, 'itemprop="price" content="9.99"')],
    ['preço ilegível', (h: string) => h.replace(/itemprop="price" content="[^"]*"/g, 'itemprop="price" content="abc"')],
  ])('falha com OfferParseError quando há %s', (_nome, mutate) => {
    expect(() => parseProductPage(mutate(html('cuco-cuco-p918.html')), 'https://x', NOW)).toThrow(/Preço|Disponibilidade/)
  })

  it('preço "de" ilegível ou Pix maior que o "por" não derrubam a oferta', () => {
    const h = html('cuco-cuco-p918.html')
      .replace(/(data-element="list-price">)[^<]*/g, '$13x R$ 1,00')
      .replace(/R\$ 26,19 Pix/g, 'R$ 999,00 Pix')
    const o = parseProductPage(h, 'https://x', NOW)
    expect(o.priceFrom.equals(o.priceTo)).toBe(true)
    expect(o.pixPrice).toBeNull()
  })

  it('PreOrder conta como não disponível; GTIN não numérico vira null; título longo é truncado', () => {
    const h = html('cuco-cuco-p918.html')
      .replace('schema.org/InStock', 'schema.org/PreOrder')
      .replace(/(itemprop="gtin" content=")[^"]*/, '$1abc')
      .replace('<h1 itemprop="name">Cuco! Cuco!</h1>', `<h1 itemprop="name">${'x'.repeat(5000)}</h1>`)
    const o = parseProductPage(h, 'https://x', NOW)
    expect(o.available).toBe(false)
    expect(o.gtin).toBeNull()
    expect(o.title).toHaveLength(300)
  })

  it('título escapado vem como texto (consumidor deve escapar ao renderizar)', () => {
    const h = html('cuco-cuco-p918.html').replace('Cuco! Cuco!</h1>', '&lt;script&gt;x&lt;/script&gt;</h1>')
    expect(parseProductPage(h, 'https://x', NOW).title).toBe('<script>x</script>')
  })

  it('falha de forma explícita quando a página não é de produto', () => {
    expect(() => parseProductPage('<html><body>nada</body></html>', 'https://x', NOW)).toThrow(OfferParseError)
  })
})

describe('MecaDosJogosAdapter', () => {
  const okFetcher = (name: string) => async () => ({ status: 200, body: fixture(name) })

  it('busca a URL com User-Agent identificado e devolve a oferta observada', async () => {
    const calls: { url: string; userAgent: string }[] = []
    const adapter = new MecaDosJogosAdapter({
      fetcher: async (url, init) => {
        calls.push({ url, userAgent: init.userAgent })
        return { status: 200, body: fixture('cuco-cuco-p918.html') }
      },
      clock: { now: () => NOW },
    })
    const offers = await adapter.fetchOffers({ url: 'https://www.mecadosjogos.com.br/cuco-cuco-p918' })
    expect(offers).toHaveLength(1)
    expect(offers[0]?.priceTo.cents).toBe(2910)
    expect(calls[0]?.userAgent).toMatch(/ComparadorJogos/)
  })

  it('recusa URLs de outro domínio', async () => {
    const adapter = new MecaDosJogosAdapter({ fetcher: okFetcher('cuco-cuco-p918.html'), clock: { now: () => NOW } })
    await expect(adapter.fetchOffers({ url: 'https://outraloja.com/x-p1' })).rejects.toThrow(/domínio/i)
  })

  it('recusa caminhos bloqueados pelo robots.txt da loja', async () => {
    const adapter = new MecaDosJogosAdapter({ fetcher: okFetcher('cuco-cuco-p918.html'), clock: { now: () => NOW } })
    await expect(adapter.fetchOffers({ url: 'https://www.mecadosjogos.com.br/cart' })).rejects.toThrow(/robots/i)
    await expect(
      adapter.fetchOffers({ url: 'https://www.mecadosjogos.com.br/board-games/?sort=price' }),
    ).rejects.toThrow(/robots|produto/i) // query some: a URL buscada não tem ?sort, mas não é produto
  })

  it('recusa http, porta, credenciais, URL inválida e páginas que não são de produto — sem chamar a rede', async () => {
    let calls = 0
    const adapter = new MecaDosJogosAdapter({ fetcher: async () => { calls++; return { status: 200, body: fixture('cuco-cuco-p918.html') } }, clock: { now: () => NOW } })
    for (const url of ['http://www.mecadosjogos.com.br/a-p1', 'https://www.mecadosjogos.com.br:8443/a-p1', 'https://u:p@www.mecadosjogos.com.br/a-p1', 'não é url', 'https://www.mecadosjogos.com.br/quem-somos', 'https://www.mecadosjogos.com.br//cart', 'https://www.mecadosjogos.com.br/%63art']) {
      await expect(adapter.fetchOffers({ url }), url).rejects.toThrow(StoreFetchError)
    }
    expect(calls).toBe(0)
  })

  it('o erro HTTP carrega o status (404/410 => oferta some)', async () => {
    const adapter = new MecaDosJogosAdapter({ fetcher: async () => ({ status: 404, body: new Uint8Array() }), clock: { now: () => NOW } })
    await expect(adapter.fetchOffers({ url: 'https://www.mecadosjogos.com.br/cuco-cuco-p918' })).rejects.toMatchObject({ httpStatus: 404 })
  })

  it('propaga erro HTTP como StoreFetchError', async () => {
    const adapter = new MecaDosJogosAdapter({
      fetcher: async () => ({ status: 503, body: new Uint8Array() }),
      clock: { now: () => NOW },
    })
    await expect(adapter.fetchOffers({ url: 'https://www.mecadosjogos.com.br/cuco-cuco-p918' })).rejects.toThrow(/503/)
  })
})
