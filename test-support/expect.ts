/**
 * Camada fina de asserções sobre `node:assert` (só Node, nenhuma dependência de teste).
 * Cobre apenas os matchers usados nesta suíte, com a semântica do `expect` mais comum:
 * toEqual ignora propriedades `undefined`; toMatchObject compara subconjunto.
 */
import assert from 'node:assert/strict'
import { isDeepStrictEqual, inspect } from 'node:util'

const ASYMMETRIC = Symbol('asymmetric')
interface Asymmetric { [ASYMMETRIC]: (actual: unknown) => boolean }
const isAsym = (v: unknown): v is Asymmetric => typeof v === 'object' && v !== null && ASYMMETRIC in v

/** Igualdade estrutural: ignora chaves com valor `undefined`; aceita coringas (`arrayContaining`). */
function looseEqual(a: unknown, b: unknown): boolean {
  if (isAsym(b)) return b[ASYMMETRIC](a)
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => looseEqual(x, b[i]))
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined)
    const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined)
    return ka.length === kb.length && kb.every((k) => looseEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  }
  return isDeepStrictEqual(a, b)
}

function subset(actual: unknown, expected: unknown): boolean {
  if (isAsym(expected)) return expected[ASYMMETRIC](actual)
  if (expected instanceof Date && actual instanceof Date) return expected.getTime() === actual.getTime()
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => subset(actual[i], e))
  if (typeof expected === 'object' && expected !== null) {
    if (typeof actual !== 'object' || actual === null) return false
    return Object.entries(expected).every(([k, v]) => subset((actual as Record<string, unknown>)[k], v))
  }
  return isDeepStrictEqual(actual, expected)
}

function matchesError(err: unknown, expected?: string | RegExp | (new (...a: never[]) => Error)): void {
  if (expected === undefined) return
  if (typeof expected === 'function') {
    assert.ok(err instanceof expected, `esperado erro ${expected.name}, veio ${inspect(err)}`)
    return
  }
  const msg = err instanceof Error ? err.message : String(err)
  if (typeof expected === 'string') assert.ok(msg.includes(expected), `mensagem "${msg}" não contém "${expected}"`)
  else assert.match(msg, expected)
}

interface Matchers {
  toBe(v: unknown): void
  toEqual(v: unknown): void
  toStrictEqual(v: unknown): void
  toMatchObject(v: object): void
  toContain(v: unknown): void
  toHaveLength(n: number): void
  toBeNull(): void
  toBeUndefined(): void
  toBeDefined(): void
  toBeTruthy(): void
  toBeFalsy(): void
  toBeGreaterThan(n: number | bigint): void
  toBeGreaterThanOrEqual(n: number | bigint): void
  toBeLessThan(n: number | bigint): void
  toBeLessThanOrEqual(n: number | bigint): void
  toMatch(r: RegExp | string): void
  toBeInstanceOf(c: abstract new (...a: never[]) => unknown): void
  toThrow(expected?: string | RegExp | (new (...a: never[]) => Error)): void
}
type AsyncMatchers = { [K in keyof Matchers]: (...a: Parameters<Matchers[K]>) => Promise<void> }
export interface Expectation extends Matchers {
  not: Matchers
  rejects: AsyncMatchers
  resolves: AsyncMatchers
}

function build(actual: unknown, negate: boolean): Matchers {
  const check = (ok: boolean, msg: string): void => {
    if (negate ? ok : !ok) assert.fail(`${negate ? 'não ' : ''}${msg}`)
  }
  const num = (v: unknown): number | bigint => v as number | bigint
  return {
    toBe: (v) => check(Object.is(actual, v), `esperado ${inspect(v)}, veio ${inspect(actual)}`),
    toEqual: (v) => check(looseEqual(actual, v), `esperado ${inspect(v, { depth: 6 })}\n   veio ${inspect(actual, { depth: 6 })}`),
    toStrictEqual: (v) => check(isDeepStrictEqual(actual, v), `esperado ${inspect(v, { depth: 6 })}\n   veio ${inspect(actual, { depth: 6 })}`),
    toMatchObject: (v) => check(subset(actual, v), `esperado conter ${inspect(v, { depth: 6 })}\n   veio ${inspect(actual, { depth: 6 })}`),
    toContain: (v) =>
      check(typeof actual === 'string' ? actual.includes(String(v)) : Array.isArray(actual) && actual.some((x) => isDeepStrictEqual(x, v)), `esperado conter ${inspect(v)} em ${inspect(actual)}`),
    toHaveLength: (n) => check((actual as { length: number }).length === n, `esperado tamanho ${n}, veio ${(actual as { length: number }).length}`),
    toBeNull: () => check(actual === null, `esperado null, veio ${inspect(actual)}`),
    toBeUndefined: () => check(actual === undefined, `esperado undefined, veio ${inspect(actual)}`),
    toBeDefined: () => check(actual !== undefined, 'esperado definido'),
    toBeTruthy: () => check(Boolean(actual), `esperado truthy, veio ${inspect(actual)}`),
    toBeFalsy: () => check(!actual, `esperado falsy, veio ${inspect(actual)}`),
    toBeGreaterThan: (n) => check(num(actual) > n, `esperado ${inspect(actual)} > ${n}`),
    toBeGreaterThanOrEqual: (n) => check(num(actual) >= n, `esperado ${inspect(actual)} >= ${n}`),
    toBeLessThan: (n) => check(num(actual) < n, `esperado ${inspect(actual)} < ${n}`),
    toBeLessThanOrEqual: (n) => check(num(actual) <= n, `esperado ${inspect(actual)} <= ${n}`),
    toMatch: (r) => check(typeof r === 'string' ? String(actual).includes(r) : r.test(String(actual)), `esperado ${inspect(actual)} casar com ${String(r)}`),
    toBeInstanceOf: (c) => check(actual instanceof c, `esperado instância de ${c.name}, veio ${inspect(actual)}`),
    toThrow: (expected) => {
      let thrown: unknown
      let did = false
      try {
        ;(actual as () => unknown)()
      } catch (e) {
        did = true
        thrown = e
      }
      if (negate) return assert.ok(!did, `não esperava erro, veio ${inspect(thrown)}`)
      assert.ok(did, 'esperava que lançasse')
      matchesError(thrown, expected)
    },
  }
}

function settled(actual: unknown, mode: 'rejects' | 'resolves'): AsyncMatchers {
  return new Proxy({} as AsyncMatchers, {
    get: (_t, name: string) => async (...args: unknown[]) => {
      const p = typeof actual === 'function' ? (actual as () => Promise<unknown>)() : (actual as Promise<unknown>)
      if (mode === 'rejects') {
        let err: unknown
        let rejected = false
        try {
          await p
        } catch (e) {
          rejected = true
          err = e
        }
        assert.ok(rejected, 'esperava que a promise rejeitasse')
        if (name === 'toThrow') return matchesError(err, args[0] as never)
        const m = build(err, false) as unknown as Record<string, (...a: unknown[]) => void>
        return m[name]!(...args)
      }
      const value = await p
      const m = build(value, false) as unknown as Record<string, (...a: unknown[]) => void>
      return m[name]!(...args)
    },
  })
}

export function expect(actual: unknown, _contexto?: string): Expectation {
  return Object.assign(build(actual, false), { not: build(actual, true), rejects: settled(actual, 'rejects'), resolves: settled(actual, 'resolves') })
}
expect.arrayContaining = (items: unknown[]): Asymmetric => ({
  [ASYMMETRIC]: (actual) => Array.isArray(actual) && items.every((i) => actual.some((a) => looseEqual(a, i))),
})
