/** Ruído que só é removido NAS BORDAS de um segmento do título (nunca no meio do nome do jogo). */
const EDGE_NOISE = ['jogo de tabuleiro', 'jogo tabuleiro', 'board game', 'boardgame', 'pronta entrega', 'pre venda', 'portugues br', 'portugues']
/** Marcas/editoras: só são removidas quando ocupam um segmento inteiro ("Jogo - Galápagos Jogos"). */
const SEGMENT_NOISE = ['galapagos jogos', 'galapagos', 'devir', 'meeple br']
const STOPWORDS = new Set(['de', 'da', 'do', 'das', 'dos', 'the', 'of', 'and', 'e', 'a', 'o', 'os', 'as', 'um', 'uma', 'para', 'com', 'em', 'by'])
const ORDINALS: Record<string, string> = {
  primeira: '1', '1a': '1', '1st': '1', first: '1', segunda: '2', '2a': '2', '2nd': '2', second: '2', ii: '2',
  edition: 'edicao', editions: 'edicoes', terceira: '3', '3a': '3', '3rd': '3', third: '3', iii: '3', quarta: '4', '4a': '4', iv: '4',
}
/** Sinais de que o produto NÃO é o jogo base padrão (expansão, acessório, kit, edição especial). */
const VARIANT_MARKERS = new Set([
  'expansao', 'expansoes', 'expansion', 'extension', 'addon', 'pacote', 'pack', 'promo', 'kickstarter', 'deluxe',
  'playmat', 'sleeves', 'sleeve', 'inserto', 'insert', 'organizador', 'acessorio', 'acessorios', 'kit', 'combo', 'upgrade',
])
export const MAX_TITLE_LENGTH = 1000

export interface TitleInfo {
  readonly normalized: string
  readonly tokens: ReadonlySet<string>
  readonly markers: ReadonlySet<string>
}

function foldText(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/['’`´]/g, '') // aeon's -> aeons (não vira o token "s")
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/ add on /g, ' addon ')
    .trim()
}

function stripEdgeNoise(segment: string): string {
  let s = segment
  for (let changed = true; changed; ) {
    changed = false
    for (const phrase of EDGE_NOISE) {
      if (s === phrase) return ''
      if (s.startsWith(`${phrase} `)) { s = s.slice(phrase.length + 1); changed = true }
      else if (s.endsWith(` ${phrase}`)) { s = s.slice(0, -(phrase.length + 1)); changed = true }
    }
  }
  return s
}

/** Normaliza para comparação. Nunca devolve vazio se o título original tiver conteúdo (ex.: "Devir"). */
export function normalizeTitle(title: string): string {
  const raw = title.slice(0, MAX_TITLE_LENGTH)
  const segments = raw.split(/\s[-–—|]\s|[()[\]]/).map(foldText).filter(Boolean)
  const kept = segments
    .map(stripEdgeNoise)
    .filter((s) => s && !SEGMENT_NOISE.includes(s))
  const best = kept.length > 0 ? kept.join(' ') : segments.join(' ') || foldText(raw)
  return best.replace(/\s+/g, ' ').trim()
}

export function analyzeTitle(title: string): TitleInfo {
  const hasPlus = /\s\+\s/.test(title.slice(0, MAX_TITLE_LENGTH)) // "Jogo base + Expansão" = kit
  const normalized = normalizeTitle(title)
  const tokens = new Set<string>()
  for (const raw of normalized.split(' ')) {
    const token = ORDINALS[raw] ?? raw
    if (token && !STOPWORDS.has(token)) tokens.add(token)
  }
  const markers = new Set([...tokens].filter((t) => VARIANT_MARKERS.has(t)))
  if (hasPlus) markers.add('kit')
  const stable = [...tokens].filter((t) => !VARIANT_MARKERS.has(t))
  return { normalized, tokens: new Set(stable), markers }
}

/** Há diferença de variante (expansão, kit, acessório...) entre os dois títulos? */
export function variantMismatch(a: TitleInfo, b: TitleInfo): boolean {
  if (a.markers.size !== b.markers.size) return true
  for (const m of a.markers) if (!b.markers.has(m)) return true
  return false
}

/** Jaccard sobre tokens do nome (sem marcadores de variante). Se as variantes diferem, limita a 0,5. */
export function similarity(a: TitleInfo, b: TitleInfo): number {
  if (a.tokens.size === 0 || b.tokens.size === 0) return 0
  let inter = 0
  for (const t of a.tokens) if (b.tokens.has(t)) inter++
  const score = inter / (a.tokens.size + b.tokens.size - inter)
  return variantMismatch(a, b) ? Math.min(score, 0.5) : score
}

export function titleSimilarity(a: string, b: string): number {
  return similarity(analyzeTitle(a), analyzeTitle(b))
}
