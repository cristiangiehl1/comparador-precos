import { describe, it } from 'node:test'
import { expect } from '../../../test-support/expect.ts'
import { Money } from '@comparador/shared'
import { Offer, FAILURE_THRESHOLD } from '../src/domain/offer.ts'
import { ListingKey } from '../src/domain/listing-key.ts'
import { InvalidObservationError, type Observation } from '../src/domain/observation.ts'
import { InvalidSnapshotError } from '../src/domain/errors.ts'

const KEY = ListingKey.of('mecadosjogos', 'https://www.mecadosjogos.com.br/cuco-cuco-p918')
const t = (min: number) => new Date(Date.UTC(2026, 11, 12, 12, min))
type O = Partial<{ from: number; to: number; pix: number | null; available: boolean; at: Date }>
const obs = (o: O = {}): Observation => ({
  priceFrom: Money.ofCents(o.from ?? 7999),
  priceTo: Money.ofCents(o.to ?? 2910),
  pixPrice: o.pix === null ? null : Money.ofCents(o.pix ?? 2619),
  available: o.available ?? true,
  observedAt: o.at ?? t(0),
})
const fresh = (o: O = {}) => {
  const offer = Offer.firstObserved(KEY, obs(o))
  offer.markPersisted(1)
  return offer
}
const types = (o: Offer) => o.changes().events.map((e) => e.type)

describe('ListingKey', () => {
  it('canoniza: www, http, barra final, tracking, fragmento e ordem da query', () => {
    const a = ListingKey.of('mecadosjogos', 'http://WWW.MecaDosJogos.com.br/x-p1/?utm_source=a&b=2&a=1#topo')
    const b = ListingKey.of('mecadosjogos', 'https://mecadosjogos.com.br/x-p1?a=1&b=2')
    expect(a.value).toBe(b.value)
  })
  it('rejeita storeId fora do padrão (evita colisão por separador), URL inválida e credenciais', () => {
    expect(() => ListingKey.of('', 'https://a.com/x')).toThrow()
    expect(() => ListingKey.of('Loja X|y', 'https://a.com/x')).toThrow()
    expect(() => ListingKey.of('loja', 'não-é-url')).toThrow()
    expect(() => ListingKey.of('loja', 'https://u:p@a.com/x')).toThrow()
  })
})

describe('Offer — primeira observação e normalização', () => {
  it('cria, grava o primeiro ponto e emite PriceChanged com o preço efetivo (Pix)', () => {
    const offer = Offer.firstObserved(KEY, obs())
    const c = offer.changes()
    expect(c.newPoints).toHaveLength(1)
    expect(c.events[0]).toMatchObject({ type: 'PriceChanged', previous: null, current: { cents: 2619 } })
    expect(c.events[0]?.eventId).toMatch(new RegExp(`^${KEY.value}#\\d+#1#0$`))
  })
  it('"por" maior que "de" vira "de" = "por" em vez de derrubar a leitura', () => {
    const offer = Offer.firstObserved(KEY, obs({ from: 1000, to: 2000, pix: null }))
    expect(offer.current.priceFrom.cents).toBe(2000)
    expect(offer.discountBasisPoints()).toBe(0)
  })
  it('Pix maior que "por" é descartado', () => {
    expect(Offer.firstObserved(KEY, obs({ pix: 5000 })).current.pixPrice).toBeNull()
  })
  it('rejeita preço zero e data inválida', () => {
    expect(() => Offer.firstObserved(KEY, obs({ to: 0, pix: null }))).toThrow(InvalidObservationError)
    expect(() => Offer.firstObserved(KEY, obs({ at: new Date('x') }))).toThrow(InvalidObservationError)
  })
  it('primeira leitura indisponível não emite PriceChanged', () => {
    expect(types(Offer.firstObserved(KEY, obs({ available: false })))).toEqual([])
  })
})

describe('Offer — histórico só grava quando muda', () => {
  it('leitura idêntica não gera ponto nem evento, mas avança o relógio', () => {
    const offer = fresh()
    offer.observe(obs({ at: t(30) }))
    expect(offer.changes().newPoints).toHaveLength(0)
    expect(offer.changes().events).toHaveLength(0)
    expect(offer.current.observedAt).toEqual(t(30))
  })
  it('mudança de preço grava ponto e emite PriceChanged com o anterior', () => {
    const offer = fresh()
    offer.observe(obs({ to: 2500, pix: 2250, at: t(30) }))
    expect(offer.changes().newPoints).toHaveLength(1)
    expect(offer.changes().events.find((e) => e.type === 'PriceChanged')).toMatchObject({ previous: { cents: 2619 }, current: { cents: 2250 } })
  })
  it('mudança só no "de" grava ponto mas NÃO emite PriceChanged (preço efetivo igual)', () => {
    const offer = fresh()
    offer.observe(obs({ from: 9000, at: t(10) }))
    expect(offer.changes().newPoints).toHaveLength(1)
    expect(types(offer)).not.toContain('PriceChanged')
  })
  it('queda só no Pix gera PriceChanged com valores distintos (efetivo)', () => {
    const offer = fresh({ to: 1000, pix: 950, from: 2000 })
    offer.observe(obs({ to: 1000, pix: 500, from: 2000, at: t(10) }))
    expect(offer.changes().events.find((e) => e.type === 'PriceChanged')).toMatchObject({ previous: { cents: 950 }, current: { cents: 500 } })
  })
})

describe('Offer — ordem temporal', () => {
  it('observação atrasada NÃO altera estado nem histórico; só pode baixar o menor preço', () => {
    const offer = fresh({ at: t(30), to: 10000, pix: null, from: 10000 })
    offer.observe(obs({ to: 1000, pix: null, from: 1000, at: t(5) }))
    expect(offer.current.priceTo.cents).toBe(10000)
    expect(offer.lowestEffectivePrice?.cents).toBe(1000)
    expect(offer.changes().newPoints.map((p) => p.priceTo.cents)).toEqual([])
    expect(types(offer)).not.toContain('NewLowestPrice')
  })
  it('falha mais nova que a última leitura vence uma leitura intermediária atrasada', () => {
    const offer = fresh({ at: t(0) })
    for (let i = 0; i < FAILURE_THRESHOLD; i++) offer.markFetchFailed(t(20 + i))
    expect(offer.available).toBe(false)
    offer.observe(obs({ at: t(10) })) // anterior à falha: atrasada
    expect(offer.available).toBe(false)
  })
  it('falha com data anterior à última leitura é ignorada', () => {
    const offer = fresh({ at: t(30) })
    for (let i = 0; i < 5; i++) offer.markFetchFailed(t(0))
    expect(offer.available).toBe(true)
    expect(offer.changes().newPoints).toHaveLength(0)
  })
})

describe('Offer — menor preço histórico (efetivo)', () => {
  it('emite NewLowestPrice só quando bate novo piso; o primeiro piso é silencioso', () => {
    const offer = fresh({ to: 3000, from: 3000, pix: null })
    offer.observe(obs({ to: 3500, from: 3500, pix: null, at: t(10) }))
    expect(types(offer)).not.toContain('NewLowestPrice')
    offer.observe(obs({ to: 2800, from: 3500, pix: null, at: t(20) }))
    expect(types(offer)).toContain('NewLowestPrice')
    expect(offer.isAtHistoricalLow()).toBe(true)
    offer.observe(obs({ to: 2900, from: 3500, pix: null, at: t(30) }))
    expect(offer.isAtHistoricalLow()).toBe(false)
  })
  it('considera o Pix como preço efetivo', () => {
    const offer = fresh({ to: 1000, pix: 950, from: 2000 })
    offer.observe(obs({ to: 1000, pix: 500, from: 2000, at: t(10) }))
    expect(offer.lowestEffectivePrice?.cents).toBe(500)
  })
  it('não conta preço de oferta indisponível como piso', () => {
    const offer = fresh({ to: 3000, from: 3000, pix: null })
    offer.observe(obs({ to: 100, from: 3000, pix: null, available: false, at: t(10) }))
    expect(offer.lowestEffectivePrice?.cents).toBe(3000)
  })
})

describe('Offer — disponibilidade e falhas', () => {
  it('emite AvailabilityChanged ao mudar disponibilidade', () => {
    const offer = fresh()
    offer.observe(obs({ available: false, at: t(10) }))
    expect(offer.changes().events.find((e) => e.type === 'AvailabilityChanged')).toMatchObject({ available: false })
  })
  it(`${FAILURE_THRESHOLD} falhas TRANSIENT seguidas tornam indisponível; leitura boa zera o contador`, () => {
    const offer = fresh()
    for (let i = 1; i < FAILURE_THRESHOLD; i++) offer.markFetchFailed(t(i))
    offer.observe(obs({ at: t(10) }))
    offer.markFetchFailed(t(11))
    expect(offer.available).toBe(true)
    for (let i = 1; i < FAILURE_THRESHOLD; i++) offer.markFetchFailed(t(20 + i))
    expect(offer.available).toBe(false)
    expect(types(offer).filter((x) => x === 'AvailabilityChanged')).toHaveLength(1)
  })
  it('NOT_FOUND (404/410) torna indisponível imediatamente', () => {
    const offer = fresh()
    offer.markFetchFailed(t(1), 'NOT_FOUND')
    expect(offer.available).toBe(false)
  })
  it('contador tem teto e falha em oferta já indisponível não repete evento', () => {
    const offer = fresh()
    for (let i = 0; i < 50; i++) offer.markFetchFailed(t(i))
    expect(offer.snapshot().consecutiveFailures).toBe(FAILURE_THRESHOLD)
    expect(types(offer).filter((x) => x === 'AvailabilityChanged')).toHaveLength(1)
  })
  it('rejeita data inválida na falha', () => {
    expect(() => fresh().markFetchFailed(new Date('x'))).toThrow(InvalidObservationError)
  })
})

describe('Offer — vínculo, snapshot e imutabilidade', () => {
  it('assignProduct vincula e emite OfferMatched uma vez; produto vazio é rejeitado', () => {
    const offer = fresh()
    offer.assignProduct('prod-1', t(5))
    offer.assignProduct('prod-1', t(6))
    expect(types(offer)).toEqual(['OfferMatched'])
    expect(() => offer.assignProduct('  ', t(7))).toThrow()
  })
  it('discountBasisPoints é inteiro', () => {
    expect(fresh({ from: 10000, to: 7500, pix: null }).discountBasisPoints()).toBe(2500)
    expect(fresh({ from: 300, to: 200, pix: null }).discountBasisPoints()).toBe(3333)
  })
  it('snapshot -> rehydrate preserva falhas, menor preço, vínculo e versão', () => {
    const offer = fresh({ to: 1000, from: 2000, pix: null })
    offer.assignProduct('p1', t(1))
    offer.observe(obs({ to: 800, from: 2000, pix: null, at: t(2) }))
    offer.markFetchFailed(t(3))
    offer.markFetchFailed(t(4))
    offer.markPersisted(2)
    const copy = Offer.rehydrate(offer.snapshot())
    expect(copy.snapshot()).toEqual({ ...offer.snapshot() })
    expect(copy.snapshot()).toMatchObject({ consecutiveFailures: 2, lowestEffectiveCents: 800, productId: 'p1', version: 2 })
    expect(copy.changes().events).toHaveLength(0)
  })
  it('rehydrate rejeita snapshot inconsistente', () => {
    const base = fresh().snapshot()
    for (const bad of [{ priceFromCents: 1 }, { consecutiveFailures: -7 }, { pixPriceCents: 999999 }, { observedAt: 'x' }, { version: 1.5 }, { priceToCents: 0 }]) {
      expect(() => Offer.rehydrate({ ...base, ...bad })).toThrow(InvalidSnapshotError)
    }
  })
  it('mutar entradas ou saídas não altera o agregado', () => {
    const input = obs({ at: t(0) })
    const offer = Offer.firstObserved(KEY, input)
    input.observedAt.setFullYear(2000)
    expect(offer.current.observedAt.getUTCFullYear()).toBe(2026)
    offer.current.observedAt.setFullYear(1999)
    expect(offer.current.observedAt.getUTCFullYear()).toBe(2026)
    expect(() => { (offer.current as { available: boolean }).available = false }).toThrow()
    const c = offer.changes()
    c.newPoints[0]!.at.setFullYear(1999)
    expect(offer.changes().newPoints[0]!.at.getUTCFullYear()).toBe(2026)
  })
  it('changes() não consome: só markPersisted limpa os pendentes', () => {
    const offer = Offer.firstObserved(KEY, obs())
    expect(offer.changes().events).toHaveLength(1)
    expect(offer.changes().events).toHaveLength(1)
    offer.markPersisted(1)
    expect(offer.changes().events).toHaveLength(0)
    expect(offer.version).toBe(1)
  })
})
