import type { Metadata, Viewport } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { Providers } from '../components/providers.tsx'
import './globals.css'

export const metadata: Metadata = {
  title: { default: 'Comparador de Jogos de Tabuleiro', template: '%s · Comparador de Jogos' },
  description: 'Compare preços de jogos de tabuleiro nas lojas brasileiras e veja o histórico de preço.',
  metadataBase: new URL(process.env.SITE_URL ?? 'http://localhost:3000'),
}

export const viewport: Viewport = { width: 'device-width', initialScale: 1 }

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body className="min-h-dvh antialiased">
        <a href="#conteudo" className="sr-only z-50 rounded-md bg-card px-3 py-2 focus:not-sr-only focus:fixed focus:left-3 focus:top-3">Ir para o conteúdo</a>
        <header className="border-b bg-card">
          <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
            <Link href="/" className="text-lg font-bold tracking-tight">🎲 Comparador de Jogos</Link>
            <nav aria-label="Principal" className="flex gap-5 text-sm font-medium">
              <Link href="/" className="hover:underline">Jogos</Link>
              <Link href="/lojas" className="hover:underline">Lojas</Link>
            </nav>
          </div>
        </header>
        <main id="conteudo" className="mx-auto max-w-5xl px-4 py-8">
          <Providers>{children}</Providers>
        </main>
        <footer className="mx-auto max-w-5xl px-4 pb-10 text-xs text-muted-foreground">
          Preços coletados automaticamente e podem mudar na loja. Confira o valor final no site do vendedor. Alguns links para lojas podem ser de afiliado.
        </footer>
      </body>
    </html>
  )
}
