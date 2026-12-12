import type { GameDetailResponse } from '@comparador/api-contract'

/** Dados estruturados schema.org/Product (preço mínimo e disponibilidade) para buscadores. */
export function gameJsonLd(game: GameDetailResponse, siteUrl: string): Record<string, unknown> {
  const available = game.offers.filter((o) => o.available)
  const prices = available.map((o) => o.effectivePriceCents)
  const base: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: game.name,
    url: `${siteUrl.replace(/\/$/, '')}/jogos/${game.slug}`,
    ...(game.gtins[0] ? { gtin: game.gtins[0] } : {}),
  }
  if (prices.length > 0) {
    base.offers = {
      '@type': 'AggregateOffer',
      priceCurrency: 'BRL',
      lowPrice: (Math.min(...prices) / 100).toFixed(2),
      highPrice: (Math.max(...prices) / 100).toFixed(2),
      offerCount: prices.length,
      availability: 'https://schema.org/InStock',
    }
  }
  return base
}

/** Serializa para <script type="application/ld+json"> sem permitir fechar a tag (XSS). */
export function jsonLdScript(data: Record<string, unknown>): string {
  return JSON.stringify(data).replace(/</g, '\\u003c')
}
