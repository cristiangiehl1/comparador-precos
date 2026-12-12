import { Gtin } from '../domain/gtin.ts'
import type { Candidate, ListingToMatch, ManualMappings, MatchResult, ProductIndex } from '../domain/ports.ts'
import { analyzeTitle, MAX_TITLE_LENGTH, similarity, variantMismatch } from '../domain/title.ts'

const REVIEW_THRESHOLD = 0.6
const MAX_CANDIDATES = 5
const SEARCH_LIMIT = 50

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0) // determinístico, sem locale

/**
 * Decide a que jogo um anúncio pertence. Só VINCULA automaticamente por mapeamento manual
 * ou GTIN único SEM conflito de título; similaridade de nome apenas sugere para revisão humana.
 */
export class MatchListing {
    private readonly manual: ManualMappings
    private readonly index: ProductIndex
  constructor(manual: ManualMappings, index: ProductIndex) {
    this.manual = manual
    this.index = index}

  async execute(listing: ListingToMatch): Promise<MatchResult> {
    const title = listing.title.slice(0, MAX_TITLE_LENGTH)
    let manual: string | null
    try {
      manual = await this.manual.find(listing.storeId, listing.url)
    } catch (e) {
      if (e instanceof RangeError) return { kind: 'unmatched', reason: 'INVALID_LISTING' } // URL/loja inválidas não derrubam o lote
      throw e // falha de infraestrutura NÃO pode virar "sem vínculo manual"
    }
    if (manual) return { kind: 'matched', productId: manual, method: 'MANUAL', confidence: 1, evidence: {} }

    const wanted = analyzeTitle(title)
    const gtin = Gtin.parse(listing.gtin)
    if (gtin) {
      const hits = await this.index.findByGtin(gtin.value)
      const unique = [...new Map(hits.map((h) => [h.productId, h])).values()].sort((a, b) => byCode(a.productId, b.productId))
      if (unique.length > 1) {
        return { kind: 'needs_review', reason: 'AMBIGUOUS_GTIN', candidates: unique.slice(0, MAX_CANDIDATES).map((c) => ({ productId: c.productId, score: null })), truncated: unique.length > MAX_CANDIDATES }
      }
      const only = unique[0]
      if (only) {
        const info = analyzeTitle(only.name)
        // O EAN pode ter sido reaproveitado pela loja (kit, expansão, acessório): só vincula se o título não contradiz.
        if (variantMismatch(wanted, info) || similarity(wanted, info) === 0) {
          return { kind: 'needs_review', reason: 'GTIN_TITLE_CONFLICT', candidates: [{ productId: only.productId, score: similarity(wanted, info) }], truncated: false }
        }
        return { kind: 'matched', productId: only.productId, method: 'GTIN', confidence: 0.95, evidence: { gtin: gtin.value } }
      }
    }

    const byName = await this.index.searchByTitle(title, SEARCH_LIMIT)
    const scored = byName
      .map((c: Candidate) => ({ productId: c.productId, score: similarity(wanted, analyzeTitle(c.name)) }))
      .filter((c) => c.score >= REVIEW_THRESHOLD)
      .sort((a, b) => b.score - a.score || byCode(a.productId, b.productId))
    if (scored.length > 0) {
      return { kind: 'needs_review', reason: 'NAME_SIMILARITY', candidates: scored.slice(0, MAX_CANDIDATES), truncated: scored.length > MAX_CANDIDATES }
    }
    return { kind: 'unmatched', reason: gtin ? 'UNKNOWN_GTIN' : 'NO_GTIN' }
  }
}
