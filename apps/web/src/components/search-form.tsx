'use client'

import { Search } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import { Button } from './ui/button.tsx'
import { Input } from './ui/input.tsx'

export function SearchForm({ initial = '' }: { initial?: string }) {
  const router = useRouter()
  const [q, setQ] = useState(initial)
  const submit = (e: FormEvent): void => {
    e.preventDefault()
    const t = q.trim()
    router.push(t ? `/?q=${encodeURIComponent(t)}` : '/')
  }
  return (
    <form role="search" onSubmit={submit} className="flex w-full gap-2">
      <label htmlFor="q" className="sr-only">Buscar jogo de tabuleiro</label>
      <Input id="q" name="q" type="search" value={q} onChange={(e) => setQ(e.target.value)} maxLength={100} placeholder="Busque um jogo: Catan, Carcassonne…" autoComplete="off" />
      <Button type="submit"><Search aria-hidden className="size-4" />Buscar</Button>
    </form>
  )
}
