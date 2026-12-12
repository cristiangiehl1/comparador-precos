import { Parser } from 'htmlparser2'

const MAX_DEPTH = 10

export interface SitemapUrl {
  loc: string
  lastModified: Date | null
}

/** Extrai <loc>/<lastmod> de cada <container> em UMA passada (SAX), sem montar DOM: custo linear. */
function extract(xml: string, container: 'url' | 'sitemap', max: number): { loc: string; lastmod: string }[] {
  const out: { loc: string; lastmod: string }[] = []
  let current: { loc: string; lastmod: string } | null = null
  let field: 'loc' | 'lastmod' | null = null
  let depth = 0
  const parser = new Parser(
    {
      onopentag(name) {
        if (++depth > MAX_DEPTH) throw new Error('Sitemap com aninhamento profundo demais')
        if (name === container) current = { loc: '', lastmod: '' }
        else if (current && (name === 'loc' || name === 'lastmod')) field = name // "image:loc" tem outro nome: ignorado
      },
      ontext(text) {
        if (current && field) current[field] += text
      },
      onclosetag(name, isImplied) {
        depth = Math.max(0, depth - 1)
        if (isImplied) { current = null; field = null; return } // tag fechada pelo fim do arquivo (sitemap truncado): descarta
        if (name === 'loc' || name === 'lastmod') field = null
        else if (name === container && current) {
          if (current.loc.trim() && out.length < max) out.push({ loc: current.loc.trim(), lastmod: current.lastmod.trim() })
          current = null
        }
      },
    },
    { xmlMode: true, decodeEntities: true },
  )
  parser.write(xml)
  parser.end()
  return out
}

/** <sitemapindex>: devolve as <loc> dos sitemaps filhos (no máximo `max`). */
export function parseSitemapIndex(xml: string, max = 1_000): string[] {
  return extract(xml, 'sitemap', max).map((e) => e.loc)
}

/** <urlset>: devolve <loc> e <lastmod> de cada <url> (no máximo `max`). Data inválida vira null. */
export function parseUrlset(xml: string, max = 200_000): SitemapUrl[] {
  return extract(xml, 'url', max).map((e) => {
    const date = e.lastmod ? new Date(e.lastmod) : null
    return { loc: e.loc, lastModified: date && !Number.isNaN(date.getTime()) ? date : null }
  })
}
