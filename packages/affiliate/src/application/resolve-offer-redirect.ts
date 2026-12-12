import type { Clock } from '@comparador/shared'
import { hashIp, truncateUserAgent } from '../domain/click.ts'
import { assertValidPolicy, buildDestination, DestinationNotAllowedError, type StoreLinkPolicy } from '../domain/link-policy.ts'
import type { ClickRepository, OfferDirectory } from '../domain/ports.ts'

export class OfferNotFoundForRedirectError extends Error {
  constructor() {
    super('oferta não encontrada')
    this.name = 'OfferNotFoundForRedirectError'
  }
}

export interface RedirectRequest {
  offerId: string
  ip: string
  userAgent?: string | undefined
}

/**
 * `/go/:offerId`: resolve o destino SÓ a partir de uma oferta conhecida (sem open redirect), aplica a política da
 * loja e registra o clique. Falha ao registrar clique NUNCA impede o redirecionamento.
 */
export class ResolveOfferRedirect {
  private readonly offers: OfferDirectory
  private readonly clicks: ClickRepository
  private readonly policies: ReadonlyMap<string, StoreLinkPolicy>
  private readonly clock: Clock
  private readonly secret: string
  private readonly onClickError: (e: unknown) => void

  constructor(deps: { offers: OfferDirectory; clicks: ClickRepository; policies: Iterable<StoreLinkPolicy>; clock: Clock; hashSecret: string; onClickError?: (e: unknown) => void }) {
    this.offers = deps.offers
    this.clicks = deps.clicks
    const map = new Map<string, StoreLinkPolicy>()
    for (const p of deps.policies) {
      assertValidPolicy(p)
      map.set(p.storeId, p)
    }
    this.policies = map
    this.clock = deps.clock
    if (deps.hashSecret.length < 16) throw new RangeError('hashSecret precisa de ao menos 16 caracteres')
    this.secret = deps.hashSecret
    this.onClickError = deps.onClickError ?? (() => {})
  }

  /** Retorna a URL de destino. Lança `OfferNotFoundForRedirectError` (oferta/loja desconhecida ou destino inválido). */
  async execute(req: RedirectRequest): Promise<string> {
    const offer = await this.offers.findByPublicId(req.offerId)
    const policy = offer ? this.policies.get(offer.storeId) : undefined
    if (!offer || !policy) throw new OfferNotFoundForRedirectError()
    let destination: string
    try {
      destination = buildDestination(policy, offer.url)
    } catch (e) {
      if (e instanceof DestinationNotAllowedError) throw new OfferNotFoundForRedirectError()
      throw e
    }
    const at = this.clock.now()
    try {
      await this.clicks.record({ storeId: offer.storeId, url: offer.url, productId: offer.productId, at, ipHash: hashIp(req.ip, this.secret, at), userAgent: truncateUserAgent(req.userAgent) })
    } catch (e) {
      this.onClickError(e)
    }
    return destination
  }
}
