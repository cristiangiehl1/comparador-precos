import { isServer, QueryClient } from '@tanstack/react-query'

function make(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: 1, refetchOnWindowFocus: false } } })
}

let browser: QueryClient | undefined

/** No servidor, um cliente por requisição; no navegador, um só (não recriar durante o suspense). */
export function getQueryClient(): QueryClient {
  if (isServer) return make()
  browser ??= make()
  return browser
}
