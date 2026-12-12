import type { Logger } from './run-crawl-cycle.ts'

interface Job { name: string; intervalMs: number; task: () => Promise<unknown> }

/**
 * Executa tarefas periódicas SEM sobreposição (a próxima só é agendada quando a atual termina) e sem deixar um
 * erro derrubar o processo. `stop()` espera as tarefas em andamento. Vários processos podem rodar o mesmo job:
 * a segurança vem dos leases do banco, não deste agendador.
 */
export class Scheduler {
  private readonly log: Logger
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly running = new Map<string, Promise<void>>()
  private stopped = false

  constructor(log: Logger) {
    this.log = log
  }

  every(job: Job, opts: { immediately?: boolean } = {}): void {
    const schedule = (delay: number): void => {
      if (this.stopped) return
      const t = setTimeout(() => {
        const run = this.runOnce(job).finally(() => {
          this.running.delete(job.name)
          schedule(job.intervalMs)
        })
        this.running.set(job.name, run)
      }, delay)
      this.timers.set(job.name, t)
    }
    schedule(opts.immediately ? 0 : job.intervalMs)
  }

  private async runOnce(job: Job): Promise<void> {
    try {
      await job.task()
    } catch (e) {
      this.log.error(`scheduler: tarefa "${job.name}" falhou`, { err: e })
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    for (const t of this.timers.values()) clearTimeout(t)
    await Promise.all(this.running.values())
  }
}
