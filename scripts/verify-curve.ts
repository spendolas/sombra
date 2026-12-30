/**
 * Curve maths, offline: the pieces the shader draws follow the true bezier, and coordinates
 * survive the trip to text and back. The true bezier is solved here on its own, not by curve.ts.
 *
 * Run: npm run verify:curve
 */
import { test, run, assert } from './blur-bakeoff/lib/test-util'
import { CURVE_PRESETS, curveBeziers, curveSegments, evalCurve, normalizeCurve, type CurvePoint } from '../src/nodes/field/curve'
import { curveText, parseCurve } from '../src/nodes/field/curve-text'

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
/** CSS cubic-bezier at x, by halving. */
const css = ([a, b, c, d]: number[], x: number) => {
  const at = (p: number, q: number, s: number) => 3 * p * s * (1 - s) ** 2 + 3 * q * s * s * (1 - s) + s ** 3
  let lo = 0, hi = 1
  for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (at(a, c, m) < x) lo = m; else hi = m }
  return clamp01(at(b, d, lo))
}
const xs = Array.from({ length: 997 }, (_, i) => (i + 0.5) / 997)
const gap = (p: CurvePoint[], q: CurvePoint[]) => Math.max(...xs.map((x) => Math.abs(evalCurve(p, x) - evalCurve(q, x))))
const fails = (text: string) => { try { parseCurve(text) } catch (e) { return (e as Error).message } return null }

for (const n of [[0.25, 0.1, 0.25, 1], [0.83, 0, 0.17, 1], [0.34, 1.56, 0.64, 1], [0.7, -0.6, 0.3, 1.6], [0, 1, 0, 1], [1, 0, 0, 1], [0, 0, 1, 1], [1, 0, 1, 0], [0.05, 0.9, 0.95, 0.1]]) {
  test(`cubic-bezier(${n}) is drawn as CSS draws it`, () => {
    const pts = parseCurve(n.join(', ')), segs = curveSegments(pts)
    const off = Math.max(...xs.map((x) => Math.abs(evalCurve(pts, x, segs) - css(n, x))))
    assert(off < 0.004, `off by ${off.toFixed(4)}`)
    assert(segs.length <= 24, `${segs.length} pieces`)
    assert(segs.every((s, i) => i === 0 || Math.abs(s.x0 - segs[i - 1].x1) < 1e-9), 'there is a hole between two pieces')
  })
}
test('a bent curve takes several pieces; every preset keeps one piece per line', () => {
  assert(curveSegments(parseCurve('0.83, 0, 0.17, 1')).length > 1, 'the fit never ran')
  for (const p of CURVE_PRESETS.flatMap((g) => g.items)) assert(curveSegments(p.points).length === curveBeziers(p.points).length, p.name)
})
for (const p of CURVE_PRESETS.flatMap((g) => g.items)) test(`${p.name} survives copy and paste`, () => {
  const d = gap(p.points, parseCurve(curveText(p.points)))
  // Three decimals move a jump by up to 0.0005, which a sample can land in.
  assert(d < 0.004 || p.points.some((q) => q.kind === 'step') && xs.filter((x) => Math.abs(evalCurve(p.points, x) - evalCurve(parseCurve(curveText(p.points)), x)) > 0.004).length <= p.points.length, `off by ${d}`)
})
test('every way of writing the same four numbers reads the same', () => {
  const want = curveText(parseCurve('0.42, 0, 0.58, 1'))
  assert(want === '0.42, 0, 0.58, 1', want)
  for (const t of ['cubic-bezier(.42,0,.58,1)', '[0.42, 0, 0.58, 1.0]', ' .42 0 .58 1 ', 'ease-in-out', 'cubic-bezier( 0.42 , 0 , 0.58 , 1 );', 'M0,0 C0.42,0 0.58,1 1,1', 'm0 0c.42 0 .58 1 1 1']) assert(curveText(parseCurve(t)) === want, t)
})
test('a drawing is fitted to the graph, right way up', () => {
  assert(curveText(parseCurve('M0 100 C50 100 50 0 100 0')) === '0.5, 0, 0.5, 1', curveText(parseCurve('M0 100 C50 100 50 0 100 0')))
  const step = parseCurve('<svg><path fill="none" d="M10 50H60V0H110"/></svg>')
  assert(evalCurve(step, 0.4) === 0 && evalCurve(step, 0.6) === 1, 'the jump is not where the drawing has it')
})
test('what cannot be a curve is refused with a reason', () => {
  for (const t of ['', '1, 2, 3', '0.1, 0, 0.5, 1, 0.3', 'hello', '1.2, 0, 0, 1', '0, 0, -0.1, 1', 'M0,0 C', 'M0,0', 'M0,0 L1,1 M0,0 L1,1', 'M0,0 L0.8,1 L0.4,0 L1,1', 'M0,0 C-1,0 0,1 1,1', 'M0 0 A1 1 0 0 0 1 1', 'M1,0 L0,1', 'steps(4, end)']) assert(!!fails(t), `accepted: ${t}`)
})
test('unusable stored handles are dropped, long ones stop at the next point', () => {
  const p = normalizeCurve([{ x: 0, y: 0, kind: 'smooth', out: [NaN, 1] }, { x: 1, y: 1, kind: 'smooth', in: 'x' }])
  assert(!p[0].out && !p[1].in, 'kept a bad handle')
  const q = normalizeCurve([{ x: 0, y: 0, kind: 'corner', out: [0.9, 0.9] }, { x: 0.3, y: 1, kind: 'corner' }, { x: 1, y: 0, kind: 'corner', in: [0.5, 9] }])
  const [a, b] = curveBeziers(q)
  assert(Math.abs(a.c1[0] - 0.3) < 1e-9 && b.c2[0] <= 1 && b.c2[1] <= 2, JSON.stringify([a.c1, b.c2]))
})
run('curve')
