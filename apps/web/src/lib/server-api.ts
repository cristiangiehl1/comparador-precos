import 'server-only'
import { createApiClient } from './api.ts'

/** Cliente para Server Components: fala direto com a API (URL só de servidor). */
export function serverApi() {
  const base = process.env.API_URL ?? 'http://127.0.0.1:3333'
  return createApiClient(base, (url, init) => fetch(url, init), { next: { revalidate: 60 } })
}

export const siteUrl = (): string => process.env.SITE_URL ?? 'http://localhost:3000'
