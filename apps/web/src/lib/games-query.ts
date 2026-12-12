export const PAGE_SIZE = 12

/** Chave de cache única da busca, usada no servidor (pré-carga) e no cliente (useQuery). */
export const gamesKey = (q: string, page: number) => ['games', { q, page }] as const
