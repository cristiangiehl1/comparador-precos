import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { itEach } from '../../../test-support/each.ts'
import { RobotsRules, robotsAllows } from '../src/infra/mecadosjogos/robots.ts'
import { assertProductUrl } from '../src/infra/mecadosjogos/product-url.ts'

const allowed = (path: string) => robotsAllows(new URL(`https://www.mecadosjogos.com.br${path}`))

describe('RobotsRules (RFC 9309)', () => {
  it('a regra mais longa vence e Allow ganha o empate', () => {
    const r = RobotsRules.parse('Disallow: /a\nAllow: /a/b\nDisallow: /a/b/c')
    expect(r.isAllowed('/a/x')).toBe(false)
    expect(r.isAllowed('/a/b')).toBe(true)
    expect(r.isAllowed('/a/b/c')).toBe(false)
    expect(RobotsRules.parse('Disallow: /x\nAllow: /x').isAllowed('/x')).toBe(true)
  })
  it('suporta * e $ e ignora Disallow vazio', () => {
    const r = RobotsRules.parse('Disallow: /*.pdf$\nDisallow:')
    expect(r.isAllowed('/a/b.pdf')).toBe(false)
    expect(r.isAllowed('/a/b.pdf?x=1')).toBe(true)
    expect(r.isAllowed('/qualquer')).toBe(true)
  })
})

describe('robots da Meca dos Jogos', () => {
  it('bloqueia carrinho, checkout, login e afins, também com caixa diferente, // e percent-encoding', () => {
    for (const p of ['/cart', '/cart/', '/cart?x=1', '/Cart', '/CHECKOUT', '/WP-admin', '//cart', '/%63art', '/%77p-login.php', '/./cart', '/goto/login', '/minha-conta/pedidos/']) {
      expect(allowed(p), p).toBe(false)
    }
  })
  it('bloqueia filtros de listagem em qualquer caixa/encoding da chave', () => {
    for (const q of ['?sort=price', '?Sort=price', '?x=1&Limit=5', '?%73ort=1', '?a=1&price_min=3']) expect(allowed(`/board-games/${q}`), q).toBe(false)
  })
  it('NÃO bloqueia produtos cujo slug começa como uma regra exata (/cart$, /admin$...)', () => {
    for (const p of ['/cartas-p1', '/administrador-p2', '/loginx-p1'.replace('login', 'logon'), '/cart-wars-p9']) expect(allowed(p), p).toBe(true)
  })
  it('permite páginas de produto comuns', () => {
    expect(allowed('/cuco-cuco-p918')).toBe(true)
  })
})

describe('assertProductUrl', () => {
  itEach([
    ['http://www.mecadosjogos.com.br/a-p1', /https/i],
    ['https://www.mecadosjogos.com.br:8443/a-p1', /porta/i],
    ['https://u:p@www.mecadosjogos.com.br/a-p1', /credenciais/i],
    ['https://www.mecadosjogos.com.br@evil.com/a-p1', /domínio/i],
    ['https://www.mecadosjogos.com.br./a-p1', /domínio/i],
    ['https://www.mecadosjogos.com.br/quem-somos', /produto/i],
    ['https://www.mecadosjogos.com.br//cart', /robots/i],
    ['não é url', /inválida/i],
  ])('rejeita %s', (url, msg) => {
    expect(() => assertProductUrl(url)).toThrow(msg)
  })
  it('normaliza: remove query/fragmento/barra final e aceita o host sem www', () => {
    expect(assertProductUrl('https://mecadosjogos.com.br/a-p1/?utm_source=x#t').fetchUrl).toBe('https://www.mecadosjogos.com.br/a-p1')
  })
})
