export class ConcurrencyError extends Error {
  constructor(key: string) {
    super(`Conflito de versão ao salvar a oferta ${key}`)
    this.name = 'ConcurrencyError'
  }
}
export class AlreadyExistsError extends Error {
  constructor(key: string) {
    super(`Oferta já existe: ${key}`)
    this.name = 'AlreadyExistsError'
  }
}
export class InvalidSnapshotError extends Error {
  constructor(message: string) {
    super(`Snapshot de oferta inválido: ${message}`)
    this.name = 'InvalidSnapshotError'
  }
}
export class ProductConflictError extends Error {
  constructor(key: string, current: string, wanted: string) {
    super(`Oferta ${key} já está vinculada ao jogo ${current}; vínculo automático para ${wanted} exige revisão`)
    this.name = 'ProductConflictError'
  }
}
export class OfferNotFoundError extends Error {
  constructor(key: string) {
    super(`Oferta inexistente: ${key}`)
    this.name = 'OfferNotFoundError'
  }
}
