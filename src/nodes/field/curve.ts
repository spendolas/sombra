/**
 * Editable 0-1 curve: the one reader of stored points, shared by codegen, the editor and the
 * preset thumbnails, so what is drawn is what the shader computes.
 */
import type { IRExpr, IRStmt } from '../../compiler/ir/types'
import { assign, binary, call, declare, literal, variable } from '../../compiler/ir/types'

/** smooth: the line flows through. corner: it turns sharply. step: the value holds flat, then jumps here. */
export type PointKind = 'smooth' | 'corner' | 'step'
/** `in` / `out`: bezier handles left and right of the point, as offsets from it. Absent = automatic. */
export interface CurvePoint { x: number; y: number; kind: PointKind; in?: Offset; out?: Offset }
export type Offset = [number, number]

export const MAX_POINTS = 32
export const DEFAULT_CURVE: CurvePoint[] = [{ x: 0, y: 0, kind: 'corner' }, { x: 1, y: 1, kind: 'corner' }]

/** How far a handle may leave the graph: lowest and highest y. */
export const HANDLE_Y = [-1, 2] as const

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** A stored handle on side `sign` (-1 left, 1 right), kept on its side and near the graph; undefined if unusable. */
function offset(raw: unknown, y: number, sign: number): Offset | undefined {
  if (!Array.isArray(raw) || !Number.isFinite(raw[0]) || !Number.isFinite(raw[1])) return undefined
  return [sign * clamp01(sign * raw[0]), Math.min(HANDLE_Y[1], Math.max(HANDLE_Y[0], y + raw[1])) - y]
}

/** Usable points, sorted, ends pinned to x = 0 and 1. Anything unusable falls back to the straight line. */
export function normalizeCurve(raw: unknown): CurvePoint[] {
  if (!Array.isArray(raw)) return DEFAULT_CURVE
  const pts = raw.slice(0, MAX_POINTS).flatMap((p): CurvePoint[] => {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return []
    const y = clamp01(p.y), left = offset(p.in, y, -1), right = offset(p.out, y, 1)
    return [{
      x: clamp01(p.x), y, kind: p.kind === 'corner' || p.kind === 'step' ? p.kind : 'smooth',
      ...(left && { in: left }), ...(right && { out: right }),
    }]
  }).sort((a, b) => a.x - b.x)
  if (pts.length < 2) return DEFAULT_CURVE
  pts[0] = { ...pts[0], x: 0 }
  pts[pts.length - 1] = { ...pts[pts.length - 1], x: 1 }
  return pts
}

/** One piece: y = ((c3 s + c2) s + c1) s + c0, s = (t - x0) / (x1 - x0). */
export interface Segment { x0: number; x1: number; c: [number, number, number, number] }

/** The line from point `i` to the next, as a bezier. flat: it holds a's value, then jumps at b. */
export interface Bezier { i: number; a: CurvePoint; b: CurvePoint; c1: Offset; c2: Offset; flat: boolean; auto: boolean }

const EPS = 1e-4
/** Largest gap between a bezier and the pieces that stand in for it: about a quarter of one 8-bit level. */
const TOLERANCE = 0.001

export function curveBeziers(pts: CurvePoint[]): Bezier[] {
  const slope = (i: number) => {
    const dx = pts[i + 1].x - pts[i].x
    return dx < EPS ? 0 : (pts[i + 1].y - pts[i].y) / dx
  }
  // Slope through a smooth point: flat at an end or a peak, else the harmonic mean (never overshoots).
  const smoothSlope = (i: number) => {
    if (i === 0 || i === pts.length - 1) return 0
    const a = slope(i - 1), b = slope(i)
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b)
  }
  const out: Bezier[] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], h = b.x - a.x
    if (h < EPS) continue
    if (b.kind === 'step') { out.push({ i, a, b, c1: [a.x, a.y], c2: [b.x, a.y], flat: true, auto: true }); continue }
    const d = b.y - a.y
    // At a corner the piece leaves in the direction that keeps it a plain bend from its smooth end.
    const bend = (other: number) => { const m = 2 * d - other; return d >= 0 ? Math.min(3 * d, Math.max(0, m)) : Math.max(3 * d, Math.min(0, m)) }
    const aSmooth = a.kind === 'smooth', bSmooth = b.kind === 'smooth'
    const m0 = aSmooth ? smoothSlope(i) * h : bSmooth ? bend(smoothSlope(i + 1) * h) : d
    const m1 = bSmooth ? smoothSlope(i + 1) * h : aSmooth ? bend(m0) : d
    // A handle reaches at most to the neighbouring point, so the curve never folds back.
    const at = (p: CurvePoint, o: Offset | undefined, dx: number, dy: number): Offset => {
      if (!o) return [p.x + dx, p.y + dy]
      const k = Math.abs(o[0]) > h ? h / Math.abs(o[0]) : 1
      return [p.x + o[0] * k, p.y + o[1] * k]
    }
    out.push({ i, a, b, c1: at(a, a.out, h / 3, m0 / 3), c2: at(b, b.in, -h / 3, -m1 / 3), flat: false, auto: !a.out && !b.in })
  }
  return out
}

/** A bezier's point at its own parameter s. */
export function bezierAt({ a, b, c1, c2 }: Bezier, s: number): Offset {
  const q = 1 - s, w = [q * q * q, 3 * q * q * s, 3 * q * s * s, s * s * s]
  return [w[0] * a.x + w[1] * c1[0] + w[2] * c2[0] + w[3] * b.x, w[0] * a.y + w[1] * c1[1] + w[2] * c2[1] + w[3] * b.y]
}

/** The parameter where a bezier reaches x. x never runs backwards, so halving finds it. */
export function bezierParam(z: Bezier, x: number): number {
  let lo = 0, hi = 1
  for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (bezierAt(z, m)[0] < x) lo = m; else hi = m }
  return (lo + hi) / 2
}

/** Cubics in x that follow a bezier within TOLERANCE, each through four of its points. */
function fitBezier(z: Bezier, s0 = 0, s1 = 1, depth = 0): Segment[] {
  const [x0, y0] = bezierAt(z, s0), [x1, y3] = bezierAt(z, s1), w = x1 - x0
  if (w < EPS) return []
  const y = (t: number) => bezierAt(z, bezierParam(z, x0 + w * t))[1]
  const y1 = y(1 / 3), y2 = y(2 / 3)
  const c: Segment['c'] = [y0, (-11 * y0 + 18 * y1 - 9 * y2 + 2 * y3) / 2, (18 * y0 - 45 * y1 + 36 * y2 - 9 * y3) / 2, (-9 * y0 + 27 * y1 - 27 * y2 + 9 * y3) / 2]
  const off = Math.max(...[0.05, 0.17, 0.5, 0.83, 0.95].map((t) => Math.abs(((c[3] * t + c[2]) * t + c[1]) * t + c[0] - y(t))))
  const mid = (s0 + s1) / 2, xm = bezierAt(z, mid)[0]
  if (off < TOLERANCE || depth > 7 || xm - x0 < 2 * EPS || x1 - xm < 2 * EPS) return [{ x0, x1, c }]
  return [...fitBezier(z, s0, mid, depth + 1), ...fitBezier(z, mid, s1, depth + 1)]
}

export function curveSegments(pts: CurvePoint[]): Segment[] {
  return curveBeziers(pts).flatMap((z): Segment[] => {
    const { a, b, c1, c2 } = z
    if (z.flat) return [{ x0: a.x, x1: b.x, c: [a.y, 0, 0, 0] }]
    if (!z.auto) return fitBezier(z)
    // Automatic handles sit at a third of the way, so the bezier already is a cubic in x.
    const d = b.y - a.y, m0 = 3 * (c1[1] - a.y), m1 = 3 * (b.y - c2[1])
    return [{ x0: a.x, x1: b.x, c: [a.y, m0, 3 * d - 2 * m0 - m1, m0 + m1 - 2 * d] }]
  })
}

export function evalCurve(pts: CurvePoint[], t: number, segs = curveSegments(pts)): number {
  let y = pts[0].y
  for (const { x0, x1, c } of segs) {
    if (t < x0 + EPS) break
    const s = clamp01((t - x0) / (x1 - x0))
    y = ((c[3] * s + c[2]) * s + c[1]) * s + c[0]
  }
  const last = pts[pts.length - 1]
  return clamp01(t >= 1 && last.kind === 'step' ? last.y : y)
}

/** Statements that leave curve(t) in `out`. Same pieces as evalCurve. */
export function curveStatements(pts: CurvePoint[], t: IRExpr, out: string): IRStmt[] {
  const f = (n: number) => literal('float', Number(n.toFixed(6)))
  const stmts: IRStmt[] = [declare(out, 'float', f(pts[0].y))]
  for (const { x0, x1, c } of curveSegments(pts)) {
    const s = call('clamp', [binary('/', binary('-', t, f(x0), 'float'), f(x1 - x0), 'float'), f(0), f(1)], 'float')
    const poly = [c[2], c[1], c[0]].reduce<IRExpr>((acc, k) => binary('+', binary('*', acc, s, 'float'), f(k), 'float'), f(c[3]))
    stmts.push(assign(out, call('mix', [variable(out), poly, call('step', [f(x0 + EPS), t], 'float')], 'float')))
  }
  stmts.push(assign(out, call('clamp', [variable(out), f(0), f(1)], 'float')))
  return stmts
}

// --- Presets -----------------------------------------------------------------

const KIND = { s: 'smooth', c: 'corner', p: 'step' } as const
/** "x,y,k" triples: k = s(mooth) | c(orner) | (ste)p. */
const parse = (text: string): CurvePoint[] => text.split(' ').map((t) => {
  const [x, y, k] = t.split(',')
  return { x: Number(x), y: Number(y), kind: KIND[k as keyof typeof KIND] }
})
const steps = (n: number): CurvePoint[] => [
  { x: 0, y: 0, kind: 'corner' },
  ...Array.from({ length: n }, (_, i): CurvePoint => ({ x: i / n, y: (i + 1) / n, kind: 'step' })),
  { x: 1, y: 1, kind: 'corner' },
]
const ripples: CurvePoint[] = Array.from({ length: 10 }, (_, i) => ({ x: i / 9, y: i % 2 ? i / 9 : 0, kind: 'smooth' }))
const flip = (pts: CurvePoint[]): CurvePoint[] => pts.map((p) => ({ ...p, y: 1 - p.y }))

const LINEAR = parse('0,0,c 1,1,c'), SMOOTH = parse('0,0,s 1,1,s')
const HARD = parse('0,0,c 0,1,p 1,1,c'), SOFT = parse('0,0,s 0.3,1,s 1,1,s')

export const CURVE_PRESETS: Array<{ group: string; items: Array<{ name: string; points: CurvePoint[] }> }> = [
  { group: 'Fades', items: [
    { name: 'Linear', points: LINEAR },
    { name: 'Smooth', points: SMOOTH },
    { name: 'Smoother', points: parse('0,0,s 0.25,0.1,s 0.75,0.9,s 1,1,s') },
    { name: 'Ease In', points: parse('0,0,s 1,1,c') },
    { name: 'Ease Out', points: parse('0,0,c 1,1,s') },
    { name: 'Sharp', points: parse('0,0,s 0.6,0.13,s 1,1,c') },
    { name: 'Broad', points: parse('0,0,c 0.4,0.87,s 1,1,s') },
    { name: 'Bounce', points: parse('0,0,s 0.364,1,c 0.545,0.75,s 0.727,1,c 0.818,0.94,s 0.909,1,c 1,1,c') },
  ] },
  { group: 'Edges', items: [
    { name: 'Hard Edge', points: HARD },
    { name: 'Soft Edge', points: SOFT },
    { name: 'Plateau', points: parse('0,0,c 0.5,1,c 1,1,c') },
    { name: 'Small Core', points: parse('0,0,c 0.55,0,s 0.7,1,s 1,1,c') },
  ] },
  { group: 'Rings', items: [
    { name: 'Ring', points: parse('0,0,s 0.5,1,s 1,0,s') },
    { name: 'Thin Ring', points: parse('0,0,c 0.2,0,s 0.35,1,s 0.5,0,s 1,0,c') },
    { name: 'Two Rings', points: parse('0,0,s 0.25,1,s 0.5,0,s 0.75,1,s 1,0,s') },
    { name: 'Ripples', points: ripples },
  ] },
  { group: 'Steps', items: [2, 3, 5, 8].map((n) => ({ name: `${n} Steps`, points: steps(n) })) },
  { group: 'Holes', items: [
    { name: 'Hole', points: flip(LINEAR) },
    { name: 'Smooth Hole', points: flip(SMOOTH) },
    { name: 'Hard Hole', points: flip(HARD) },
    { name: 'Soft Hole', points: flip(SOFT) },
  ] },
]

/** The preset these points are, or null once they have been edited. */
export function presetName(pts: CurvePoint[]): string | null {
  if (pts.some((p) => p.in || p.out)) return null
  const key = (p: CurvePoint[]) => p.map((q) => `${q.x.toFixed(3)},${q.y.toFixed(3)},${q.kind}`).join(' ')
  const k = key(pts)
  for (const g of CURVE_PRESETS) for (const p of g.items) if (key(p.points) === k) return p.name
  return null
}
