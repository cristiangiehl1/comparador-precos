import type { PriceHistoryResponse } from '@comparador/api-contract'
import { buildChart, uniqueLabels } from '../lib/chart.ts'
import { formatBRL, formatDate } from '../lib/format.ts'

const COLORS = ['oklch(0.42 0.14 265)', 'oklch(0.55 0.17 150)', 'oklch(0.6 0.18 40)', 'oklch(0.5 0.2 330)', 'oklch(0.5 0.1 210)']

/** Gráfico em degrau, renderizado no servidor (SVG, sem JavaScript no cliente), com tabela equivalente para leitores de tela. */
export function PriceChart({ history, now }: { history: PriceHistoryResponse; now: Date }) {
  const labels = uniqueLabels(history.series.map((s) => s.storeId))
  const series = history.series.map((s, i) => ({ label: labels[i]!, points: s.points.map((p) => ({ at: p.at, effectivePriceCents: p.effectivePriceCents, available: p.available })) }))
  const chart = buildChart(series, now)
  if (chart.lines.length === 0) return <p className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">Ainda não há histórico de preço para este jogo.</p>
  const summary = chart.lines.map((l) => l.label).join(', ')
  const hint = history.truncated ? ' Mostrando só as mudanças mais recentes.' : ''
  return (
    <figure>
      <svg role="img" aria-label={`Histórico de preço dos últimos ${history.days} dias. Lojas: ${summary}.${hint}`} viewBox={`0 0 ${chart.width} ${chart.height}`} className="h-auto w-full">
        {chart.yTicks.map((t, i) => (
          <g key={i}>
            <line x1={64} x2={chart.width - 16} y1={t.y} y2={t.y} stroke="var(--border)" />
            <text x={58} y={t.y + 4} textAnchor="end" fontSize="11" fill="var(--muted-foreground)">{formatBRL(t.cents)}</text>
          </g>
        ))}
        {chart.xTicks.map((t, i) => (
          <text key={i} x={t.x} y={chart.height - 8} textAnchor={i === 0 ? 'start' : i === chart.xTicks.length - 1 ? 'end' : 'middle'} fontSize="11" fill="var(--muted-foreground)">{formatDate(t.at)}</text>
        ))}
        {chart.lines.map((l) => (
          <g key={l.label}>
            <path d={l.path} fill="none" stroke={COLORS[l.color % COLORS.length]} strokeWidth="2" strokeLinejoin="round" />
            <circle cx={l.lastX} cy={l.lastY} r="3.5" fill={COLORS[l.color % COLORS.length]} />
          </g>
        ))}
      </svg>
      <figcaption className="mt-2 flex flex-wrap gap-4 text-sm text-muted-foreground">
        {chart.lines.map((l) => (
          <span key={l.label} className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block h-0.5 w-4" style={{ background: COLORS[l.color % COLORS.length] }} />{l.label}</span>
        ))}
      </figcaption>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer font-medium">Ver os dados em tabela</summary>
        <table className="mt-2 w-full text-left">
          <caption className="sr-only">Mudanças de preço por loja</caption>
          <thead><tr><th scope="col" className="py-1 pr-4">Loja</th><th scope="col" className="py-1 pr-4">Data</th><th scope="col" className="py-1">Preço</th></tr></thead>
          <tbody>
            {history.series.flatMap((s, si) => s.points.filter((p) => p.available).map((p) => (
              <tr key={`${si}${p.at}`} className="border-t"><td className="py-1 pr-4">{labels[si]}</td><td className="py-1 pr-4">{formatDate(p.at)}</td><td className="py-1">{formatBRL(p.effectivePriceCents)}</td></tr>
            )))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}
