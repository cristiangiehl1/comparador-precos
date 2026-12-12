import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { parseSitemapIndex, parseUrlset } from '../src/infra/sitemap/parse-sitemap.ts'
import { MecaDosJogosDiscoverer } from '../src/infra/mecadosjogos/mecadosjogos-discoverer.ts'
import type { HttpFetcher } from '../src/domain/store-adapter.ts'

const bytes = (s: string) => new TextEncoder().encode(s)
const fx = (n: string) => readFileSync(join(import.meta.dirname, 'fixtures', n), 'utf8')

describe('parseSitemapIndex / parseUrlset', () => {
  it('lê os sitemaps filhos do índice', () => {
    const locs = parseSitemapIndex(fx('sitemap-index.xml'))
    expect(locs).toContain('https://www.mecadosjogos.com.br/sitemap.products.xml?p=1')
    expect(locs).toContain('https://cdn.entrypoint.directory/assets/62933/arquivos/xmls/sitemap.xml')
  })

  it('lê url e lastmod ignorando image:loc', () => {
    const urls = parseUrlset(fx('sitemap-products.xml'))
    expect(urls).toHaveLength(5)
    expect(urls[0]?.loc).toBe('https://www.mecadosjogos.com.br/destemidos-normandia-p142')
    expect(urls[0]?.lastModified).toEqual(new Date('2026-10-04T00:49:17-03:00'))
    expect(urls.every((u) => !u.loc.includes('cdn.iset.io'))).toBe(true)
  })

  it('devolve lista vazia para XML inválido ou vazio', () => {
    expect(parseUrlset('não é xml')).toEqual([])
    expect(parseSitemapIndex('')).toEqual([])
  })

  it('lastModified nulo quando a data é inválida', () => {
    const xml = '<urlset><url><loc>https://a/x-p1</loc><lastmod>ontem</lastmod></url></urlset>'
    expect(parseUrlset(xml)[0]?.lastModified).toBeNull()
  })
})

describe('MecaDosJogosDiscoverer', () => {
  const urlset = (paths: string[]) =>
    `<urlset>${paths.map((p) => `<url><loc>https://www.mecadosjogos.com.br${p}</loc></url>`).join('')}</urlset>`

  function fetcherFor(map: Record<string, string>, seen: string[] = []): HttpFetcher {
    return async (url) => {
      seen.push(url)
      const body = map[url]
      return body === undefined ? { status: 404, body: new Uint8Array() } : { status: 200, body: bytes(body) }
    }
  }

  const INDEX = `<sitemapindex>
    <sitemap><loc>https://www.mecadosjogos.com.br/sitemap.sections.xml</loc></sitemap>
    <sitemap><loc>https://www.mecadosjogos.com.br/sitemap.products.xml?p=1</loc></sitemap>
    <sitemap><loc>https://www.mecadosjogos.com.br/sitemap.products.xml?p=2</loc></sitemap>
    <sitemap><loc>https://evil.example.com/sitemap.products.xml?p=9</loc></sitemap>
  </sitemapindex>`

  it('índice sem sitemap de produtos: usa o endereço padrão e REGISTRA o problema (sem falha silenciosa)', async () => {
    const discoverer = new MecaDosJogosDiscoverer({
      fetcher: fetcherFor({
        'https://www.mecadosjogos.com.br/sitemap.xml': '<sitemapindex><sitemap><loc>https://www.mecadosjogos.com.br/sitemap.sections.xml</loc></sitemap><sitemap><loc>https://cdn.entrypoint.directory/x/sitemap.xml</loc></sitemap></sitemapindex>',
        'https://www.mecadosjogos.com.br/sitemap.products.xml': urlset(['/jogo-a-p1']),
      }),
    })
    const found = await discoverer.discoverProductUrls()
    expect(found.products.map((p) => p.url)).toEqual(['https://www.mecadosjogos.com.br/jogo-a-p1'])
    expect(found.errors.join(' ')).toMatch(/sem sitemap de produtos/)
  })

  it('segue só os sitemaps de produtos do mesmo domínio e devolve URLs de produto', async () => {
    const seen: string[] = []
    const discoverer = new MecaDosJogosDiscoverer({
      fetcher: fetcherFor(
        {
          'https://www.mecadosjogos.com.br/sitemap.xml': INDEX,
          'https://www.mecadosjogos.com.br/sitemap.products.xml?p=1': urlset(['/jogo-a-p1', '/jogo-b-p2', '/quem-somos/']),
          'https://www.mecadosjogos.com.br/sitemap.products.xml?p=2': urlset(['/jogo-b-p2', '/jogo-c-p3']),
        },
        seen,
      ),
    })
    const found = await discoverer.discoverProductUrls()
    expect(found.products.map((f) => f.url).sort()).toEqual([
      'https://www.mecadosjogos.com.br/jogo-a-p1',
      'https://www.mecadosjogos.com.br/jogo-b-p2',
      'https://www.mecadosjogos.com.br/jogo-c-p3',
    ])
    expect(seen.some((u) => u.includes('evil.example.com'))).toBe(false)
    expect(seen.some((u) => u.includes('sitemap.sections'))).toBe(false)
  })

  it('descarta URLs de outro host e caminhos bloqueados no robots', async () => {
    const discoverer = new MecaDosJogosDiscoverer({
      fetcher: fetcherFor({
        'https://www.mecadosjogos.com.br/sitemap.xml':
          '<sitemapindex><sitemap><loc>https://www.mecadosjogos.com.br/sitemap.products.xml?p=1</loc></sitemap></sitemapindex>',
        'https://www.mecadosjogos.com.br/sitemap.products.xml?p=1':
          '<urlset><url><loc>https://outra.com/x-p1</loc></url><url><loc>https://www.mecadosjogos.com.br/cart/x-p2</loc></url><url><loc>https://www.mecadosjogos.com.br/ok-p3</loc></url></urlset>',
      }),
    })
    const found = await discoverer.discoverProductUrls()
    expect(found.products.map((f) => f.url)).toEqual(['https://www.mecadosjogos.com.br/ok-p3'])
  })

  it('respeita limite de URLs para não estourar memória', async () => {
    const many = Array.from({ length: 50 }, (_, i) => `/j-p${i + 1}`)
    const discoverer = new MecaDosJogosDiscoverer({
      maxUrls: 10,
      fetcher: fetcherFor({
        'https://www.mecadosjogos.com.br/sitemap.xml':
          '<sitemapindex><sitemap><loc>https://www.mecadosjogos.com.br/sitemap.products.xml?p=1</loc></sitemap></sitemapindex>',
        'https://www.mecadosjogos.com.br/sitemap.products.xml?p=1': urlset(many),
      }),
    })
    const r = await discoverer.discoverProductUrls()
    expect(r.products).toHaveLength(10)
    expect(r.truncated).toBe(true)
  })

  it('falha se o índice não puder ser baixado, mas tolera um filho com erro', async () => {
    const down = new MecaDosJogosDiscoverer({ fetcher: fetcherFor({}) })
    await expect(down.discoverProductUrls()).rejects.toThrow(/sitemap/i)

    const partial = new MecaDosJogosDiscoverer({
      fetcher: fetcherFor({
        'https://www.mecadosjogos.com.br/sitemap.xml': INDEX,
        'https://www.mecadosjogos.com.br/sitemap.products.xml?p=2': urlset(['/jogo-c-p3']),
      }),
    })
    const r = await partial.discoverProductUrls()
    expect(r.products.map((f) => f.url)).toEqual(['https://www.mecadosjogos.com.br/jogo-c-p3'])
    expect(r.errors).toHaveLength(1)
  })

  it('exceção de rede em um sitemap filho não derruba os demais (resultado parcial + erro)', async () => {
    const discoverer = new MecaDosJogosDiscoverer({
      fetcher: async (url) => {
        if (url.endsWith('p=1')) throw new Error('ECONNRESET')
        if (url.endsWith('sitemap.xml')) return { status: 200, body: bytes(INDEX) }
        if (url.endsWith('p=2')) return { status: 200, body: bytes(urlset(['/jogo-c-p3'])) }
        return { status: 404, body: new Uint8Array() }
      },
    })
    const r = await discoverer.discoverProductUrls()
    expect(r.products.map((f) => f.url)).toEqual(['https://www.mecadosjogos.com.br/jogo-c-p3'])
    expect(r.errors.join(' ')).toMatch(/ECONNRESET/)
  })

  it('deduplica variações da mesma URL (www, query, barra final, caixa do host) e rejeita porta e credenciais', async () => {
    const xml = `<urlset>
      <url><loc>https://www.mecadosjogos.com.br/a-p1</loc></url>
      <url><loc>https://www.mecadosjogos.com.br/a-p1?utm_source=x</loc></url>
      <url><loc>https://WWW.mecadosjogos.com.br/a-p1/</loc></url>
      <url><loc>https://mecadosjogos.com.br/a-p1#frag</loc></url>
      <url><loc>https://www.mecadosjogos.com.br:8443/b-p2</loc></url>
      <url><loc>https://user:pw@www.mecadosjogos.com.br/c-p3</loc></url>
      <url><loc>http://www.mecadosjogos.com.br/d-p4</loc></url>
    </urlset>`
    const discoverer = new MecaDosJogosDiscoverer({
      fetcher: fetcherFor({
        'https://www.mecadosjogos.com.br/sitemap.xml': '<sitemapindex><sitemap><loc>https://www.mecadosjogos.com.br/sitemap.products.xml?p=1</loc></sitemap></sitemapindex>',
        'https://www.mecadosjogos.com.br/sitemap.products.xml?p=1': xml,
      }),
    })
    expect((await discoverer.discoverProductUrls()).products.map((p) => p.url)).toEqual(['https://www.mecadosjogos.com.br/a-p1'])
  })

  it('índice sem <sitemap> (ex.: urlset direto) é erro explícito, não lista vazia', async () => {
    const discoverer = new MecaDosJogosDiscoverer({ fetcher: fetcherFor({ 'https://www.mecadosjogos.com.br/sitemap.xml': urlset(['/a-p1']) }) })
    await expect(discoverer.discoverProductUrls()).rejects.toThrow(/sitemap/i)
  })
})

describe('parseUrlset — desempenho e entidades', () => {
  it('200 mil URLs (~12 MB) em menos de 3 s (passada única, linear)', () => {
    const xml = '<urlset>' + '<url><loc>https://www.mecadosjogos.com.br/jogo-p1</loc><lastmod>2026-10-04T00:49:17-03:00</lastmod></url>'.repeat(200_000) + '</urlset>'
    const t = Date.now()
    expect(parseUrlset(xml)).toHaveLength(200_000)
    expect(Date.now() - t).toBeLessThan(3000)
  })
  it('não expande entidades XML (billion laughs) e decodifica &amp;', () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><urlset><url><loc>https://x.com/a?x=1&amp;y=2&b;</loc></url></urlset>`
    const [u] = parseUrlset(xml)
    expect(u?.loc.length).toBeLessThan(100)
    expect(u?.loc).toContain('x=1&y=2')
  })
  it('respeita o máximo pedido', () => {
    expect(parseUrlset('<urlset>' + '<url><loc>https://x.com/a-p1</loc></url>'.repeat(50) + '</urlset>', 10)).toHaveLength(10)
  })
})
