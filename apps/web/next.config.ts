import type { NextConfig } from 'next'

const API_URL = process.env.API_URL ?? 'http://127.0.0.1:3333'

const nextConfig: NextConfig = {
  transpilePackages: ['@comparador/api-contract'],
  poweredByHeader: false,
  // O navegador só fala com o próprio site; só as rotas PÚBLICAS de leitura da API são encaminhadas (nunca /v1/admin).
  async rewrites() {
    return [
      { source: '/api/v1/games', destination: `${API_URL}/v1/games` },
      { source: '/api/v1/games/:path*', destination: `${API_URL}/v1/games/:path*` },
      { source: '/api/v1/stores', destination: `${API_URL}/v1/stores` },
      // redirecionamento de afiliado: o destino é decidido pela API a partir da oferta (id opaco), nunca por parâmetro
      { source: '/go/:offerId', destination: `${API_URL}/go/:offerId` },
    ]
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ]
  },
}

export default nextConfig
