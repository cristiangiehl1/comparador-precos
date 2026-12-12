import { MecaDosJogosDiscoverer, MecaDosJogosAdapter, nodeFetcher, withThrottle } from '../packages/ingestion/src/index.ts'

const fetcher = withThrottle(nodeFetcher, 1000)
const result = await new MecaDosJogosDiscoverer({ fetcher }).discoverProductUrls()
console.log({ total: result.products.length, errors: result.errors, truncated: result.truncated })
console.log(result.products.slice(0, 2))
console.log('hosts', [...new Set(result.products.map((f) => new URL(f.url).hostname))])

const adapter = new MecaDosJogosAdapter({ fetcher, clock: { now: () => new Date() } })
for (const p of result.products.slice(0, 2)) {
  const [o] = await adapter.fetchOffers({ url: p.url })
  console.log(o?.title, '| de', o?.priceFrom.cents, 'por', o?.priceTo.cents, 'pix', o?.pixPrice?.cents ?? null, '| gtin', o?.gtin, '| disp', o?.available)
}
