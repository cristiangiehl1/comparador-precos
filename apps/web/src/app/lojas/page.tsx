import type { Metadata } from 'next'
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card.tsx'
import { serverApi } from '../../lib/server-api.ts'

// os dados vêm da API em tempo de requisição (o build não depende de a API estar no ar)
export const dynamic = 'force-dynamic'

export const metadata: Metadata = { title: 'Lojas', description: 'Lojas acompanhadas pelo comparador.' }

export default async function StoresPage() {
  const { items } = await (await serverApi()).getStores()
  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold tracking-tight">Lojas</h1>
      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">Nenhuma loja com ofertas ainda.</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {items.map((s) => (
            <li key={s.id}>
              <Card>
                <CardHeader><CardTitle>{s.name}</CardTitle></CardHeader>
                <CardContent>
                  <dl className="grid grid-cols-3 gap-2 text-sm">
                    <div><dt className="text-muted-foreground">Ofertas</dt><dd className="text-lg font-bold">{s.offers}</dd></div>
                    <div><dt className="text-muted-foreground">Disponíveis</dt><dd className="text-lg font-bold">{s.availableOffers}</dd></div>
                    <div><dt className="text-muted-foreground">Vinculadas</dt><dd className="text-lg font-bold">{s.matchedOffers}</dd></div>
                  </dl>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
