import Link from 'next/link'
import { Button } from '../components/ui/button.tsx'

export default function NotFound() {
  return (
    <div className="space-y-4 py-16 text-center">
      <h1 className="text-3xl font-bold">Página não encontrada</h1>
      <p className="text-muted-foreground">Esse jogo ou página não existe (ou foi removido).</p>
      <Button asChild><Link href="/">Voltar à busca</Link></Button>
    </div>
  )
}
