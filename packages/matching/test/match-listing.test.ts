import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { InMemoryManualMappings, InMemoryProductIndex, MatchListing, type Candidate } from '../src/index.ts'

const AHOY: Candidate = { productId: 'p-ahoy', name: 'Ahoy', gtins: ['7908704602335'] }
const AHOY_EXP: Candidate = { productId: 'p-ahoy-exp', name: 'Ahoy: Expansão Ilhas Perdidas', gtins: [] }
const FROST: Candidate = { productId: 'p-frost', name: 'Frosthaven', gtins: ['3558380104711'] }
const URL1 = 'https://www.mecadosjogos.com.br/ahoy-p1'
const listing = (o: Partial<{ gtin: string | number | null; title: string; url: string }> = {}) => ({
  storeId: 'mecadosjogos', url: o.url ?? URL1, title: o.title ?? 'Ahoy', gtin: o.gtin === undefined ? '7908704602335' : o.gtin,
})
function setup(candidates: Candidate[] = [AHOY, AHOY_EXP, FROST]) {
  const manual = new InMemoryManualMappings()
  return { manual, match: new MatchListing(manual, new InMemoryProductIndex(candidates)) }
}

describe('MatchListing — vínculo automático', () => {
  it('GTIN único e título coerente: vincula com evidência', async () => {
    expect(await setup().match.execute(listing())).toEqual({ kind: 'matched', productId: 'p-ahoy', method: 'GTIN', confidence: 0.95, evidence: { gtin: '07908704602335' } })
  })
  it('título bagunçado de loja mas coerente ainda vincula por GTIN', async () => {
    const r = await setup().match.execute(listing({ title: 'Ahoy (pronta entrega) - Jogo de Tabuleiro Expert, 2 a 4 jogadores' }))
    expect(r).toMatchObject({ kind: 'matched', productId: 'p-ahoy' })
  })
  it('GTIN com zeros à esquerda e GTIN number casam', async () => {
    const { match } = setup()
    expect(await match.execute(listing({ gtin: '03558380104711', title: 'Frosthaven' }))).toMatchObject({ productId: 'p-frost' })
    expect(await match.execute(listing({ gtin: 3558380104711, title: 'Frosthaven' }))).toMatchObject({ productId: 'p-frost' })
  })
  it('mapeamento manual tem prioridade e vale para variações da mesma URL', async () => {
    const { match, manual } = setup()
    await manual.set('mecadosjogos', URL1, 'p-frost')
    for (const url of [URL1, 'http://mecadosjogos.com.br/ahoy-p1/', `${URL1}?utm_source=x#a`]) {
      expect(await match.execute(listing({ url }))).toMatchObject({ kind: 'matched', productId: 'p-frost', method: 'MANUAL', confidence: 1 })
    }
  })
})

describe('MatchListing — guardas', () => {
  it('EAN reaproveitado em acessório/kit/expansão vai para revisão, não vincula', async () => {
    const { match } = setup()
    for (const title of ['Ahoy Playmat', 'Ahoy - Expansão Ilhas Perdidas', 'Ahoy Jogo Base + Expansão']) {
      expect(await match.execute(listing({ title })), title).toMatchObject({ kind: 'needs_review', reason: 'GTIN_TITLE_CONFLICT' })
    }
  })
  it('EAN que aponta para um jogo sem nenhuma relação com o título vai para revisão', async () => {
    expect(await setup().match.execute(listing({ title: 'Frosthaven' }))).toMatchObject({ kind: 'needs_review', reason: 'GTIN_TITLE_CONFLICT' })
  })
  it('GTIN em 2 produtos: revisão com ambos, em ordem estável e sem score', async () => {
    const dup: Candidate = { productId: 'p-dup', name: 'Ahoy Edição 2', gtins: ['7908704602335'] }
    const r = await setup([dup, AHOY]).match.execute(listing())
    expect(r).toMatchObject({ kind: 'needs_review', reason: 'AMBIGUOUS_GTIN', truncated: false })
    if (r.kind === 'needs_review') expect(r.candidates).toEqual([{ productId: 'p-ahoy', score: null }, { productId: 'p-dup', score: null }])
  })
  it('GTIN inventado/interno é ignorado e cai para nome (nunca vincula sozinho)', async () => {
    const odd: Candidate = { productId: 'p-odd', name: 'Ahoy', gtins: ['1234567890128'] }
    const r = await setup([odd]).match.execute(listing({ gtin: '1234567890128' }))
    expect(r).toMatchObject({ kind: 'needs_review', reason: 'NAME_SIMILARITY' })
  })
  it('sem GTIN e título de expansão: sugere a expansão, não o jogo base', async () => {
    const r = await setup().match.execute(listing({ gtin: null, title: 'Ahoy - Expansão Ilhas Perdidas' }))
    expect(r).toMatchObject({ kind: 'needs_review', reason: 'NAME_SIMILARITY' })
    if (r.kind === 'needs_review') expect(r.candidates[0]?.productId).toBe('p-ahoy-exp')
  })
  it('unmatched informa o motivo: GTIN desconhecido x sem GTIN', async () => {
    const { match } = setup()
    expect(await match.execute(listing({ gtin: '4006381333931', title: 'Jogo Totalmente Outro' }))).toEqual({ kind: 'unmatched', reason: 'UNKNOWN_GTIN' })
    expect(await match.execute(listing({ gtin: null, title: 'Jogo Totalmente Outro' }))).toEqual({ kind: 'unmatched', reason: 'NO_GTIN' })
  })
})

describe('MatchListing — robustez', () => {
  it('URL inválida não derruba o lote', async () => {
    for (const url of ['', 'not a url', '/relative', 'javascript:alert(1)']) {
      expect(await setup().match.execute(listing({ url })), url).toEqual({ kind: 'unmatched', reason: 'INVALID_LISTING' })
    }
  })
  it('candidato raro não some por causa de palavras comuns (ranking antes do limite)', async () => {
    const crowd = Array.from({ length: 100 }, (_, i): Candidate => ({ productId: `j${String(i).padStart(3, '0')}`, name: `Jogo ${i}`, gtins: [] }))
    const rare: Candidate = { productId: 'zz-raro', name: 'Jogo Especial Raro', gtins: [] }
    const r = await setup([...crowd, rare]).match.execute(listing({ gtin: null, title: 'Jogo Especial Raro' }))
    expect(r).toMatchObject({ kind: 'needs_review' })
    if (r.kind === 'needs_review') expect(r.candidates[0]?.productId).toBe('zz-raro')
  })
  it('limita candidatos, sinaliza truncamento e ordena de forma determinística', async () => {
    const many = Array.from({ length: 20 }, (_, i): Candidate => ({ productId: `p${String(i).padStart(2, '0')}`, name: 'Ahoy', gtins: [] }))
    const r = await setup(many).match.execute(listing({ gtin: null }))
    expect(r.kind).toBe('needs_review')
    if (r.kind === 'needs_review') {
      expect(r.truncated).toBe(true)
      expect(r.candidates.map((c) => c.productId)).toEqual(['p00', 'p01', 'p02', 'p03', 'p04'])
    }
  })
  it('título gigante é truncado e responde rápido', async () => {
    const t = Date.now()
    await setup().match.execute(listing({ gtin: null, title: 'ahoy '.repeat(2_000_000) }))
    expect(Date.now() - t).toBeLessThan(1000)
  })
  it('manual: productId vazio é rejeitado', async () => {
    await expect(new InMemoryManualMappings().set('s', 'https://a.com/x', ' ')).rejects.toThrow()
  })
})
