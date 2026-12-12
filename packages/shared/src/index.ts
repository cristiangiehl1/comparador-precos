export { Money, MAX_CENTS, type Currency } from './money.ts'
export { canonicalListingUrl } from './listing-url.ts'
export type { SqlExecutor, SqlResult } from './sql.ts'

/** Porta de relógio: o domínio nunca chama Date.now() direto. */
export interface Clock {
  now(): Date
}
