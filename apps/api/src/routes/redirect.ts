import { OfferNotFoundForRedirectError, type ResolveOfferRedirect } from '@comparador/affiliate'
import { ErrorSchema } from '@comparador/api-contract'
import type { FastifyInstance } from 'fastify'
import type { ZodTypeProvider } from '@fastify/type-provider-zod'
import { z } from 'zod'
import { HttpError } from '../errors.ts'

/**
 * `GET /go/:offerId`: redireciona para a loja. O destino SEMPRE vem de uma oferta conhecida (id opaco -> URL guardada),
 * nunca de parâmetro do chamador: não há open redirect. Limite de taxa próprio, mais restrito.
 */
export function redirectRoutes(resolve: ResolveOfferRedirect, perMinute: number) {
  return async (app: FastifyInstance): Promise<void> => {
    app.withTypeProvider<ZodTypeProvider>().get('/go/:offerId', {
      config: { rateLimit: { max: perMinute, timeWindow: '1 minute' } },
      schema: {
        tags: ['Afiliação'],
        summary: 'Redireciona para a oferta na loja (pode conter link de afiliado)',
        description: 'Registra o clique de forma pseudonimizada (o IP não é guardado). O preço exibido nunca é alterado.',
        params: z.object({ offerId: z.string().regex(/^[a-f0-9]{24}$/) }),
        response: { 302: z.null(), 404: ErrorSchema, 400: ErrorSchema },
      },
      handler: async (req, reply) => {
        let destination: string
        try {
          destination = await resolve.execute({ offerId: req.params.offerId, ip: req.ip, userAgent: req.headers['user-agent'] })
        } catch (e) {
          if (e instanceof OfferNotFoundForRedirectError) throw new HttpError(404, 'OFFER_NOT_FOUND', 'Oferta não encontrada')
          throw e
        }
        return reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex, nofollow').redirect(destination, 302)
      },
    })
  }
}
