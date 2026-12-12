/**
 * Regras do robots.txt da Meca dos Jogos para `User-agent: *` (grupo compartilhado com os bots nomeados).
 * Copiadas do robots.txt real; PRÓXIMO PASSO: baixar e cachear o arquivo vivo (hoje é um espelho estático).
 */
export const ROBOTS_RULES = `
Allow: /includes/system/js/
Allow: /admin/css/
Allow: /blog/*?*tag=*
Allow: /xmls/
Allow: /*.css$
Allow: /*.js$
Disallow: /wp-
Disallow: /xmlrpc.php
Disallow: /carrinho.php
Disallow: /cart$
Disallow: /cart/
Disallow: /cart?
Disallow: /checkout$
Disallow: /checkout/
Disallow: /checkout?
Disallow: /cadastro.php
Disallow: /cadastro$
Disallow: /cadastro/
Disallow: /register
Disallow: /login
Disallow: /minhaconta
Disallow: /minha-conta
Disallow: /admin$
Disallow: /admin/
Disallow: /shipping/
Disallow: /comprar/
Disallow: /newsletter/
Disallow: /product/
Disallow: /goto/
Disallow: /download/
Disallow: /lista/
Disallow: /captw$
Disallow: /parceiro/
Disallow: /includes/
Disallow: /include/
Disallow: /popup/
Disallow: /tag/
Disallow: /newThumb
Disallow: /*?*view=
Disallow: /*?*grid=
Disallow: /*?*limit=
Disallow: /*?*sort=
Disallow: /*?*ctg=
Disallow: /*?*attr
Disallow: /*?*brand=
Disallow: /*?*tag=
Disallow: /*?*price
Disallow: /*?*onlytag=
Disallow: /*?*keywords=
Disallow: /*?*action=
Disallow: /*?*sid=
`

interface Rule {
  allow: boolean
  pattern: RegExp
  length: number
}

/** Matcher no estilo RFC 9309: `*` e `$`, a regra mais longa vence, Allow vence empate. */
export class RobotsRules {
  private readonly rules: Rule[]
  private constructor(rules: Rule[]) {
    this.rules = rules
  }

  static parse(text: string): RobotsRules {
    const rules: Rule[] = []
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(allow|disallow)\s*:\s*(\S*)\s*$/i.exec(line)
      if (!m || !m[2]) continue // "Disallow:" vazio = nada bloqueado
      const raw = m[2]
      const anchored = raw.endsWith('$')
      const body = (anchored ? raw.slice(0, -1) : raw).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
      // comparação case-insensitive de propósito: o servidor da loja pode ignorar caixa, então bloqueamos por precaução
      rules.push({ allow: m[1]!.toLowerCase() === 'allow', pattern: new RegExp(`^${body}${anchored ? '$' : ''}`, 'i'), length: raw.length })
    }
    return new RobotsRules(rules)
  }

  /** `pathAndQuery` é o caminho + query já normalizados (ver `normalizeForRobots`). */
  isAllowed(pathAndQuery: string): boolean {
    let best: Rule | null = null
    for (const r of this.rules) {
      if (!r.pattern.test(pathAndQuery)) continue
      if (!best || r.length > best.length || (r.length === best.length && r.allow)) best = r
    }
    return best ? best.allow : true
  }
}

/** Decodifica percent-encoding e colapsa barras repetidas e `/./`, para não burlar regras com `//cart` ou `%63art`. */
export function normalizeForRobots(url: URL): string {
  const safeDecode = (s: string): string => {
    try {
      return decodeURIComponent(s)
    } catch {
      return s
    }
  }
  const path = safeDecode(url.pathname).replace(/\/(\.\/)+/g, '/').replace(/\/{2,}/g, '/')
  const query = url.search ? `?${safeDecode(url.search.slice(1))}` : ''
  return `${path}${query}`
}

const RULES = RobotsRules.parse(ROBOTS_RULES)

export function robotsAllows(url: URL): boolean {
  return RULES.isAllowed(normalizeForRobots(url))
}
