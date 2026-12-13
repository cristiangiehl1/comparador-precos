import type { MetadataRoute } from 'next'

export default function robots(): MetadataRoute.Robots {
  const site = (process.env.SITE_URL ?? 'http://localhost:3000').replace(/\/$/, '')
  return {
    // /go (redirect de afiliado) e /api não devem ser indexados nem rastreados; buscas (?q=) também não
    rules: [{ userAgent: '*', allow: '/', disallow: ['/go/', '/api/', '/*?q='] }],
    sitemap: `${site}/sitemap.xml`,
  }
}
