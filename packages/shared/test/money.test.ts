import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { Money } from '../src/money.ts'

describe('Money', () => {
  it('guarda centavos inteiros em BRL', () => {
    const m = Money.ofCents(2910)
    expect(m.cents).toBe(2910)
    expect(m.currency).toBe('BRL')
  })

  it('rejeita centavos não inteiros ou negativos', () => {
    expect(() => Money.ofCents(10.5)).toThrow()
    expect(() => Money.ofCents(-1)).toThrow()
  })

  it('converte decimal em string sem usar float', () => {
    expect(Money.fromDecimalString('2087.9').cents).toBe(208790)
    expect(Money.fromDecimalString('29.1').cents).toBe(2910)
    expect(Money.fromDecimalString('79.99').cents).toBe(7999)
    expect(Money.fromDecimalString('10').cents).toBe(1000)
    expect(Money.fromDecimalString('0.1').cents).toBe(10)
  })

  it('rejeita decimal inválido', () => {
    expect(() => Money.fromDecimalString('abc')).toThrow()
    expect(() => Money.fromDecimalString('1.234')).toThrow()
  })

  it('interpreta texto de preço em formato brasileiro', () => {
    expect(Money.parseBRL('R$ 2.199,99').cents).toBe(219999)
    expect(Money.parseBRL('R$ 29,10').cents).toBe(2910)
    expect(Money.parseBRL(' R$ 1.879,11 ').cents).toBe(187911)
    expect(Money.parseBRL('R$ 5').cents).toBe(500)
  })

  it('rejeita texto de preço inválido ou ambíguo (parser estrito)', () => {
    for (const bad of ['grátis', 'R$ 12.50', 'R$ 1,999', 'De R$ 100 por R$ 80', 'R$ 10x', 'R$ -5', '', '1.2.3,00']) {
      expect(() => Money.parseBRL(bad), bad).toThrow()
    }
  })

  it('rejeita valores acima do teto de sanidade e zeros à esquerda', () => {
    expect(() => Money.ofCents(10_000_000_01)).toThrow()
    expect(() => Money.fromDecimalString('00012')).toThrow()
  })

  it('é imutável em runtime', () => {
    const m = Money.ofCents(100)
    expect(() => { (m as { cents: number }).cents = 1 }).toThrow()
    expect(Money.min(Money.ofCents(5), Money.ofCents(3)).cents).toBe(3)
  })

  it('compara valores', () => {
    expect(Money.ofCents(100).equals(Money.ofCents(100))).toBe(true)
    expect(Money.ofCents(100).isGreaterThan(Money.ofCents(99))).toBe(true)
  })
})
