import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { OffersTable } from '../../../components/offers-table.tsx'
import { PriceChart } from '../../../components/price-chart.tsx'
import { Badge } from '../../../components/ui/badge.tsx'
import { ApiError } from '../../../lib/api.ts'
import { formatBRL } from '../../../lib/format.ts'
import { gameJsonLd, jsonLdScript } from '../../../lib/seo.ts'
import { serverApi, siteUrl } from '../../../lib/server-api.ts'

type Params = Promise<{ slug: string }>

async function load(slug: string) {
  const api = await serverApi()
  let game
  try {
    game = await api.getGame(slug) // primeiro o jogo: slug inexistente não gasta a chamada do histórico
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 400)) notFound()
    throw e // outros erros caem no error.tsx
  }
  // histórico é complementar: se falhar, a página continua com as ofertas
  const history = await api.getHistory(slug, 365).catch(() => null)
  return { game, history }
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params
  try {
    const game = await (await serverApi()).getGame(slug)
    const best = game.offers.find((o) => o.available)
    return {
      title: game.name,
      description: best ? `${game.name} a partir de ${formatBRL(best.effectivePriceCents)}. Compare lojas e veja o histórico de preço.` : `${game.name}: histórico de preço e ofertas.`,
      alternates: { canonical: `/jogos/${game.slug}` },
    }
  } catch {
    return { title: 'Jogo' }
  }
}

export default async function GamePage({ params }: { params: Params }) {
  const { slug } = await params
  const { game, history } = await load(slug)
  return (
    <article className="space-y-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(gameJsonLd(game, siteUrl())) }} />
      <header className="space-y-2">
        <h1 className="text-3xl font-bold tracking-tight">{game.name}</h1>
        {game.kind === 'EXPANSION' ? <Badge variant="outline">Expansão</Badge> : null}
      </header>
      <section aria-labelledby="ofertas" className="space-y-3">
        <h2 id="ofertas" className="text-xl font-semibold">Ofertas</h2>
        <OffersTable offers={game.offers} />
      </section>
      <section aria-labelledby="historico" className="space-y-3">
        <h2 id="historico" className="text-xl font-semibold">Histórico de preço</h2>
        {history ? <PriceChart history={history} now={new Date()} /> : <p role="status" className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">O histórico de preço está indisponível no momento. As ofertas acima continuam atualizadas.</p>}
      </section>
    </article>
  )
}
