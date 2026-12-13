import { dehydrate, HydrationBoundary } from '@tanstack/react-query'
import type { Metadata } from 'next'
import { GameResults } from '../components/game-results.tsx'
import { gamesKey, PAGE_SIZE } from '../lib/games-query.ts'
import { SearchForm } from '../components/search-form.tsx'
import { getQueryClient } from '../lib/query-client.ts'
import { serverApi } from '../lib/server-api.ts'

type SearchParams = Promise<{ q?: string | string[]; page?: string | string[] }>

const first = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''))

export async function generateMetadata({ searchParams }: { searchParams: SearchParams }): Promise<Metadata> {
  const q = first((await searchParams).q).trim()
  return q ? { title: `Busca: ${q}`, robots: { index: false } } : { title: 'Compare preços de jogos de tabuleiro', alternates: { canonical: '/' } }
}

export default async function Home({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams
  const q = first(sp.q).trim().slice(0, 100)
  const page = Math.min(Math.max(1, Number.parseInt(first(sp.page), 10) || 1), 1000)

  // pré-carrega no servidor: a primeira tela já chega com dados e o cliente assume a partir daí
  const queryClient = getQueryClient()
  await queryClient
    .prefetchQuery({ queryKey: gamesKey(q, page), queryFn: async () => (await serverApi()).searchGames({ ...(q ? { q } : {}), limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }) })
    .catch(() => {}) // se a API estiver fora, o cliente mostra o estado de erro com “Tentar de novo”

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <h1 className="text-3xl font-bold tracking-tight">Encontre o melhor preço do seu próximo jogo</h1>
        <p className="text-muted-foreground">Comparamos lojas brasileiras e mostramos o histórico de preço.</p>
        <SearchForm initial={q} />
      </section>
      <HydrationBoundary state={dehydrate(queryClient)}>
        <GameResults q={q} page={page} />
      </HydrationBoundary>
    </div>
  )
}
