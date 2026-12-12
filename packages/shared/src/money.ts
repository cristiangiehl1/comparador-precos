export type Currency = 'BRL'

/** Teto de sanidade: R$ 10 milhões. Acima disso é quase certamente erro de parse. */
export const MAX_CENTS = 10_000_000_00

/** Valor monetário imutável em centavos inteiros. Nunca usa float. */
export class Money {
  readonly cents: number
  readonly currency: Currency
  private constructor(cents: number, currency: Currency) {
    this.cents = cents
    this.currency = currency
    Object.freeze(this)
  }

  static ofCents(cents: number, currency: Currency = 'BRL'): Money {
    if (!Number.isSafeInteger(cents) || cents < 0 || cents > MAX_CENTS) {
      throw new RangeError(`Centavos inválidos: ${cents}`)
    }
    return new Money(cents, currency)
  }

  /** "2087.9" -> 208790. Aceita no máximo 2 casas decimais e sem zeros à esquerda. */
  static fromDecimalString(value: string): Money {
    const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(value.trim())
    if (!match) throw new RangeError(`Decimal inválido: "${value}"`)
    const [, whole = '0', fraction = ''] = match
    return Money.ofCents(Number(whole) * 100 + Number(fraction.padEnd(2, '0')))
  }

  /** Texto de preço em formato brasileiro, estrito: "R$ 2.199,99", "29,10", "R$ 5". Qualquer sobra de texto é erro. */
  static parseBRL(text: string): Money {
    const match = /^\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{2}))?\s*$/.exec(text.replace(/\u00a0/g, ' '))
    if (!match) throw new RangeError(`Preço inválido: "${text}"`)
    const whole = (match[1] ?? '0').replace(/\./g, '')
    return Money.fromDecimalString(match[2] ? `${whole}.${match[2]}` : whole)
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.cents === other.cents
  }

  isGreaterThan(other: Money): boolean {
    this.assertSameCurrency(other)
    return this.cents > other.cents
  }

  static min(a: Money, b: Money): Money {
    return b.isGreaterThan(a) ? a : b
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) throw new RangeError('Moedas diferentes')
  }
}
