import type { StoreLinkPolicy } from '@comparador/affiliate'
import { z } from 'zod'

/** Hosts válidos por loja. As URLs das ofertas são canônicas (sem www), então os dois formas entram. */
const DEFAULT_HOSTS: Record<string, string[]> = {
  mecadosjogos: ['mecadosjogos.com.br', 'www.mecadosjogos.com.br'],
}

const overrides = z.record(z.string(), z.object({ params: z.record(z.string(), z.string()) }).strict())

/**
 * Políticas de link por loja. `AFFILIATE_PARAMS` (JSON, opcional) define os parâmetros de afiliado/UTM de cada loja:
 * `{"mecadosjogos":{"params":{"utm_source":"comparador"}}}`. Lojas fora de DEFAULT_HOSTS são ignoradas (lista fechada).
 */
export function buildPolicies(rawParams: string | undefined): StoreLinkPolicy[] {
  let parsed: z.infer<typeof overrides> = {}
  if (rawParams) {
    let json: unknown
    try {
      json = JSON.parse(rawParams)
    } catch {
      throw new Error('AFFILIATE_PARAMS não é um JSON válido')
    }
    const r = overrides.safeParse(json)
    if (!r.success) throw new Error(`AFFILIATE_PARAMS inválido:\n${z.prettifyError(r.error)}`)
    parsed = r.data
    const unknownStores = Object.keys(parsed).filter((s) => !(s in DEFAULT_HOSTS))
    if (unknownStores.length > 0) throw new Error(`AFFILIATE_PARAMS cita loja desconhecida: ${unknownStores.join(', ')}`)
  }
  return Object.entries(DEFAULT_HOSTS).map(([storeId, allowedHosts]) => ({ storeId, allowedHosts, params: parsed[storeId]?.params ?? {} }))
}
