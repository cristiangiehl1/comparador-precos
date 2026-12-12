import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { itEach } from '../../../test-support/each.ts'
import { analyzeTitle, normalizeTitle, titleSimilarity } from '../src/domain/title.ts'

describe('normalizeTitle', () => {
  it('remove acentos, pontuação, caixa e ruído de loja nas bordas', () => {
    expect(normalizeTitle('Frosthaven - Galapagos Jogos - Português BR')).toBe('frosthaven')
    expect(normalizeTitle('Cuco! Cuco!')).toBe('cuco cuco')
    expect(normalizeTitle('  Jogo de Tabuleiro  Ahoy (pronta entrega) ')).toBe('ahoy')
  })
  it('nunca apaga o nome do jogo: marcas só saem quando são um segmento inteiro', () => {
    expect(normalizeTitle('Devir Galapagos')).toBe('devir galapagos')
    expect(normalizeTitle('Galapagos Rising')).toBe('galapagos rising')
    expect(normalizeTitle('Devir')).toBe('devir')
  })
  it('apóstrofo cola em vez de virar token solto', () => {
    expect(normalizeTitle("Aeon's End")).toBe('aeons end')
  })
  it('trunca títulos gigantes', () => {
    const t = Date.now()
    expect(normalizeTitle('ahoy '.repeat(2_000_000)).length).toBeLessThan(1100)
    expect(Date.now() - t).toBeLessThan(500)
  })
})

describe('titleSimilarity', () => {
  it('é 1 para títulos equivalentes', () => {
    expect(titleSimilarity('Ahoy', 'AHOY - Jogo de tabuleiro')).toBe(1)
  })
  it('é alta para variações pequenas e 0 para jogos diferentes', () => {
    expect(titleSimilarity('Arkham Horror: The Card Game', 'Arkham Horror The Card Game - Core Set')).toBeGreaterThan(0.6)
    expect(titleSimilarity('Ahoy', 'Frosthaven')).toBe(0)
  })
  it('números e edições equivalentes: II = 2, "Segunda Edição" = "2ª Edição" = 2nd', () => {
    expect(titleSimilarity('Pandemic II', 'Pandemic 2')).toBe(1)
    expect(titleSimilarity('Aeons End Segunda Edição', 'Aeons End 2ª Edição')).toBe(1)
    expect(titleSimilarity('Aeons End 2nd Edition', 'Aeons End Segunda Edição')).toBe(1)
  })
  itEach([
    ['Ahoy: Expansão Ilhas Perdidas'], ['Ahoy Playmat'], ['Ahoy Sleeves'], ['Ahoy: Pacote de Componentes de Luxo'],
    ['Catan Extension'], ['Ahoy Deluxe'], ['Ahoy Kit'], ['Aeons End + Expansão Os Inominados'],
  ])('"%s" difere de variante frente ao jogo base e fica limitado a 0,5', (title) => {
    const base = title.startsWith('Catan') ? 'Catan' : title.startsWith('Aeons') ? 'Aeons End' : 'Ahoy'
    expect(titleSimilarity(base, title)).toBeLessThanOrEqual(0.5)
  })
  it('duas expansões iguais continuam iguais', () => {
    expect(titleSimilarity('Ahoy: Expansão Ilhas Perdidas', 'Ahoy - Expansão Ilhas Perdidas')).toBe(1)
  })
  it('é 0 quando algum título fica sem conteúdo', () => {
    expect(titleSimilarity('', 'Ahoy')).toBe(0)
  })
  it('detecta kit por "+" no título', () => {
    expect([...analyzeTitle("Aeon's End: Segunda Edição Jogo Base + Expansão Os Inominados").markers]).toContain('kit')
  })
})
