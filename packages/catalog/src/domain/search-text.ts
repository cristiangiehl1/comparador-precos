/** Texto de busca: minúsculas, sem acento, só letras/dígitos, tokens separados por espaço. */
function words(text: string): string[] {
  const folded = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  return folded.split(/[^a-z0-9]+/).filter((t) => t.length > 0)
}

export function searchTokens(text: string): string[] {
  return [...new Set(words(text))]
}

export function searchText(text: string): string {
  return searchTokens(text).join(' ')
}

/** Slug estável para URL (ex.: "Cuco! Cuco!" -> "cuco-cuco"). */
export function slugify(text: string): string {
  return words(text).join('-')
}
