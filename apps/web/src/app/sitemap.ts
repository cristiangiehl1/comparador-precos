import type { MetadataRoute } from 'next'
import { serverApi } from '../lib/server-api.ts'

// lista os jogos da API em tempo de requisição (o build não depende da API)
export const dynamic = 'force-dynamic'

const PAGE = 50
const MAX_GAMES = 5000

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const site = (process.env.SITE_URL ?? 'http://localhost:3000').replace(/\/$/, '')
  const entries: MetadataRoute.Sitemap = [{ url: `${site}/` }, { url: `${site}/lojas` }]
  try {
    const api = await serverApi()
    for (let offset = 0; offset < MAX_GAMES; offset += PAGE) {
      const { items, page } = await api.searchGames({ limit: PAGE, offset })
      for (const g of items) entries.push({ url: `${site}/jogos/${g.slug}` })
      if (offset + PAGE >= page.total) break
    }
  } catch {
    // API fora: devolve só as páginas fixas (melhor que falhar o sitemap inteiro)
  }
  return entries
}
