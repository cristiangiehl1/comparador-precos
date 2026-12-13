import 'server-only'
import { headers } from 'next/headers'
import { createApiClient } from './api.ts'

/**
 * Cliente para Server Components: fala direto com a API e REPASSA o IP do visitante (`x-forwarded-for`), para que o
 * limite de taxa da API conte por visitante e não por servidor Next (a API precisa de TRUST_PROXY para o Next).
 */
export async function serverApi() {
  const base = process.env.API_URL ?? 'http://127.0.0.1:3333'
  let forwarded: Record<string, string> = {}
  try {
    const xff = (await headers()).get('x-forwarded-for')
    if (xff) forwarded = { 'x-forwarded-for': xff.slice(0, 200) }
  } catch {
    // fora de uma requisição (ex.: geração do sitemap no build): sem repasse
  }
  return createApiClient(base, (url, init) => fetch(url, init), { next: { revalidate: 60 }, headers: forwarded })
}

export const siteUrl = (): string => process.env.SITE_URL ?? 'http://localhost:3000'
