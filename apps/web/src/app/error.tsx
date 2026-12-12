'use client'

import { Button } from '../components/ui/button.tsx'

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="space-y-4 rounded-lg border border-destructive/40 p-8 text-center">
      <h1 className="text-2xl font-bold">Algo deu errado</h1>
      <p className="text-muted-foreground">Não conseguimos carregar esta página agora. Tente de novo em instantes.</p>
      <Button onClick={reset}>Tentar de novo</Button>
    </div>
  )
}
