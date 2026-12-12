import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { itEach } from '../../../test-support/each.ts'
import { canonicalListingUrl } from '../src/listing-url.ts'

describe('canonicalListingUrl', () => {
  const base = 'https://loja.com/jogo-p1'
  itEach([
    ['http://loja.com/jogo-p1'],
    ['https://www.loja.com/jogo-p1'],
    ['https://LOJA.com/jogo-p1/'],
    ['https://loja.com/jogo-p1#topo'],
    ['https://loja.com/jogo-p1?utm_source=a&gclid=1&fbclid=2'],
  ])('%s -> canônica', (u) => expect(canonicalListingUrl(u)).toBe(base))

  it('ordena a query e preserva parâmetros que identificam o produto', () => {
    expect(canonicalListingUrl('https://loja.com/p?b=2&a=1')).toBe(canonicalListingUrl('https://loja.com/p?a=1&b=2'))
    expect(canonicalListingUrl('https://loja.com/p?id=7&utm_medium=x')).toBe('https://loja.com/p?id=7')
  })

  it('é idempotente', () => {
    const once = canonicalListingUrl('http://www.loja.com/p/?utm_a=1&z=1&a=2')
    expect(canonicalListingUrl(once)).toBe(once)
  })

  it('mantém o path case-sensitive e rejeita credenciais e protocolos estranhos', () => {
    expect(canonicalListingUrl('https://loja.com/Jogo')).not.toBe(canonicalListingUrl('https://loja.com/jogo'))
    expect(() => canonicalListingUrl('https://user:pw@loja.com/x')).toThrow()
    expect(() => canonicalListingUrl('ftp://loja.com/x')).toThrow()
    expect(() => canonicalListingUrl('javascript:alert(1)')).toThrow()
  })
})
