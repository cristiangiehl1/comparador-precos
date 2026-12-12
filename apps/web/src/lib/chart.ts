export interface Point { at: string; effectivePriceCents: number; available: boolean }
export interface Series { label: string; points: Point[] }

export interface ChartLine { label: string; path: string; lastX: number; lastY: number; color: number }
export interface Chart { width: number; height: number; lines: ChartLine[]; yTicks: { y: number; cents: number }[]; xTicks: { x: number; at: string }[] }

const PAD = { l: 64, r: 16, t: 12, b: 28 }

/**
 * Séries "em degrau" (o preço vale até a próxima mudança), com escala comum a todas as lojas.
 * Só entram pontos disponíveis; o último ponto é estendido até `now` (o preço continua valendo).
 */
export function buildChart(series: Series[], now: Date, width = 720, height = 260): Chart {
  const usable = series.map((s) => ({ ...s, points: s.points.filter((p) => p.available).sort((a, b) => a.at.localeCompare(b.at)) })).filter((s) => s.points.length > 0)
  if (usable.length === 0) return { width, height, lines: [], yTicks: [], xTicks: [] }

  const times = usable.flatMap((s) => s.points.map((p) => Date.parse(p.at)))
  const t0 = Math.min(...times)
  const t1 = Math.max(Math.max(...times), now.getTime())
  const prices = usable.flatMap((s) => s.points.map((p) => p.effectivePriceCents))
  let lo = Math.min(...prices)
  let hi = Math.max(...prices)
  if (lo === hi) { lo = Math.max(0, lo - 100); hi = hi + 100 } // evita escala degenerada
  const pad = Math.round((hi - lo) * 0.08)
  lo = Math.max(0, lo - pad)
  hi += pad

  const w = width - PAD.l - PAD.r
  const h = height - PAD.t - PAD.b
  const x = (t: number): number => PAD.l + (t1 === t0 ? w / 2 : ((t - t0) / (t1 - t0)) * w)
  const y = (c: number): number => PAD.t + h - ((c - lo) / (hi - lo)) * h
  const r = (n: number): number => Math.round(n * 10) / 10

  const lines = usable.map((s, i): ChartLine => {
    const pts = s.points.map((p) => ({ x: x(Date.parse(p.at)), y: y(p.effectivePriceCents) }))
    const last = pts[pts.length - 1]!
    const cmds = [`M${r(pts[0]!.x)} ${r(pts[0]!.y)}`]
    for (let k = 1; k < pts.length; k++) cmds.push(`H${r(pts[k]!.x)}`, `V${r(pts[k]!.y)}`)
    cmds.push(`H${r(x(t1))}`)
    return { label: s.label, path: cmds.join(' '), lastX: r(x(t1)), lastY: r(last.y), color: i }
  })

  const yTicks = [0, 1, 2, 3].map((i) => {
    const cents = Math.round(lo + ((hi - lo) * i) / 3)
    return { y: r(y(cents)), cents }
  })
  const xTicks = [t0, t0 + (t1 - t0) / 2, t1].map((t) => ({ x: r(x(t)), at: new Date(t).toISOString() }))
  return { width, height, lines, yTicks, xTicks }
}
