/** Visão que o matching tem de um jogo do catálogo (DTO próprio: não importa o contexto catalog). */
export interface Candidate {
  productId: string
  name: string
  /** GTINs conhecidos do jogo, em qualquer formato (serão normalizados). */
  gtins: string[]
}

export interface ProductIndex {
  /** `gtin14` já normalizado para 14 dígitos. */
  findByGtin(gtin14: string): Promise<Candidate[]>
  /** Deve devolver os candidatos MAIS RELEVANTES primeiro (ranking antes do limite), ignorando palavras comuns. */
  searchByTitle(title: string, limit: number): Promise<Candidate[]>
}

export interface ManualMappings {
  find(storeId: string, url: string): Promise<string | null>
  set(storeId: string, url: string, productId: string): Promise<void>
}

export interface ListingToMatch {
  storeId: string
  url: string
  title: string
  gtin: string | number | null
}

export type MatchResult =
  | {
      kind: 'matched'
      productId: string
      method: 'MANUAL' | 'GTIN'
      /** MANUAL = 1 (decisão humana); GTIN único e sem conflito = 0,95. */
      confidence: number
      /** Evidência para auditoria (ex.: o GTIN normalizado usado). */
      evidence: { gtin?: string }
    }
  | {
      kind: 'needs_review'
      reason: 'AMBIGUOUS_GTIN' | 'GTIN_TITLE_CONFLICT' | 'NAME_SIMILARITY'
      /** `score` é null quando não há pontuação (ex.: GTIN ambíguo). */
      candidates: { productId: string; score: number | null }[]
      truncated: boolean
    }
  | { kind: 'unmatched'; reason: 'INVALID_LISTING' | 'UNKNOWN_GTIN' | 'NO_GTIN' | 'NO_SIMILAR_TITLE' }
