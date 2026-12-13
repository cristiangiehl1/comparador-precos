'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { browserApi } from '../lib/browser-api.ts'
import { gamesKey, PAGE_SIZE } from '../lib/games-query.ts'
import { formatBRL } from '../lib/format.ts'
import { Badge } from './ui/badge.tsx'
import { Button } from './ui/button.tsx'
import { Card } from './ui/card.tsx'
import { Skeleton } from './ui/skeleton.tsx'


export function GameResults({ q, page }: { q: string; page: number }) {
  const { data, error, isPending, refetch } = useQuery({
    queryKey: gamesKey(q, page),
    queryFn: ({ signal }) => browserApi.searchGames({ ...(q ? { q } : {}), limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }, signal),
  })

  if (isPending) return <ResultsSkeleton />
  if (error) {
    return (
      <div role="alert" className="rounded-lg border border-destructive/40 p-6">
        <p className="font-medium">Não conseguimos carregar os jogos agora.</p>
        <Button className="mt-3" variant="outline" onClick={() => void refetch()}>Tentar de novo</Button>
      </div>
    )
  }
  if (data.items.length === 0 && data.page.total > 0) {
    return (
      <div className="rounded-lg border border-dashed p-10 text-center">
        <p className="font-medium">Essa página não existe: há só {Math.ceil(data.page.total / PAGE_SIZE)} {Math.ceil(data.page.total / PAGE_SIZE) === 1 ? 'página' : 'páginas'} de resultados.</p>
        <Button asChild className="mt-3" variant="outline"><Link href={q ? `/?q=${encodeURIComponent(q)}` : '/'}>Voltar ao início da lista</Link></Button>
      </div>
    )
  }
  if (data.items.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-10 text-center">
        <p className="font-medium">{q ? `Nenhum jogo encontrado para “${q}”.` : 'O catálogo ainda está vazio.'}</p>
        {q ? <p className="mt-1 text-sm text-muted-foreground">Confira a grafia ou tente uma palavra do nome.</p> : null}
      </div>
    )
  }

  const pages = Math.max(1, Math.ceil(data.page.total / PAGE_SIZE))
  const href = (p: number): string => `/?${new URLSearchParams({ ...(q ? { q } : {}), ...(p > 1 ? { page: String(p) } : {}) }).toString()}`
  return (
    <section aria-label="Resultados">
      <p className="mb-4 text-sm text-muted-foreground" aria-live="polite">{data.page.total} {data.page.total === 1 ? 'jogo' : 'jogos'}</p>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {data.items.map((g) => (
          <li key={g.id}>
            <Card className="h-full transition-shadow focus-within:shadow-md hover:shadow-md">
              <Link href={`/jogos/${g.slug}`} className="flex h-full flex-col gap-3 rounded-lg p-5">
                <span className="flex items-start justify-between gap-2">
                  <span className="font-semibold leading-snug">{g.name}</span>
                  {g.kind === 'EXPANSION' ? <Badge variant="outline">Expansão</Badge> : null}
                </span>
                <span className="mt-auto text-sm">
                  {g.bestPriceCents === null ? (
                    <span className="text-muted-foreground">Sem oferta disponível</span>
                  ) : (
                    <>
                      <span className="text-muted-foreground">a partir de </span>
                      <span className="text-lg font-bold">{formatBRL(g.bestPriceCents)}</span>
                      <span className="text-muted-foreground"> · {g.availableOffers} {g.availableOffers === 1 ? 'oferta' : 'ofertas'}</span>
                    </>
                  )}
                </span>
              </Link>
            </Card>
          </li>
        ))}
      </ul>
      {pages > 1 ? (
        <nav aria-label="Paginação" className="mt-6 flex items-center justify-between">
          <Button asChild variant="outline" aria-disabled={page <= 1}>
            {page <= 1 ? <span aria-disabled="true" className="pointer-events-none opacity-50">Anterior</span> : <Link href={href(page - 1)} rel="prev">Anterior</Link>}
          </Button>
          <span className="text-sm text-muted-foreground">Página {page} de {pages}</span>
          <Button asChild variant="outline">
            {page >= pages ? <span aria-disabled="true" className="pointer-events-none opacity-50">Próxima</span> : <Link href={href(page + 1)} rel="next">Próxima</Link>}
          </Button>
        </nav>
      ) : null}
    </section>
  )
}

export function ResultsSkeleton() {
  return (
    <div role="status" aria-label="Carregando jogos" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-28" />)}
    </div>
  )
}
