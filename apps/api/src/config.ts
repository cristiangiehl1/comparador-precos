import { z } from 'zod'

const schema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PORT: z.coerce.number().int().min(1).max(65535).default(3333),
  /** Em desenvolvimento só localhost; para expor, defina HOST explicitamente. */
  HOST: z.string().min(1).default('127.0.0.1'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Habilita as rotas administrativas (header x-api-key). Mínimo de 16 caracteres. */
  ADMIN_API_KEY: z.string().min(16).optional(),
  /** Segredo do HMAC dos IPs dos cliques (mín. 16). Sem ele, usa um aleatório por processo (cliques únicos não somam entre reinícios). */
  CLICK_HASH_SECRET: z.string().min(16).optional(),
  /** Parâmetros de afiliado por loja (JSON). Ver affiliate-config.ts. */
  AFFILIATE_PARAMS: z.string().max(4000).optional(),
  /** Proxies confiáveis para `X-Forwarded-For` (IP/CIDR, separados por vírgula), ex.: o Next em 127.0.0.1. */
  TRUST_PROXY: z.string().optional(),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).default(120),
})

export type ApiConfig = z.infer<typeof schema>

/** Valida o ambiente; a mensagem de erro não ecoa os valores (podem ter senha ou chave). */
export function loadConfig(env: Record<string, string | undefined>): ApiConfig {
  const r = schema.safeParse(env)
  if (!r.success) throw new Error(`Configuração inválida:\n${z.prettifyError(r.error)}`)
  return r.data
}
