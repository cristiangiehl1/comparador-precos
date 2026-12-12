import { AlreadyExistsError, ConcurrencyError } from '../domain/errors.ts'

const MAX_ATTEMPTS = 8
const BASE_DELAY_MS = 5
const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Reexecuta a operação (releitura + reaplicação) quando outra execução ganhou a corrida.
 * Backoff exponencial com jitter evita que os concorrentes recolidam em lock-step.
 * Esgotadas as tentativas, o erro sobe: QUEM CHAMA (fila/worker) deve reentregar a mensagem.
 */
export async function withRetry<T>(op: () => Promise<T>, sleep: (ms: number) => Promise<void> = defaultSleep): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await op()
    } catch (e) {
      const retryable = e instanceof ConcurrencyError || e instanceof AlreadyExistsError
      if (!retryable || attempt >= MAX_ATTEMPTS) throw e
      await sleep(BASE_DELAY_MS * 2 ** (attempt - 1) * (0.5 + Math.random()))
    }
  }
}
