import { searchTokens } from '../domain/search-text.ts'
import type { ProductRepository } from '../domain/product-repository.ts'

/** Forma que o matching espera de um jogo (declarada aqui para NÃO importar o contexto matching). */
export interface CandidateView {
  productId: string
  name: string
  gtins: string[]
}

/**
 * Adaptador catálogo -> porta `ProductIndex` do matching (compatível estruturalmente).
 * O matching só vê DTOs; o catálogo não conhece o matching.
 */
export class CatalogProductIndex {
  private readonly products: ProductRepository
  constructor(products: ProductRepository) {
    this.products = products
  }

  async findByGtin(gtin14: string): Promise<CandidateView[]> {
    return (await this.products.findByGtin(gtin14)).map(view)
  }

  async searchByTitle(title: string, limit: number): Promise<CandidateView[]> {
    return (await this.products.search(searchTokens(title), limit)).map(view)
  }
}

const view = (p: { id: string; name: string; gtins: readonly string[] }): CandidateView => ({ productId: p.id, name: p.name, gtins: [...p.gtins] })
