/** Contrato da API: schemas zod compartilhados pela API (validação/OpenAPI) e pelo front (validação das respostas). */
import { z } from 'zod'

/** Erro padronizado de toda a API. */
export const ErrorSchema = z.object({
  error: z.object({
    code: z.string().describe('Código estável para tratar no cliente'),
    message: z.string(),
    details: z.unknown().optional(),
  }),
})

export const GameKind = z.enum(['BASE', 'EXPANSION'])

const cents = z.number().int().nonnegative().describe('Valor em centavos de real')

export const GameSummary = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  kind: GameKind,
  /** Menor preço efetivo entre as ofertas disponíveis; nulo se não há oferta disponível. */
  bestPriceCents: cents.nullable(),
  availableOffers: z.number().int().nonnegative(),
})

export const Page = z.object({
  limit: z.number().int(),
  offset: z.number().int(),
  total: z.number().int().nonnegative(),
})

export const GameList = z.object({ items: z.array(GameSummary), page: Page })

export const Offer = z.object({
  /** Id público e opaco da oferta; o link para a loja é sempre `/go/{offerId}` (nunca a URL da loja direto). */
  offerId: z.string().regex(/^[a-f0-9]{24}$/),
  storeId: z.string(),
  url: z.string(),
  available: z.boolean(),
  priceFromCents: cents,
  priceToCents: cents,
  pixPriceCents: cents.nullable(),
  /** min(preço "por", Pix): é por ele que as ofertas são ordenadas. */
  effectivePriceCents: cents,
  lowestEffectivePriceCents: cents.nullable().describe('Menor preço efetivo já observado'),
  observedAt: z.string().describe('ISO 8601'),
})

export const GameDetail = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  kind: GameKind,
  gtins: z.array(z.string()),
  offers: z.array(Offer),
})

export const PricePoint = z.object({
  at: z.string().describe('ISO 8601'),
  available: z.boolean(),
  priceToCents: cents,
  pixPriceCents: cents.nullable(),
  effectivePriceCents: cents,
})

export const PriceHistory = z.object({
  slug: z.string(),
  days: z.number().int(),
  /** true se alguma loja teve mais pontos que o limite por oferta (só os mais recentes são devolvidos). */
  truncated: z.boolean(),
  series: z.array(z.object({ storeId: z.string(), url: z.string(), points: z.array(PricePoint) })),
})

export const Store = z.object({
  id: z.string(),
  name: z.string(),
  offers: z.number().int().nonnegative(),
  availableOffers: z.number().int().nonnegative(),
  matchedOffers: z.number().int().nonnegative(),
})

export const ReviewItem = z.object({
  storeId: z.string(),
  url: z.string(),
  title: z.string(),
  kind: z.enum(['needs_review', 'unmatched']),
  reason: z.string(),
  candidates: z.array(z.object({ productId: z.string(), score: z.number().nullable() })),
})

const StoreId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
/** Só http(s), sem credenciais: o que a canonicalização de URL aceita. */
const ListingUrl = z.url({ protocol: /^https?$/ }).max(2048).refine((u) => { const x = new URL(u); return !x.username && !x.password }, 'URL com credenciais não é aceita')

export const ReviewDecision = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), storeId: StoreId, url: ListingUrl, productId: z.string().min(1), decidedBy: z.string().min(1).max(100) }),
  z.object({ action: z.literal('reject'), storeId: StoreId, url: ListingUrl, decidedBy: z.string().min(1).max(100) }),
])

export const ClickSummary = z.object({
  days: z.number().int(),
  byStore: z.array(z.object({ storeId: z.string(), clicks: z.number().int(), uniques: z.number().int().describe('IPs pseudonimizados distintos (por dia)') })),
  topProducts: z.array(z.object({ productId: z.string(), clicks: z.number().int() })),
})

export type GameListResponse = z.infer<typeof GameList>
export type GameSummaryResponse = z.infer<typeof GameSummary>
export type GameDetailResponse = z.infer<typeof GameDetail>
export type OfferResponse = z.infer<typeof Offer>
export type PriceHistoryResponse = z.infer<typeof PriceHistory>
export type StoreResponse = z.infer<typeof Store>
