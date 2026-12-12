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
  const api = serverApi()
  try {
    const [game, history] = await Promise.all([api.getGame(slug), api.getHistory(slug, 365)])
    return { game, history }
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 400)) notFound()
    throw e // outros erros caem no error.tsx
  }
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params
  try {
    const game = await serverApi().getGame(slug)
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
        <PriceChart history={history} now={new Date()} />
      </section>
    </article>
  )
}
