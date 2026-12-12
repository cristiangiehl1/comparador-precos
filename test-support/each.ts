import { describe, it } from 'node:test'
import { format } from 'node:util'

// `| [unknown]` faz o TypeScript inferir tuplas (e não arrays homogêneos) nos casos.
/** Equivalente a `it.each(casos)(titulo, fn)`; `%s`/`%j`/`%d` no título como em util.format. */
export const itEach =
  <T extends unknown[] | [unknown]>(cases: readonly T[]) =>
  (title: string, fn: (...a: T) => unknown): void => {
    for (const c of cases) it(format(title, ...c), async () => void (await fn(...c)))
  }

export const describeEach =
  <T extends unknown[] | [unknown]>(cases: readonly T[]) =>
  (title: string, fn: (...a: T) => void): void => {
    for (const c of cases) describe(format(title, ...c), () => fn(...c))
  }
