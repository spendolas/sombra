/**
 * A curve as text, both ways: the four numbers of a CSS cubic-bezier, or an SVG path when it has
 * more points. Every message thrown here is shown to the user.
 */
import { MAX_POINTS, curveBeziers, normalizeCurve, type CurvePoint, type Offset } from './curve'

const EPS = 1e-4
const CSS_NAMES: Record<string, string> = {
  'linear': '0 0 1 1', 'ease': '.25 .1 .25 1', 'ease-in': '.42 0 1 1', 'ease-out': '0 0 .58 1', 'ease-in-out': '.42 0 .58 1',
}
const NUMBER = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[-+]?\\d+)?'
const UNREADABLE = 'This path can\'t be read.', BACKWARDS = 'The line must run from left to right.'

/** The curve that a pasted text describes. Throws an Error that says what is wrong with it. */
export function parseCurve(input: string): CurvePoint[] {
  const text = (/\bd\s*=\s*["']([^"']+)["']/.exec(input)?.[1] ?? input).trim()
  if (/^m/i.test(text)) return parsePath(text)
  const four = CSS_NAMES[text.toLowerCase()] ?? text.replace(/^cubic-bezier/i, '')
  const n = (four.match(new RegExp(NUMBER, 'gi')) ?? []).map(Number)
  if (n.length !== 4 || /[a-z]/i.test(four.replace(new RegExp(NUMBER, 'gi'), ''))) throw new Error('Needs four numbers, or an SVG path.')
  if (n[0] < 0 || n[0] > 1 || n[2] < 0 || n[2] > 1) throw new Error('The first and third numbers must be from 0 to 1.')
  return normalizeCurve([{ x: 0, y: 0, kind: 'smooth', out: [n[0], n[1]] }, { x: 1, y: 1, kind: 'smooth', in: [n[2] - 1, n[3] - 1] }])
}

function parsePath(text: string): CurvePoint[] {
  const tokens = text.match(new RegExp(`${NUMBER}|[a-z]`, 'gi')) ?? []
  const lines: Array<{ from: Offset; c1?: Offset; c2?: Offset; to: Offset }> = []
  let i = 0, at: Offset = [0, 0], start: Offset | undefined, cmd = ''
  const num = () => { const v = Number(tokens[i++]); if (!Number.isFinite(v)) throw new Error(UNREADABLE); return v }
  while (i < tokens.length) {
    if (/^[a-z]$/i.test(tokens[i])) cmd = tokens[i++]
    const relative = cmd === cmd.toLowerCase(), [ox, oy] = relative ? at : [0, 0]
    const pair = (): Offset => { const x = num() + ox; return [x, num() + oy] }
    let c1: Offset | undefined, c2: Offset | undefined, to: Offset
    switch (cmd.toUpperCase()) {
      case 'M':
        if (start) throw new Error('Paste one line at a time.')
        at = start = pair()
        cmd = relative ? 'l' : 'L'
        continue
      case 'C': c1 = pair(); c2 = pair(); to = pair(); break
      case 'S': { const last = lines[lines.length - 1]?.c2 ?? at; c1 = [2 * at[0] - last[0], 2 * at[1] - last[1]]; c2 = pair(); to = pair(); break }
      case 'L': to = pair(); break
      case 'H': to = [num() + ox, at[1]]; break
      case 'V': to = [at[0], num() + oy]; break
      default: throw new Error(UNREADABLE)
    }
    lines.push({ from: at, c1, c2, to })
    at = to
  }
  if (!start || !lines.length) throw new Error(UNREADABLE)
  if (lines.length >= MAX_POINTS) throw new Error(`A curve holds up to ${MAX_POINTS} points.`)

  // A path already in 0-1 is a curve as it stands; any other is a drawing, with y pointing down.
  const ends = [start, ...lines.map((l) => l.to)], ys = ends.map((p) => p[1])
  const x0 = start[0], w = at[0] - x0, lo = Math.min(...ys), h = Math.max(...ys) - lo || 1
  if (w <= 0) throw new Error(BACKWARDS)
  const ready = Math.abs(x0) < 1e-3 && Math.abs(w - 1) < 1e-3 && lo > -1e-3 && Math.max(...ys) < 1 + 1e-3
  const fit = (p: Offset): Offset => ready ? p : [(p[0] - x0) / w, 1 - (p[1] - lo) / h]

  const pts: CurvePoint[] = [{ x: 0, y: fit(start)[1], kind: 'corner' }]
  for (const l of lines) {
    const a = fit(l.from), b = fit(l.to), prev = pts[pts.length - 1]
    const next: CurvePoint = { x: b[0], y: b[1], kind: 'corner' }
    if (b[0] < a[0] - EPS) throw new Error(BACKWARDS)
    if (l.c1 && l.c2) {
      const c1 = fit(l.c1), c2 = fit(l.c2)
      if (c1[0] < a[0] - EPS || c2[0] > b[0] + EPS) throw new Error(BACKWARDS)
      prev.out = [c1[0] - a[0], c1[1] - a[1]]
      next.in = [c2[0] - b[0], c2[1] - b[1]]
    }
    pts.push(next)
  }
  for (const p of pts) {
    if (!p.in || !p.out) continue
    const [ix, iy] = p.in, [ox, oy] = p.out
    if (Math.abs(ix * oy - iy * ox) <= 0.01 * Math.hypot(ix, iy) * Math.hypot(ox, oy) && ix * ox + iy * oy <= 0) p.kind = 'smooth'
  }
  return normalizeCurve(pts)
}

/** The curve as text that parseCurve reads back. */
export function curveText(pts: CurvePoint[]): string {
  const f = (n: number) => String(Number(n.toFixed(3)))
  const pair = (p: Offset) => p.map(f).join(',')
  const lines = curveBeziers(pts)
  if (pts.length === 2 && pts[0].y === 0 && pts[1].y === 1 && !lines[0].flat) return [...lines[0].c1, ...lines[0].c2].map(f).join(', ')
  let d = `M${pair([pts[0].x, pts[0].y])}`
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i], l = lines.find((z) => z.i === i - 1)
    if (!l) d += ` V${f(p.y)}`
    else if (l.flat) d += ` H${f(p.x)} V${f(p.y)}`
    else d += ` C${pair(l.c1)} ${pair(l.c2)} ${pair([p.x, p.y])}`
  }
  return d
}
