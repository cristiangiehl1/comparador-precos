import type { FastifyInstance } from 'fastify'
import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { z } from 'zod'
import { HttpError } from '../errors.ts'
import type { ReadModel } from '../read/queries.ts'
import { ErrorSchema, GameDetail, GameList, PriceHistory, Store } from '@comparador/api-contract'
import type { Clock } from '@comparador/shared'

const CACHE = 'public, max-age=60'

export function publicRoutes(read: ReadModel, clock: Clock) {
  return async (app: FastifyInstance): Promise<void> => {
    const r = app.withTypeProvider<ZodTypeProvider>()

    r.get('/v1/games', {
      schema: {
        tags: ['Jogos'],
        summary: 'Busca e lista jogos',
        description: 'Sem `q`, lista em ordem alfabética. Com `q`, ordena por relevância. Cada jogo traz o menor preço efetivo disponível.',
        querystring: z.object({
          q: z.string().trim().min(1).max(100).optional().describe('Texto da busca (nome do jogo)'),
          limit: z.coerce.number().int().min(1).max(50).default(20),
          offset: z.coerce.number().int().min(0).max(100_000).default(0),
        }),
        response: { 200: GameList, 400: ErrorSchema },
      },
      handler: async (req, reply) => {
        const { q, limit, offset } = req.query
        const { items, total } = await read.listGames(q, limit, offset)
        return reply.header('cache-control', CACHE).send({ items, page: { limit, offset, total } })
      },
    })

    r.get('/v1/games/:slug', {
      schema: {
        tags: ['Jogos'],
        summary: 'Jogo por slug, com as ofertas',
        description: 'Ofertas disponíveis primeiro, da mais barata para a mais cara (preço efetivo = menor entre "por" e Pix).',
        params: z.object({ slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(120) }),
        response: { 200: GameDetail, 400: ErrorSchema, 404: ErrorSchema },
      },
      handler: async (req, reply) => {
        const game = await read.gameBySlug(req.params.slug)
        if (!game) throw new HttpError(404, 'GAME_NOT_FOUND', 'Jogo não encontrado')
        return reply.header('cache-control', CACHE).send({ ...game, offers: await read.offersOf(game.id) })
      },
    })

    r.get('/v1/games/:slug/price-history', {
      schema: {
        tags: ['Jogos'],
        summary: 'Histórico de preço por loja',
        description: 'Só mudanças de preço ou de disponibilidade (não há ponto sem mudança).',
        params: z.object({ slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(120) }),
        querystring: z.object({ days: z.coerce.number().int().min(1).max(1825).default(365) }),
        response: { 200: PriceHistory, 400: ErrorSchema, 404: ErrorSchema },
      },
      handler: async (req, reply) => {
        const game = await read.gameBySlug(req.params.slug)
        if (!game) throw new HttpError(404, 'GAME_NOT_FOUND', 'Jogo não encontrado')
        const { days } = req.query
        const h = await read.history(game.id, days, clock.now())
        return reply.header('cache-control', CACHE).send({ slug: game.slug, days, truncated: h.truncated, series: h.series })
      },
    })

    r.get('/v1/stores', {
      schema: { tags: ['Lojas'], summary: 'Lojas com ofertas coletadas', response: { 200: z.object({ items: z.array(Store) }) } },
      handler: async (_req, reply) => reply.header('cache-control', CACHE).send({ items: await read.stores() }),
    })
  }
}
