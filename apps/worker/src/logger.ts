import pino from 'pino'
import type { Logger } from './run-crawl-cycle.ts'

/** Logger JSON (pino). Credenciais em campos conhecidos são censuradas; erros saem serializados em `err`. */
export function createLogger(level: string): Logger & { flush(): void } {
  const base = pino({
    level,
    redact: { paths: ['*.password', '*.token', '*.authorization', 'DATABASE_URL', '*.DATABASE_URL', '**.password', '**.connectionString', '**.DATABASE_URL'], censor: '[Redacted]' },
  })
  return {
    info: (msg, meta) => base.info(meta ?? {}, msg),
    warn: (msg, meta) => base.warn(meta ?? {}, msg),
    error: (msg, meta) => base.error(meta ?? {}, msg),
    flush: () => base.flush(),
  }
}
