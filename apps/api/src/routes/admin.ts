import { createHash, timingSafeEqual } from 'node:crypto'
import type { ProductRepository } from '@comparador/catalog'
import type { ReviewRepository } from '@comparador/matching'
import type { Clock } from '@comparador/shared'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { z } from 'zod'
import { HttpError } from '../errors.ts'
import type { ClickRepository } from '@comparador/affiliate'
import { ClickSummary, ErrorSchema, ReviewDecision, ReviewItem } from '@comparador/api-contract'

const digest = (s: string): Buffer => createHash('sha256').update(s).digest()

export interface AdminDeps {
  /** Sem chave configurada, as rotas administrativas ficam desativadas (503). */
  apiKey: string | undefined
  products: Pick<ProductRepository, 'findById'>
  reviews: ReviewRepository
  clicks: Pick<ClickRepository, 'summary'>
  clock: Clock
}

export function adminRoutes(deps: AdminDeps) {
  const expected = deps.apiKey ? digest(deps.apiKey) : null
  return async (app: FastifyInstance): Promise<void> => {
    app.addHook('onRequest', async (req: FastifyRequest, reply) => {
      reply.header('cache-control', 'no-store')
      if (!expected) throw new HttpError(503, 'ADMIN_DISABLED', 'Rotas administrativas desativadas (ADMIN_API_KEY não configurada)')
      const given = req.headers['x-api-key']
      // compara digests (tamanho fixo): sem vazar tamanho nem tempo
      if (typeof given !== 'string' || !timingSafeEqual(digest(given), expected)) throw new HttpError(401, 'UNAUTHORIZED', 'Chave de API ausente ou inválida')
    })
    const r = app.withTypeProvider<ZodTypeProvider>()
    const security = [{ apiKey: [] as string[] }]

    r.get('/v1/admin/reviews', {
      schema: {
        tags: ['Revisão'],
        summary: 'Anúncios aguardando decisão humana',
        security,
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }),
        response: { 200: z.object({ items: z.array(ReviewItem) }), 401: ErrorSchema, 503: ErrorSchema },
      },
      handler: async (req) => {
        const items = await deps.reviews.pending(req.query.limit)
        return {
          items: items.map((i) => ({
            storeId: i.storeId, url: i.url, title: i.title, kind: i.result.kind, reason: i.result.reason,
            candidates: i.result.kind === 'needs_review' ? i.result.candidates : [],
          })),
        }
      },
    })

    r.get('/v1/admin/clicks', {
      schema: {
        tags: ['Afiliação'],
        summary: 'Cliques nos links de loja (pseudonimizados)',
        security,
        querystring: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
        response: { 200: ClickSummary, 401: ErrorSchema, 503: ErrorSchema },
      },
      handler: async (req) => {
        const { days } = req.query
        return { days, ...(await deps.clicks.summary(new Date(deps.clock.now().getTime() - days * 86_400_000))) }
      },
    })

    r.post('/v1/admin/reviews/decision', {
      schema: {
        tags: ['Revisão'],
        summary: 'Aprova (com o jogo escolhido) ou rejeita um anúncio',
        description: 'Aprovar grava o mapeamento manual; o worker aplica na oferta no próximo ciclo (com `override`).',
        security,
        body: ReviewDecision,
        response: { 204: z.null(), 401: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema, 422: ErrorSchema, 503: ErrorSchema },
      },
      handler: async (req, reply) => {
        const b = req.body
        const at = deps.clock.now()
        if (b.action === 'approve') {
          if (!(await deps.products.findById(b.productId))) throw new HttpError(422, 'PRODUCT_NOT_FOUND', 'O jogo escolhido não existe no catálogo')
          await deps.reviews.approve(b.storeId, b.url, b.productId, b.decidedBy, at)
        } else {
          await deps.reviews.reject(b.storeId, b.url, b.decidedBy, at)
        }
        return reply.code(204).send(null)
      },
    })
  }
}
