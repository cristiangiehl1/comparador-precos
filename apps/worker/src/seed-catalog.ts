import { Product as ProductClass, ProductAlreadyExistsError, slugify, type Product, type ProductRepository } from '@comparador/catalog'
import { Gtin, analyzeTitle } from '@comparador/matching'
import type { ObservedOffer } from '@comparador/ingestion'

export interface SeedSummary { created: number; skippedNoGtin: number; skippedExisting: number; skippedNotAGame: number; skippedInvalid: number }

/** Marcadores que indicam expansão (vira `EXPANSION`) e os que indicam que NÃO é um jogo (kit/pacote/promo: ignorado). */
const EXPANSION = new Set(['expansao', 'expansoes', 'expansion', 'extension', 'addon'])
const NOT_A_GAME = new Set(['pacote', 'pack', 'promo', 'kit', 'kickstarter'])

const clean = (title: string): string => title.replace(/\s+/g, ' ').trim()

/**
 * Cria jogos no catálogo a partir de ofertas observadas de uma loja (seed inicial).
 * Só entra oferta com GTIN VÁLIDO (checksum e faixa global) cujo GTIN ainda não está no catálogo: sem GTIN não há
 * identidade confiável, e título sozinho geraria duplicatas. Idempotente: rodar de novo não cria nada repetido.
 * O id leva o GTIN (estável e único) e o nome vem da loja; a origem do dado é a loja de que veio (documentada em docs/).
 */
export async function seedCatalogFromOffers(products: ProductRepository, offers: Iterable<ObservedOffer>, onSkip: (title: string, reason: string) => void = () => {}): Promise<SeedSummary> {
  const s: SeedSummary = { created: 0, skippedNoGtin: 0, skippedExisting: 0, skippedNotAGame: 0, skippedInvalid: 0 }
  for (const o of offers) {
    const gtin = Gtin.parse(o.gtin)
    if (!gtin) { s.skippedNoGtin++; continue }
    const title = clean(o.title)
    const markers = analyzeTitle(title).markers
    if ([...markers].some((m) => NOT_A_GAME.has(m))) { s.skippedNotAGame++; continue }
    if ((await products.findByGtin(gtin.value)).length > 0) { s.skippedExisting++; continue }
    const kind = [...markers].some((m) => EXPANSION.has(m)) ? 'EXPANSION' : 'BASE'
    // id/slug: no máximo 64 caracteres (-GTIN6 incluso); título sem caracteres latinos vira "jogo"
    const base = slugify(title).slice(0, 57).replace(/-+$/, '') || 'jogo'
    try {
      const p: Product = ProductClass.create({ id: `${base}-${gtin.value.slice(-6)}`, slug: `${base}-${gtin.value.slice(-6)}`, name: title, kind, gtins: [gtin.value] })
      await products.add(p)
      s.created++
    } catch (e) {
      if (e instanceof ProductAlreadyExistsError) s.skippedExisting++
      else if (e instanceof RangeError) { s.skippedInvalid++; onSkip(title, e.message) }
      else throw e
    }
  }
  return s
}
