import type { OfferResponse } from '@comparador/api-contract'
import { ExternalLink } from 'lucide-react'
import { discountPercent, formatBRL, formatDate } from '../lib/format.ts'
import { Badge } from './ui/badge.tsx'

const STORE_NAMES: Record<string, string> = { mecadosjogos: 'Meca dos Jogos' }

export function OffersTable({ offers, stores }: { offers: OfferResponse[]; stores?: Record<string, string> }) {
  if (offers.length === 0) return <p className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">Ainda não há ofertas para este jogo.</p>
  const best = offers.find((o) => o.available)?.effectivePriceCents
  return (
    <div>
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Ofertas do jogo, da mais barata para a mais cara</caption>
        <thead className="bg-muted text-muted-foreground">
          <tr>
            <th scope="col" className="px-4 py-3 font-medium">Loja</th>
            <th scope="col" className="px-4 py-3 font-medium">Preço</th>
            <th scope="col" className="px-4 py-3 font-medium">Menor já visto</th>
            <th scope="col" className="px-4 py-3 font-medium">Atualizado</th>
            <th scope="col" className="px-4 py-3"><span className="sr-only">Ir para a loja</span></th>
          </tr>
        </thead>
        <tbody>
          {offers.map((o) => {
            const name = stores?.[o.storeId] ?? STORE_NAMES[o.storeId] ?? o.storeId
            const off = discountPercent(o.priceFromCents, o.priceToCents)
            return (
              <tr key={`${o.storeId}${o.url}`} className="border-t">
                <th scope="row" className="px-4 py-3 font-medium">
                  {name}
                  {o.available && o.effectivePriceCents === best ? <Badge variant="success" className="ml-2">Melhor preço</Badge> : null}
                  {!o.available ? <Badge className="ml-2">Indisponível</Badge> : null}
                </th>
                <td className="px-4 py-3">
                  <span className="font-semibold">{formatBRL(o.effectivePriceCents)}</span>
                  {o.pixPriceCents !== null && o.pixPriceCents < o.priceToCents ? <span className="ml-1 text-xs text-muted-foreground">no Pix</span> : null}
                  {off > 0 ? <span className="ml-2 text-xs text-muted-foreground">−{off}% sobre {formatBRL(o.priceFromCents)}</span> : null}
                </td>
                <td className="px-4 py-3 text-muted-foreground">{o.lowestEffectivePriceCents === null ? '—' : formatBRL(o.lowestEffectivePriceCents)}</td>
                <td className="px-4 py-3 text-muted-foreground">{formatDate(o.observedAt)}</td>
                <td className="px-4 py-3 text-right">
                  <a href={`/go/${o.offerId}`} target="_blank" rel="noopener noreferrer nofollow sponsored" className="inline-flex items-center gap-1 rounded-md font-medium text-primary underline-offset-4 hover:underline">
                    Ver na loja<span className="sr-only"> {name} (abre em nova aba)</span><ExternalLink aria-hidden className="size-3.5" />
                  </a>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
    <p className="mt-2 text-xs text-muted-foreground">Os botões “Ver na loja” podem usar links de afiliado: se você comprar, podemos receber uma comissão, sem custo extra e sem alterar o preço mostrado.</p>
    </div>
  )
}
