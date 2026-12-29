/**
 * Shape's handles on the preview canvas: the outline of the shape and the points
 * that resize it. Positions are px in reference units from the shape's centre,
 * y-DOWN, before the Transform. The formulas mirror the distance maths in shape.ts.
 */
import type { GizmoFigure, GizmoFigureHandle } from '../types'

type Vec = { x: number; y: number }
type Handle = GizmoFigureHandle

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const px = (v: number) => Math.max(0, Math.round(v))
const fraction = (v: number, lo = 0) => Math.round(clamp(v, lo, 1) * 100) / 100
/** Unit direction at an angle from straight up, clockwise. */
const dir = (a: number): Vec => ({ x: Math.sin(a), y: -Math.cos(a) })
const at = (d: Vec, k: number): Vec => ({ x: d.x * k, y: d.y * k })
const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y
const n = (v: number) => +v.toFixed(3)

const circlePath = (r: number) => `M${n(-r)} 0A${n(r)} ${n(r)} 0 1 1 ${n(r)} 0A${n(r)} ${n(r)} 0 1 1 ${n(-r)} 0Z`

function rectPath(w: number, h: number, r: number): string {
  const c = (x: number, y: number) => (r > 0 ? `A${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(y)}` : '')
  return `M${n(r - w)} ${n(-h)}H${n(w - r)}${c(w, r - h)}V${n(h - r)}${c(w - r, h)}H${n(r - w)}${c(-w, h - r)}V${n(r - h)}${c(r - w, -h)}Z`
}

/** How far out an inner corner sits (along its own direction), rounding included, for radius 1. */
function innerReach(inner: number, step: number, round: number): number {
  const ex = Math.cos(step) * inner - 1, ey = Math.sin(step) * inner
  const len = Math.hypot(ex, ey)
  const nx = ey / len, ny = -ex / len
  return inner * (1 - round) + (round * nx) / (Math.cos(step) * nx + Math.sin(step) * ny)
}

export function shapeFigure(value: (id: string) => number, params: Record<string, unknown>): GizmoFigure {
  const shape = String(params.shape ?? 'circle')

  if (shape === 'box') {
    const w = Math.max(value('width'), 0) / 2, h = Math.max(value('height'), 0) / 2
    const short = Math.min(w, h)
    const round = clamp(value('roundness'), 0, 1), r = short * round
    const size = ['width', 'height']
    return {
      path: rectPath(w, h, r),
      uses: [...size, 'roundness'],
      handles: [
        { id: 'width', title: 'Width', at: { x: w, y: 0 }, uses: size, drag: (p) => ({ width: px(2 * Math.abs(p.x)) }) },
        { id: 'height', title: 'Height', at: { x: 0, y: -h }, uses: size, drag: (p) => ({ height: px(2 * Math.abs(p.y)) }) },
        {
          id: 'corner', title: 'Width and Height', at: { x: w, y: h }, uses: size,
          drag: (p) => ({ width: px(2 * Math.abs(p.x)), height: px(2 * Math.abs(p.y)) }),
        },
        {
          // The middle of the rounded corner: on the corner itself while it is sharp.
          id: 'roundness', title: 'Roundness', marker: 'diamond', at: { x: r - w, y: r - h }, uses: [...size, 'roundness'],
          drag: (p) => ({ roundness: short > 0 ? fraction((p.x + w + p.y + h) / 2 / short) : 0 }),
        },
      ],
    }
  }

  const radius = Math.max(value('size'), 0) / 2

  if (shape === 'custom') {
    // Size is the longer side of the drawing.
    const aspect = value('svgAspect') || 1
    const kx = Math.min(1, aspect), ky = Math.min(1, 1 / aspect)
    if (!params.svg) return { path: '', uses: [], handles: [] }
    return {
      path: rectPath(radius * kx, radius * ky, 0),
      uses: ['size'],
      handles: [{
        id: 'size', title: 'Size', at: { x: radius * kx, y: radius * ky }, uses: ['size'],
        drag: (p) => ({ size: px((2 * Math.max(0, p.x * kx + p.y * ky)) / (kx * kx + ky * ky)) }),
      }],
    }
  }

  if (shape === 'polygon' || shape === 'star') {
    const count = shape === 'star' ? 'points' : 'sides'
    const total = Math.max(3, Math.floor(value(count) + 0.5))
    const step = Math.PI / total
    const inner = shape === 'star' ? clamp(value('inner'), 0.01, 1) : Math.cos(step)
    const round = clamp(value('roundness'), 0, 1)
    const reach = innerReach(inner, step, round)
    const edge = { x: Math.cos(step) * inner - 1, y: Math.sin(step) * inner }
    const nx = edge.y / Math.hypot(edge.x, edge.y), ny = -edge.x / Math.hypot(edge.x, edge.y)
    // The tip's rounding circle: its middle is at `mid`, its radius is `r`.
    const mid = radius * (1 - round), r = radius * round * nx
    let path = ''
    for (let i = 0; i < total; i++) {
      const tip = 2 * step * i, a = dir(tip), b = dir(tip + Math.PI / 2)
      const on = (side: number) => {
        const u = mid + r * nx, v = side * r * ny
        return `${n(a.x * u + b.x * v)} ${n(a.y * u + b.y * v)}`
      }
      const c = at(dir(tip + step), radius * reach)
      path += `${i ? 'L' : 'M'}${on(-1)}A${n(r)} ${n(r)} 0 0 1 ${on(1)}L${n(c.x)} ${n(c.y)}`
    }
    const shared = shape === 'star' ? ['size', count, 'inner', 'roundness'] : ['size', count, 'roundness']
    const top = 1 - round + round * nx
    const next = dir(2 * step), corner = dir(step)
    const handles: Handle[] = [
      {
        id: 'size', title: 'Size', at: { x: 0, y: -radius * top }, uses: shared,
        drag: (p) => ({ size: px((2 * Math.max(0, -p.y)) / top) }),
      },
      {
        id: 'roundness', title: 'Roundness', marker: 'diamond', at: at(next, mid), uses: shared,
        drag: (p) => ({ roundness: radius > 0 ? fraction(1 - dot(p, next) / radius) : 0 }),
      },
    ]
    if (shape === 'star') handles.push({
      id: 'inner', title: 'Inner Size', at: at(corner, radius * reach), uses: shared,
      drag: (p) => {
        // The reach only grows with Inner Size, so halve the interval until it fits.
        const want = dot(p, corner) / Math.max(radius, 1)
        let lo = 0.05, hi = 1
        for (let i = 0; i < 20; i++) {
          const m = (lo + hi) / 2
          if (innerReach(m, step, round) < want) lo = m
          else hi = m
        }
        return { inner: fraction(lo, 0.05) }
      },
    })
    return { path: `${path}Z`, uses: shared, handles }
  }

  // Circle and Ring: Size is the outer edge.
  const size: Handle = {
    id: 'size', title: 'Size', at: { x: radius, y: 0 }, uses: ['size'], drag: (p) => ({ size: px(2 * Math.hypot(p.x, p.y)) }),
  }
  if (shape !== 'ring') return { path: circlePath(radius), uses: ['size'], handles: [size] }
  const hole = Math.max(0, radius - Math.max(value('thickness'), 0))
  return {
    path: circlePath(radius) + (hole > 0 ? circlePath(hole) : ''),
    uses: ['size', 'thickness'],
    handles: [size, {
      id: 'thickness', title: 'Thickness', at: { x: 0, y: -hole }, uses: ['size', 'thickness'],
      drag: (p) => ({ thickness: px(clamp(radius + Math.min(p.y, 0), 0, radius)) }),
    }],
  }
}
