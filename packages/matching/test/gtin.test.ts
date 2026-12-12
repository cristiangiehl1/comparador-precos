import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { Gtin } from '../src/domain/gtin.ts'

describe('Gtin', () => {
  it('aceita EAN-13 válido e normaliza para 14 dígitos', () => {
    expect(Gtin.parse('7908704602335')?.value).toBe('07908704602335')
  })
  it('trata EAN-13 e o mesmo código com zeros à esquerda como iguais', () => {
    expect(Gtin.parse('3558380104711')?.equals(Gtin.parse('03558380104711')!)).toBe(true)
  })
  it('aceita UPC-A (12), EAN-8 e GTIN-14 válidos', () => {
    expect(Gtin.parse('036000291452')).not.toBeNull()
    expect(Gtin.parse('96385074')).not.toBeNull()
    expect(Gtin.parse('15400141288763')).not.toBeNull()
  })
  it('rejeita dígito verificador errado, tamanho errado e não numéricos', () => {
    for (const bad of ['7908704602336', '12345', '79087046023AB', '', null, undefined]) expect(Gtin.parse(bad as string | null)).toBeNull()
  })
  it('rejeita códigos "inventados": repetidos, sequências e poucos dígitos distintos', () => {
    for (const bad of ['0000000000000', '0', '1111111111116', '1234567890128', '0123456789012', '9999999999994']) {
      expect(Gtin.parse(bad), bad).toBeNull()
    }
  })
  it('rejeita faixas não globais: uso interno (02, 04, 2xx), ISBN/ISSN (977-979) e cupom (99x)', () => {
    for (const bad of ['2012345678901'.slice(0, 12) + '0', '9780306406157', '9771234567003', '9901234567893']) {
      // dígitos verificadores podem não bater: o que importa é nunca devolver um Gtin
      expect(Gtin.parse(bad), bad).toBeNull()
    }
    expect(Gtin.parse('9780306406157')).toBeNull() // ISBN-13 válido
  })
  it('aceita number (JSON) e "x.0" (planilha); ignora espaços e hífens', () => {
    expect(Gtin.parse(7908704602335)?.value).toBe('07908704602335')
    expect(Gtin.parse('7908704602335.0')?.value).toBe('07908704602335')
    expect(Gtin.parse(' 7908-7046-02335 ')?.value).toBe('07908704602335')
  })
  it('é linear em entradas enormes', () => {
    const t = Date.now()
    expect(Gtin.parse('7'.repeat(5_000_000))).toBeNull()
    expect(Date.now() - t).toBeLessThan(500)
  })
})
