import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { buildPolicies } from '../src/affiliate-config.ts'

describe('buildPolicies', () => {
  it('sem configuração: só os hosts padrão, sem parâmetros', () => {
    expect(buildPolicies(undefined)).toEqual([{ storeId: 'mecadosjogos', allowedHosts: ['mecadosjogos.com.br', 'www.mecadosjogos.com.br'], params: {} }])
  })
  it('aplica parâmetros por loja', () => {
    expect(buildPolicies('{"mecadosjogos":{"params":{"utm_source":"comparador"}}}')[0]!.params).toEqual({ utm_source: 'comparador' })
  })
  it('recusa JSON inválido, formato errado e loja desconhecida (lista fechada)', () => {
    expect(() => buildPolicies('{')).toThrow(/JSON/)
    expect(() => buildPolicies('{"mecadosjogos":{"params":{"a":1}}}')).toThrow(/inválido/)
    expect(() => buildPolicies('{"outra":{"params":{}}}')).toThrow(/desconhecida/)
    expect(() => buildPolicies('{"mecadosjogos":{"params":{},"hosts":["evil.com"]}}')).toThrow(/inválido/)
  })
})
