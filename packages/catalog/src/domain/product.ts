import { searchText, slugify } from './search-text.ts'

export type ProductKind = 'BASE' | 'EXPANSION'

export const MAX_NAME_LENGTH = 200

export interface ProductSnapshot {
  id: string
  slug: string
  name: string
  kind: ProductKind
  /** GTINs normalizados para 14 dígitos, sem repetição. */
  gtins: string[]
}

/** Normaliza para GTIN-14 (8, 12, 13 ou 14 dígitos). Só formato: validação de dígito verificador é do matching. */
export function toGtin14(raw: string): string {
  const digits = raw.trim()
  if (!/^\d{8}$|^\d{12,14}$/.test(digits)) throw new RangeError(`GTIN inválido: "${raw}"`)
  return digits.padStart(14, '0')
}

/** Jogo do catálogo (base ou expansão). Imutável; mudanças geram um novo `Product`. */
export class Product {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly kind: ProductKind
  readonly gtins: readonly string[]

  private constructor(s: ProductSnapshot) {
    this.id = s.id
    this.slug = s.slug
    this.name = s.name
    this.kind = s.kind
    this.gtins = s.gtins
  }

  static create(input: { id: string; name: string; kind: ProductKind; gtins?: string[]; slug?: string }): Product {
    const id = input.id.trim()
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) throw new RangeError(`id inválido: "${input.id}"`)
    const name = input.name.trim().replace(/\s+/g, ' ')
    if (name.length === 0 || name.length > MAX_NAME_LENGTH) throw new RangeError(`nome deve ter 1 a ${MAX_NAME_LENGTH} caracteres`)
    if (input.kind !== 'BASE' && input.kind !== 'EXPANSION') throw new RangeError(`tipo inválido: "${String(input.kind)}"`)
    const slug = input.slug?.trim() || slugify(name)
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw new RangeError(`slug inválido: "${slug}"`)
    const gtins = [...new Set((input.gtins ?? []).map(toGtin14))].sort()
    return new Product({ id, slug, name, kind: input.kind, gtins })
  }

  static restore(s: ProductSnapshot): Product {
    return new Product(s)
  }

  get searchText(): string {
    return searchText(this.name)
  }

  snapshot(): ProductSnapshot {
    return { id: this.id, slug: this.slug, name: this.name, kind: this.kind, gtins: [...this.gtins] }
  }
}
