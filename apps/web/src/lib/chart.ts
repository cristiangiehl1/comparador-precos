export interface Point { at: string; effectivePriceCents: number; available: boolean }
export interface Series { label: string; points: Point[] }

export interface ChartLine { label: string; path: string; lastX: number; lastY: number; color: number }
export interface Chart { width: number; height: number; lines: ChartLine[]; yTicks: { y: number; cents: number }[]; xTicks: { x: number; at: string }[] }

const PAD = { l: 64, r: 16, t: 12, b: 28 }

/**
 * Séries "em degrau" (o preço vale até a próxima mudança), com escala comum a todas as lojas.
 * Ponto indisponível ENCERRA a linha (o preço antigo não é mais oferta); disponível de novo, começa um novo trecho.
 * O trecho final disponível se estende até `now` (o preço continua valendo).
 */
export function buildChart(series: Series[], now: Date, width = 720, height = 260): Chart {
  const sorted = series.map((s) => ({ ...s, points: [...s.points].sort((a, b) => a.at.localeCompare(b.at)) })).filter((s) => s.points.some((p) => p.available))
  if (sorted.length === 0) return { width, height, lines: [], yTicks: [], xTicks: [] }

  const times = sorted.flatMap((s) => s.points.map((p) => Date.parse(p.at)))
  const t0 = Math.min(...times)
  const t1 = Math.max(Math.max(...times), now.getTime())
  const prices = sorted.flatMap((s) => s.points.filter((p) => p.available).map((p) => p.effectivePriceCents))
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

  const lines = sorted.map((s, i): ChartLine => {
    const cmds: string[] = []
    let lastX = 0
    let lastY = 0
    let open = false
    for (const [k, p] of s.points.entries()) {
      const px = x(Date.parse(p.at))
      if (p.available) {
        const py = y(p.effectivePriceCents)
        cmds.push(open ? `H${r(px)} V${r(py)}` : `M${r(px)} ${r(py)}`)
        open = true
        lastY = py
        lastX = px
      } else if (open) {
        cmds.push(`H${r(px)}`) // a linha termina quando a oferta ficou indisponível
        lastX = px
        open = false
      }
      if (k === s.points.length - 1 && open) {
        cmds.push(`H${r(x(t1))}`) // ainda disponível: o preço continua valendo até agora
        lastX = x(t1)
      }
    }
    return { label: s.label, path: cmds.join(' '), lastX: r(lastX), lastY: r(lastY), color: i }
  })

  const yTicks = [0, 1, 2, 3].map((i) => {
    const cents = Math.round(lo + ((hi - lo) * i) / 3)
    return { y: r(y(cents)), cents }
  })
  const xTicks = [t0, t0 + (t1 - t0) / 2, t1].map((t) => ({ x: r(x(t)), at: new Date(t).toISOString() }))
  return { width, height, lines, yTicks, xTicks }
}

/** Rótulos únicos: várias ofertas da mesma loja viram "loja (1)", "loja (2)" (legenda, aria-label e chaves React). */
export function uniqueLabels(ids: string[]): string[] {
  const total = new Map<string, number>()
  for (const id of ids) total.set(id, (total.get(id) ?? 0) + 1)
  const seen = new Map<string, number>()
  return ids.map((id) => {
    if ((total.get(id) ?? 0) < 2) return id
    const n = (seen.get(id) ?? 0) + 1
    seen.set(id, n)
    return `${id} (${n})`
  })
}
