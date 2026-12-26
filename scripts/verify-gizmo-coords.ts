/**
 * verify-gizmo-coords — round-trip check for the gizmo px↔screen coord mapping.
 *
 * The overlay maps control-point px (relative to the anchor) to preview-screen
 * pixels and back; the two functions MUST be exact inverses or dragging a
 * handle would drift. Part of the repo's script-based test suite (no unit
 * framework): run with `npx tsx scripts/verify-gizmo-coords.ts`.
 */
import { pointPxToScreen, screenToPointPx, uvToScreen, screenToUv, footprintAxes, aspectAt } from '../src/utils/gizmo-coords'

const rects = [
  { left: 0, top: 0, width: 800, height: 600 },
  { left: 120.5, top: -40.25, width: 640, height: 360 },
  { left: -300, top: 200, width: 1920, height: 1080 },
]
const anchors: Array<[number, number]> = [
  [0.5, 0.5], [0, 0], [1, 0], [0, 1], [1, 1], [0.25, 0.75],
]
const points: Array<[number, number]> = [
  [0, 0], [40, 40], [-120, 60], [512.5, -0.5], [1000, 1000],
]

const EPS = 1e-6
let passed = 0
let failed = 0

for (const rect of rects) {
  for (const anchor of anchors) {
    for (const [px, py] of points) {
      const screen = pointPxToScreen(px, py, rect, anchor)
      const back = screenToPointPx(screen.x, screen.y, rect, anchor)
      if (Math.abs(back.x - px) <= EPS && Math.abs(back.y - py) <= EPS) {
        passed++
      } else {
        failed++
        console.error(`  [FAIL] rect=${JSON.stringify(rect)} anchor=${anchor} px=(${px},${py}) → back=(${back.x},${back.y})`)
      }
    }
  }
}

// The outline of a radial or diamond gradient must lie where the shader's field is 1.
// `field` is the maths of gradient.ts, on the points' own coordinates (y up).
type V = { x: number; y: number }
const field = (d: V, u: V, aspect: number): V => {
  const l = Math.hypot(u.x, u.y)
  return { x: (d.x * u.x + d.y * u.y) / (l * l), y: (-d.x * u.y + d.y * u.x) / (l * l * aspect) }
}
let square = 0
for (const rect of rects) for (const space of ['px', 'uv'] as const) for (const [ex, ey] of [[0.4, 0], [0.2, 0.3], [-0.1, 0.45]]) for (const aspect of [1, 0.4, 2.5]) {
  const toScreen = (p: V) => (space === 'uv' ? uvToScreen(p.x, p.y, rect) : pointPxToScreen(p.x, p.y, rect, [0.5, 0.5]))
  const back = (p: V) => { if (space === 'px') return screenToPointPx(p.x, p.y, rect, [0.5, 0.5]); const { u, v } = screenToUv(p.x, p.y, rect); return { x: u, y: v } }
  const C = { x: 0.5, y: 0.45 }, k = space === 'px' ? 300 : 1, u = { x: ex * k, y: ey * k }
  const cs = toScreen(C), axes = footprintAxes(cs, toScreen({ x: C.x + u.x, y: C.y + u.y }), space, rect)
  if (Math.abs(axes.along.x * axes.across.x + axes.along.y * axes.across.y) < 1e-6) square++
  let ok = true
  for (let i = 0; i < 16; i++) {
    const c = Math.cos(i), s = Math.sin(i)
    const p = back({ x: cs.x + axes.along.x * c + axes.across.x * aspect * s, y: cs.y + axes.along.y * c + axes.across.y * aspect * s })
    const f = field({ x: p.x - C.x, y: p.y - C.y }, u, aspect)
    if (Math.abs(Math.hypot(f.x, f.y) - 1) > 1e-6) ok = false
  }
  // Dragging the side handle to where it already is changes nothing.
  const at = aspectAt({ x: cs.x + axes.across.x * aspect, y: cs.y + axes.across.y * aspect }, cs, axes)
  if (at === null || Math.abs(at - aspect) > 1e-6) ok = false
  if (ok) passed++
  else { failed++; console.error(`  [FAIL] footprint ${space} ${JSON.stringify(rect)} end=(${ex},${ey}) aspect=${aspect}`) }
}
// If every case had a right angle on screen, the stretched ones were not tested.
if (square === 54) { failed++; console.error('  [FAIL] no stretched case was exercised') }

console.log('='.repeat(60))
console.log(`  SUMMARY: ${passed} passed, ${failed} failed out of ${passed + failed} cases`)
console.log('='.repeat(60))
if (failed > 0) process.exit(1)
