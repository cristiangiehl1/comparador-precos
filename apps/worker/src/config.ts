import { z } from 'zod'

const schema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Intervalo entre ciclos de coleta. */
  CRAWL_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(86_400).default(30),
  /** Alvos reservados por ciclo. */
  CRAWL_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
  /** Intervalo entre sincronizações da descoberta (sitemap). */
  DISCOVERY_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(10_080).default(360),
  /** Espaçamento mínimo entre requisições ao mesmo site. */
  STORE_MIN_INTERVAL_MS: z.coerce.number().int().min(250).default(1000),
  /** Dias que eventos publicados do outbox são mantidos. */
  RETENTION_OUTBOX_DAYS: z.coerce.number().int().min(1).max(3650).default(14),
  /** Dias que cliques de afiliado (pseudonimizados) são mantidos. */
  RETENTION_CLICKS_DAYS: z.coerce.number().int().min(1).max(3650).default(400),
  /** Orçamento de tempo de um ciclo (precisa ser menor que o lease de 10 min). */
  CRAWL_MAX_CYCLE_SECONDS: z.coerce.number().int().min(10).max(540).default(480),
})

export type WorkerConfig = z.infer<typeof schema>

/** Valida o ambiente. Em caso de erro, lança uma mensagem legível (sem ecoar valores, que podem ter senha). */
export function loadConfig(env: Record<string, string | undefined>): WorkerConfig {
  const result = schema.safeParse(env)
  if (!result.success) throw new Error(`Configuração inválida:\n${z.prettifyError(result.error)}`)
  return result.data
}
