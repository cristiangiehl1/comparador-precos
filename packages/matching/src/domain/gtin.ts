/** Faixas de prefixo GS1 (em EAN-13) que NÃO identificam um produto de forma global. */
const NON_GLOBAL_PREFIX = /^(02|04|2\d\d|97[789]|99\d)/
const FAKE_RUNS = ['0123456789', '1234567890', '9876543210', '0987654321']

/** GTIN (EAN-8, UPC-A/12, EAN-13, GTIN-14) válido e de circulação global, normalizado para 14 dígitos. */
export class Gtin {
  readonly value: string
  private constructor(value: string) {
    this.value = value
  }

  static parse(raw: string | number | null | undefined): Gtin | null {
    if (raw === null || raw === undefined) return null
    let text = typeof raw === 'number' ? numberToDigits(raw) : String(raw)
    text = text.trim().replace(/\.0+$/, '') // "7908704602335.0" vindo de planilha/JSON number
    const digits = text.replace(/[\s-]/g, '')
    if (!/^\d+$/.test(digits) || ![8, 12, 13, 14].includes(digits.length)) return null
    if (new Set(digits).size <= 2) return null // 0000..., 1111..., 1212...: "sem código"
    if (FAKE_RUNS.some((run) => digits.includes(run))) return null
    if (!hasValidCheckDigit(digits)) return null
    const gtin14 = digits.padStart(14, '0')
    if (NON_GLOBAL_PREFIX.test(gtin14.slice(1))) return null // uso interno, ISBN/ISSN, cupom
    return new Gtin(gtin14)
  }

  equals(other: Gtin): boolean {
    return this.value === other.value
  }
}

/** Um `number` perdeu os zeros à esquerda: recompõe para o menor tamanho GTIN válido (UPC-A 041652000109 vira 41652000109). */
function numberToDigits(n: number): string {
  if (!Number.isSafeInteger(n) || n < 0) return ''
  const s = String(n)
  const target = [8, 12, 13, 14].find((len) => s.length <= len)
  return target ? s.padStart(target, '0') : s
}

/** Dígito verificador GS1: pesos 3,1,3,1... da direita para a esquerda (exceto o próprio dígito). */
function hasValidCheckDigit(digits: string): boolean {
  let sum = 0
  for (let i = digits.length - 2, weight = 3; i >= 0; i--, weight = weight === 3 ? 1 : 3) {
    sum += Number(digits[i]) * weight
  }
  return (10 - (sum % 10)) % 10 === Number(digits.at(-1))
}
