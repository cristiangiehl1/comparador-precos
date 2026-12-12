import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { loadConfig } from '../src/config.ts'
import { Scheduler } from '../src/scheduler.ts'

const silent = { info: () => {}, warn: () => {}, error: () => {} }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('configuração', () => {
  it('aplica defaults e converte números', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://u:p@localhost:5432/db', CRAWL_BATCH_SIZE: '20' })
    expect(c).toMatchObject({ LOG_LEVEL: 'info', CRAWL_INTERVAL_SECONDS: 30, CRAWL_BATCH_SIZE: 20, STORE_MIN_INTERVAL_MS: 1000 })
  })
  it('rejeita ausente, protocolo errado e limites; a mensagem não ecoa a senha', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/)
    expect(() => loadConfig({ DATABASE_URL: 'http://x.com' })).toThrow(/DATABASE_URL/)
    expect(() => loadConfig({ DATABASE_URL: 'postgres://u:p@h/db', STORE_MIN_INTERVAL_MS: '10' })).toThrow(/STORE_MIN_INTERVAL_MS/)
    expect(() => loadConfig({ DATABASE_URL: 'postgres://u:senha-secreta@h/db', CRAWL_BATCH_SIZE: '0' })).toThrow(/CRAWL_BATCH_SIZE/)
    try { loadConfig({ DATABASE_URL: 'postgres://u:senha-secreta@h/db', CRAWL_BATCH_SIZE: '0' }) } catch (e) { expect(String(e)).not.toContain('senha-secreta') }
  })
})

describe('Scheduler', () => {
  it('não sobrepõe execuções, sobrevive a erro e stop() espera a tarefa em andamento', async () => {
    const s = new Scheduler(silent)
    let concurrent = 0
    let maxConcurrent = 0
    let runs = 0
    s.every({ name: 'j', intervalMs: 5, task: async () => {
      concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent)
      runs++
      await sleep(20)
      concurrent--
      if (runs === 2) throw new Error('boom')
    } }, { immediately: true })
    await sleep(150)
    await s.stop()
    const after = runs
    await sleep(40)
    expect(maxConcurrent).toBe(1)
    expect(runs).toBeGreaterThanOrEqual(3) // continuou depois do erro
    expect(runs).toBe(after) // parou de vez
    expect(concurrent).toBe(0)
  })
})

describe('processo do worker', () => {
  it('com configuração inválida sai com código 1 e mensagem legível, sem vazar a senha', () => {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../src/main.ts', import.meta.url))], {
      env: { ...process.env, DATABASE_URL: 'mysql://u:senha-secreta@h/db' }, encoding: 'utf8', timeout: 20_000,
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/Configuração inválida/)
    expect(r.stderr).not.toContain('senha-secreta')
  })
})

describe('configuração: tetos de intervalo (setTimeout > 2^31-1 ms viraria laço quente)', () => {
  const base = { DATABASE_URL: 'postgres://u:p@h/db' }
  it('rejeita intervalos acima do teto', () => {
    expect(() => loadConfig({ ...base, DISCOVERY_INTERVAL_MINUTES: '40000' })).toThrow(/DISCOVERY_INTERVAL_MINUTES/)
    expect(() => loadConfig({ ...base, CRAWL_INTERVAL_SECONDS: '9999999' })).toThrow(/CRAWL_INTERVAL_SECONDS/)
  })
})
