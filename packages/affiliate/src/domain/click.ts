import { createHmac } from 'node:crypto'

export interface Click {
  storeId: string
  /** URL canônica da oferta clicada. */
  url: string
  productId: string | null
  at: Date
  /** HMAC do IP com segredo e dia: permite contar únicos por dia sem guardar o IP (LGPD). */
  ipHash: string
  userAgent: string | null
}

/** Pseudonimiza o IP: muda a cada dia (não permite rastrear uma pessoa entre dias) e depende do segredo. */
export function hashIp(ip: string, secret: string, at: Date): string {
  const day = at.toISOString().slice(0, 10)
  return createHmac('sha256', secret).update(`${day}|${ip}`).digest('hex').slice(0, 32)
}

export const MAX_USER_AGENT = 200
export const truncateUserAgent = (ua: string | undefined): string | null => (ua ? ua.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, MAX_USER_AGENT) || null : null)
