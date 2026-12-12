import { createApiClient } from './api.ts'

/** Cliente do navegador: só o próprio site (`/api`, encaminhado pelo Next às rotas públicas da API). */
export const browserApi = createApiClient('/api', (url, init) => fetch(url, init))
