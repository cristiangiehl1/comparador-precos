import * as cheerio from 'cheerio'
import { Money } from '@comparador/shared'
import { OfferParseError } from '../../domain/store-adapter.ts'
import type { ObservedOffer } from '../../domain/observed-offer.ts'

export const STORE_ID = 'mecadosjogos'
const MAX_TITLE = 300

/** A loja serve ISO-8859-1; o decoder WHATWG 'windows-1252' (superset de latin1) cobre os acentos do pt-BR. */
export function decodeLatin1(bytes: Uint8Array): string {
  return new TextDecoder('windows-1252').decode(bytes)
}

function money(parse: () => Money, what: string): Money {
  try {
    return parse()
  } catch (e) {
    throw new OfferParseError(`${what} ilegível: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/**
 * Lê a página de produto da Meca dos Jogos (plataforma iSet), que expõe schema.org em microdata.
 * Tudo é lido de DENTRO do bloco `schema.org/Product` (evita pegar preço de "relacionados").
 * Dado ausente ou ambíguo falha com OfferParseError em vez de virar "indisponível" ou preço errado.
 */
export function parseProductPage(html: string, sourceUrl: string, observedAt: Date): ObservedOffer {
  const $ = cheerio.load(html)
  const roots = $('[itemscope][itemtype$="schema.org/Product"]')
  if (roots.length !== 1) throw new OfferParseError(`Página sem bloco de produto único (${roots.length}): ${sourceUrl}`)
  const root = roots.first()

  const title = root.find('h1[itemprop="name"]').first().text().trim().slice(0, MAX_TITLE)
  if (!title) throw new OfferParseError(`Produto sem título: ${sourceUrl}`)

  const prices = new Set(
    root.find('meta[itemprop="price"]').map((_, el) => ($(el).attr('content') ?? '').trim()).get().filter(Boolean),
  )
  if (prices.size !== 1) throw new OfferParseError(`Preço ausente ou ambíguo (${[...prices].join(' | ') || 'nenhum'}): ${sourceUrl}`)
  const priceTo = money(() => Money.fromDecimalString([...prices][0]!), 'Preço')
  if (priceTo.cents === 0) throw new OfferParseError(`Preço zerado: ${sourceUrl}`)

  const currency = root.find('meta[itemprop="priceCurrency"]').first().attr('content')?.trim()
  if (currency && currency !== 'BRL') throw new OfferParseError(`Moeda inesperada (${currency}): ${sourceUrl}`)

  const availability = root.find('[itemprop="availability"]').first().attr('href')
  if (!availability) throw new OfferParseError(`Disponibilidade ausente: ${sourceUrl}`)

  // "de" e Pix são opcionais: se vierem ilegíveis, a oferta continua válida só com o preço "por".
  let priceFrom = priceTo
  const listText = root.find('[data-element="list-price"]').first().text().trim()
  if (/\d/.test(listText)) {
    try {
      const parsed = Money.parseBRL(listText)
      if (parsed.isGreaterThan(priceTo)) priceFrom = parsed
    } catch {
      /* preço "de" ilegível: ignora */
    }
  }

  let pixPrice: Money | null = null
  const pix = /R\$\s*([\d.]+,\d{2})\s*Pix/i.exec(root.find('[data-element="sale-price"]').first().text())
  if (pix?.[1]) {
    try {
      const parsed = Money.parseBRL(pix[1])
      if (parsed.cents > 0 && !parsed.isGreaterThan(priceTo)) pixPrice = parsed
    } catch {
      /* Pix ilegível: ignora */
    }
  }

  const gtinRaw = root.find('meta[itemprop="gtin"]').first().attr('content')?.trim() ?? ''
  return {
    storeId: STORE_ID,
    sourceUrl,
    sourceSku: root.find('#produto_cod_ref').first().text().trim() || null,
    gtin: /^\d{8,14}$/.test(gtinRaw) ? gtinRaw : null, // checksum/faixas são responsabilidade do matching
    title,
    priceFrom,
    priceTo,
    pixPrice,
    available: availability.endsWith('/InStock'), // PreOrder/OutOfStock/etc. = não comprável agora
    condition: (root.find('[itemprop="itemCondition"]').first().attr('href') ?? '').includes('UsedCondition') ? 'USED' : 'NEW',
    observedAt,
  }
}
