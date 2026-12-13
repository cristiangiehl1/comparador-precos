import type { ClickRepository, ResolveOfferRedirect } from '@comparador/affiliate'
import type { ProductRepository } from '@comparador/catalog'
import type { ReviewRepository } from '@comparador/matching'
import { ReviewNotPendingError } from '@comparador/matching'
import type { Clock, SqlExecutor } from '@comparador/shared'
import fastifyRateLimit from '@fastify/rate-limit'
import fastifySwagger from '@fastify/swagger'
import fastifySwaggerUi from '@fastify/swagger-ui'
import { hasZodFastifySchemaValidationErrors, isResponseSerializationError, jsonSchemaTransform, serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod'
import Fastify, { type FastifyInstance } from 'fastify'
import { HttpError } from './errors.ts'
import { ReadModel } from './read/queries.ts'
import { adminRoutes } from './routes/admin.ts'
import { publicRoutes } from './routes/public.ts'
import { redirectRoutes } from './routes/redirect.ts'

export interface AppDeps {
  db: SqlExecutor
  products: ProductRepository
  reviews: ReviewRepository
  /** Redirecionamento de afiliado e leitura dos cliques. */
  redirect: ResolveOfferRedirect
  clicks: Pick<ClickRepository, 'summary'>
  clock: Clock
  adminApiKey?: string | undefined
  /** Requisições por minuto por IP. */
  rateLimitPerMinute?: number
  /** Limite de `/go/:offerId` por IP por minuto. */
  redirectPerMinute?: number
  /** Proxies confiáveis (IP/CIDR) para o IP real via X-Forwarded-For. Sem isso, usa o IP do socket. */
  trustProxy?: string | undefined
  logger?: boolean | { level: string }
}

const body = (code: string, message: string, details?: unknown) => ({ error: { code, message, ...(details === undefined ? {} : { details }) } })

/** Monta a aplicação (sem abrir porta): as rotas só adaptam e validam; regra de negócio fica nos pacotes. */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 16 * 1024, ...(deps.trustProxy ? { trustProxy: deps.trustProxy } : {}) })
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)

  await app.register(fastifySwagger, {
    openapi: {
      info: { title: 'Comparador de Jogos de Tabuleiro', description: 'Leitura de jogos, ofertas e histórico de preço; revisão de vínculos.', version: '0.1.0' },
      tags: [{ name: 'Jogos' }, { name: 'Lojas' }, { name: 'Afiliação', description: 'Redirecionamento para as lojas (links podem ser de afiliado)' }, { name: 'Revisão', description: 'Rotas administrativas (header `x-api-key`)' }],
      components: { securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' } } },
    },
    transform: jsonSchemaTransform,
  })
  await app.register(fastifySwaggerUi, { routePrefix: '/docs' })
  await app.register(fastifyRateLimit, {
    max: deps.rateLimitPerMinute ?? 120,
    timeWindow: '1 minute',
    allowList: (req) => req.url === '/health',
    errorResponseBuilder: (_req, ctx) => Object.assign(new Error('Muitas requisições'), { statusCode: ctx.statusCode, code: 'RATE_LIMITED' }),
  })

  app.setNotFoundHandler((_req, reply) => reply.code(404).send(body('NOT_FOUND', 'Rota não encontrada')))
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send(body(err.code, err.message, err.details))
    if (err instanceof RangeError) return reply.code(400).send(body('INVALID_INPUT', 'Dados inválidos')) // entrada rejeitada pelo domínio (ex.: URL/loja inválidas)
    if (err instanceof ReviewNotPendingError) return reply.code(409).send(body('REVIEW_NOT_PENDING', err.message))
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send(body('VALIDATION_ERROR', 'Parâmetros inválidos', err.validation.map((v) => ({ path: v.instancePath, message: v.message }))))
    }
    const e = err as { statusCode?: number; code?: string; message?: string }
    if (e.statusCode === 429) return reply.code(429).send(body('RATE_LIMITED', 'Muitas requisições'))
    if (typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500) return reply.code(e.statusCode).send(body(e.code?.startsWith('FST_') ? (e.statusCode === 413 ? 'BODY_TOO_LARGE' : 'BAD_REQUEST') : (e.code ?? 'BAD_REQUEST'), e.message ?? 'Requisição inválida'))
    if (isResponseSerializationError(err)) req.log.error({ err }, 'resposta não casa com o schema')
    else req.log.error({ err }, 'erro inesperado')
    return reply.code(500).send(body('INTERNAL_ERROR', 'Erro interno')) // nunca devolve detalhe interno
  })

  const read = new ReadModel(deps.db)
  app.get('/health', { schema: { hide: true } }, async () => ({ status: 'ok' }))
  await app.register(publicRoutes(read, deps.clock))
  await app.register(redirectRoutes(deps.redirect, deps.redirectPerMinute ?? 30))
  await app.register(adminRoutes({ apiKey: deps.adminApiKey, products: deps.products, reviews: deps.reviews, clicks: deps.clicks, clock: deps.clock }))
  return app
}
