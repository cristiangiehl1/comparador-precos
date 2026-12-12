import { MecaDosJogosAdapter, nodeFetcher } from '../packages/ingestion/src/index.ts'

const url = process.argv[2] ?? 'https://www.mecadosjogos.com.br/cuco-cuco-p918'
const adapter = new MecaDosJogosAdapter({ fetcher: nodeFetcher, clock: { now: () => new Date() } })
const [offer] = await adapter.fetchOffers({ url })
const brl = (c?: number) => (c === undefined ? null : (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }))
console.log({
  ...offer,
  priceFrom: brl(offer?.priceFrom.cents),
  priceTo: brl(offer?.priceTo.cents),
  pixPrice: brl(offer?.pixPrice?.cents),
})
