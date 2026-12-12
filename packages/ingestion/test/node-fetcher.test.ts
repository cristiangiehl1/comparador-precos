import { afterEach, describe, it, mock } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { nodeFetcher } from '../src/infra/node-fetcher.ts'
import { withThrottle } from '../src/infra/throttled-fetcher.ts'

const init = { userAgent: 'test', allowedHosts: ['www.loja.com', 'loja.com'] }
const res = (status: number, headers: Record<string, string> = {}, body = 'ok') => new Response(status >= 300 && status < 400 ? null : body, { status, headers })
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})
/** Troca o fetch global por uma fila de respostas (a última se repete se `loop`). */
function stubFetch(...responses: Response[]) {
  const queue = [...responses]
  const fn = mock.fn(async (..._a: Parameters<typeof fetch>) => {
    const r = queue.shift()
    if (!r) throw new Error('fetch sem resposta programada')
    return r
  })
  globalThis.fetch = fn as unknown as typeof fetch
  return fn
}

describe('nodeFetcher', () => {
  it('segue redirect para host permitido', async () => {
    const fetchMock = stubFetch(res(301, { location: 'https://www.loja.com/x' }), res(200))
    expect((await nodeFetcher('https://loja.com/x', init)).status).toBe(200)
    expect(fetchMock.mock.callCount()).toBe(2)
    expect(fetchMock.mock.calls[0]?.arguments[1]).toMatchObject({ redirect: 'manual' })
  })
  it('recusa redirect para outro host, para http e para IP interno', async () => {
    for (const location of ['https://evil.com/x', 'http://www.loja.com/x', 'https://127.0.0.1/x', 'https://www.loja.com@evil.com/x']) {
      stubFetch(res(302, { location }))
      await expect(nodeFetcher('https://www.loja.com/x', init), location).rejects.toThrow(/não permitido/i)
    }
  })
  it('limita saltos de redirect (loop)', async () => {
    globalThis.fetch = (async () => res(302, { location: 'https://www.loja.com/y' })) as unknown as typeof fetch
    await expect(nodeFetcher('https://www.loja.com/x', init)).rejects.toThrow(/redirects demais/i)
  })
  it('recusa URL de host não permitido já na origem', async () => {
    stubFetch()
    await expect(nodeFetcher('https://evil.com/x', init)).rejects.toThrow(/não permitido/i)
  })
  it('recusa corpo acima do limite (content-length e stream)', async () => {
    stubFetch(res(200, { 'content-length': String(20 * 1024 * 1024) }))
    await expect(nodeFetcher('https://www.loja.com/x', init)).rejects.toThrow(/limite/i)
    const big = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(4 * 1024 * 1024)) } })
    stubFetch(new Response(big, { status: 200 }))
    await expect(nodeFetcher('https://www.loja.com/x', init)).rejects.toThrow(/limite/i)
  })
})

describe('withThrottle', () => {
  it('serializa chamadas ao mesmo host respeitando o intervalo mínimo', async () => {
    const sleeps: number[] = []
    const starts: number[] = []
    const inner = mock.fn(async () => { starts.push(Date.now()); return { status: 200, body: new Uint8Array() } })
    const throttled = withThrottle(inner, 50, async (ms) => { sleeps.push(ms); await new Promise((r) => setTimeout(r, ms)) })
    await Promise.all([throttled('https://www.loja.com/a', init), throttled('https://www.loja.com/b', init), throttled('https://www.loja.com/c', init)])
    expect(inner.mock.callCount()).toBe(3)
    expect(sleeps.length).toBeGreaterThanOrEqual(2)
    expect(starts[2]! - starts[0]!).toBeGreaterThanOrEqual(90)
  })
  it('um erro numa chamada não trava as seguintes', async () => {
    let calls = 0
    const inner = async () => {
      if (calls++ === 0) throw new Error('x')
      return { status: 200, body: new Uint8Array() }
    }
    const throttled = withThrottle(inner, 0)
    await expect(throttled('https://www.loja.com/a', init)).rejects.toThrow('x')
    await expect(throttled('https://www.loja.com/b', init)).resolves.toMatchObject({ status: 200 })
  })
})
