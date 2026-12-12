import type { Product } from './product.ts'

export class ProductAlreadyExistsError extends Error {
  readonly field: 'id' | 'slug'
  constructor(field: 'id' | 'slug', value: string) {
    super(`já existe jogo com ${field} "${value}"`)
    this.name = 'ProductAlreadyExistsError'
    this.field = field
  }
}

export interface ProductRepository {
  /** Lança `ProductAlreadyExistsError` se o id ou o slug já existem. */
  add(product: Product): Promise<void>
  findById(id: string): Promise<Product | null>
  /** `gtin14` já normalizado. Pode devolver mais de um jogo (o matching decide a ambiguidade). */
  findByGtin(gtin14: string): Promise<Product[]>
  /** Jogos com ao menos um dos tokens, os mais relevantes primeiro (tokens raros pesam mais), limitado a `limit`. */
  search(tokens: string[], limit: number): Promise<Product[]>
}
