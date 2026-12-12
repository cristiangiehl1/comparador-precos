import type { Clock } from '@comparador/shared'
import { assertValidDate, InvalidObservationError } from '../domain/observation.ts'

/** Tolerância de relógio entre coletor e servidor. Além disso a data é rejeitada (travaria o anúncio). */
export const MAX_FUTURE_SKEW_MS = 5 * 60_000

/**
 * Valida a data e a limita ao "agora": uma leitura com relógio levemente adiantado não pode avançar o
 * relógio de ordenação do agregado e fazer as leituras reais seguintes parecerem atrasadas.
 */
export function clampToNow(d: Date, clock: Clock, label: string): Date {
  assertValidDate(d, label)
  const now = clock.now()
  if (d.getTime() > now.getTime() + MAX_FUTURE_SKEW_MS) throw new InvalidObservationError(`${label} no futuro: ${d.toISOString()}`)
  return d.getTime() > now.getTime() ? new Date(now.getTime()) : d
}
