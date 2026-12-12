const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const date = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'America/Sao_Paulo' })

/** Centavos inteiros -> "R$ 1.234,56". Nunca usa float para guardar dinheiro; só para exibir. */
export function formatBRL(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new RangeError(`centavos inválidos: ${cents}`)
  return brl.format(cents / 100)
}

export function formatDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : date.format(d)
}

/** Desconto inteiro em % entre "de" e "por" (0 se não houver desconto). */
export function discountPercent(fromCents: number, toCents: number): number {
  if (fromCents <= 0 || toCents >= fromCents) return 0
  return Math.round(((fromCents - toCents) / fromCents) * 100)
}
