/**
 * CurveEditor - drag points and their bezier handles, tap the line to add a point, pick a preset,
 * paste coordinates. Used by the Curve node and by the Field's own Falloff Curve. The row under the
 * graph holds the coordinates, or the selected point's type buttons and a bin.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Select as SelectPrimitive } from 'radix-ui'
import { Select, SelectContent, SelectTrigger, SelectItem } from '@/components/ui/select'
import { useGraphStore } from '@/stores/graphStore'
import { useParamPreview } from '@/stores/paramPreviewStore'
import { CURVE_PRESETS, HANDLE_Y, MAX_POINTS, bezierAt, bezierParam, curveBeziers, curveSegments, evalCurve, normalizeCurve, presetName, type Bezier, type CurvePoint, type Offset, type PointKind } from '@/nodes/field/curve'
import { curveText, parseCurve } from '@/nodes/field/curve-text'
import { icons } from '@/components/icons'
import { cn } from '@/lib/utils'
import { ds } from '@/generated/ds'

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** SVG path of the curve in a w x h box with padding p, showing y from lo to hi. Samples follow the pieces, so jumps stay vertical. */
function curvePath(pts: CurvePoint[], w: number, h: number, p: number, [lo, hi]: readonly [number, number] = [0, 1]) {
  const X = (t: number) => p + t * (w - 2 * p), Y = (v: number) => h - p - (v - lo) / (hi - lo) * (h - 2 * p)
  const segs = curveSegments(pts)
  let d = `M${X(0)} ${Y(pts[0].y)}`
  for (const { x0, x1, c } of segs) {
    for (let i = 0; i <= 16; i++) {
      const s = i / 16
      d += `L${X(x0 + (x1 - x0) * s).toFixed(2)} ${Y(clamp01(((c[3] * s + c[2]) * s + c[1]) * s + c[0])).toFixed(2)}`
    }
  }
  d += `L${X(1)} ${Y(pts[pts.length - 1].y)}`
  return { line: d, fill: `${d}L${X(1)} ${Y(0)}L${X(0)} ${Y(0)}Z`, X, Y }
}

function CurveThumb({ points, size, className }: { points: CurvePoint[]; size: [number, number]; className?: string }) {
  const { line, fill } = curvePath(points, size[0], size[1], 4)
  return (
    <svg width={size[0]} height={size[1]} className={cn('bg-surface rounded-sm border border-edge shrink-0', className)}>
      <path d={fill} className="fill-indigo/15" />
      <path d={line} className="fill-none stroke-indigo-hover" strokeWidth={1.6} />
    </svg>
  )
}

/** The falloff a curve makes on a circular Field. */
function FalloffThumb({ points }: { points: CurvePoint[] }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const g = ref.current?.getContext('2d')
    if (!g) return
    const n = 112, img = g.createImageData(n, n), segs = curveSegments(points)
    for (let i = 0; i < n * n; i++) {
      const q = 1 - Math.hypot((i % n) + 0.5 - n / 2, Math.floor(i / n) + 0.5 - n / 2) / (n * 0.44)
      const v = 255 * evalCurve(points, clamp01(q), segs)
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v
      img.data[i * 4 + 3] = 255
    }
    g.putImageData(img, 0, 0)
  }, [points])
  return <canvas ref={ref} width={112} height={112} className="w-14 h-14 rounded-sm shrink-0" />
}

const KINDS: Array<{ kind: PointKind; label: string; icon: string }> = [
  { kind: 'smooth', label: 'Smooth', icon: 'M1 9C4 9 4 2 7 2S10 9 13 9' },
  { kind: 'corner', label: 'Corner', icon: 'M1 9L7 2L13 9' },
  { kind: 'step', label: 'Step', icon: 'M1 9H7V2H13' },
]
const W = 176, H = 124, PAD = 10

/** The y range that shows the graph and every handle. */
const viewOf = (lines: Bezier[]): [number, number] => {
  const ys = lines.flatMap((l) => [l.c1[1], l.c2[1]])
  return [Math.min(0, ...ys), Math.max(1, ...ys)]
}

/** The parts of the line above full or below none, which the curve cuts off. */
function cutOffPath(lines: Bezier[], X: (t: number) => number, Y: (v: number) => number) {
  let d = ''
  for (const l of lines) {
    let on = false
    for (let i = 0; i <= 48; i++) {
      const [x, y] = bezierAt(l, i / 48), out = y > 1.001 || y < -0.001
      if (out) d += `${on ? 'L' : 'M'}${X(x).toFixed(2)} ${Y(y).toFixed(2)}`
      on = out
    }
  }
  return d
}

type Side = 'in' | 'out'
interface Handle { i: number; side: Side; at: Offset; own: boolean }

/** Handles on show: the selected point's own, and those facing it. With two points, always both. */
function handlesOf(lines: Bezier[], count: number, sel: number | null): Handle[] {
  const two = count === 2
  return lines.filter((l) => !l.flat && (two || sel === l.i || sel === l.i + 1)).flatMap((l): Handle[] => [
    { i: l.i, side: 'out', at: l.c1, own: two || sel === l.i },
    { i: l.i + 1, side: 'in', at: l.c2, own: two || sel === l.i + 1 },
  ])
}

/** The points with one handle put at (x, y). A smooth point turns its other handle along. */
function moveHandle(pts: CurvePoint[], { i, side }: { i: number; side: Side }, x: number, y: number, split: boolean): CurvePoint[] {
  const p = pts[i], sign = side === 'out' ? 1 : -1, other: Side = side === 'out' ? 'in' : 'out'
  const reach = Math.abs(pts[i + sign].x - p.x)
  const dx = sign * Math.min(reach, Math.max(0, sign * (x - p.x)))
  const dy = Math.min(HANDLE_Y[1], Math.max(HANDLE_Y[0], y)) - p.y
  const next: CurvePoint = { ...p, kind: split && p.kind === 'smooth' ? 'corner' : p.kind, [side]: [dx, dy] }
  const line = curveBeziers(pts).find((l) => l.i === (side === 'out' ? i - 1 : i))
  if (line && !line.flat) {
    const c = side === 'out' ? line.c2 : line.c1, back: Offset = [c[0] - p.x, c[1] - p.y]
    if (next.kind === 'smooth') {
      // Turned as seen on screen, keeping its own length unless that would pass the next point.
      const len = (o: Offset) => Math.hypot(o[0] * (W - 2 * PAD), o[1] * (H - 2 * PAD)), room = line.b.x - line.a.x
      const n = len([dx, dy])
      if (n > 0.5) {
        const k = Math.min(len(back) / n, dx ? room / Math.abs(dx) : Infinity, dy ? 1 / Math.abs(dy) : Infinity)
        next[other] = [-dx * k, -dy * k]
      }
    } else if (split && p.kind === 'smooth') next[other] = back
  }
  return pts.map((q, k) => (k === i ? next : q))
}

/** The points with one more on the line at x. A line shaped by hand keeps its shape. */
function insertPoint(pts: CurvePoint[], x: number): { points: CurvePoint[]; index: number } {
  const index = pts.findIndex((q) => q.x > x)
  const line = curveBeziers(pts).find((l) => l.i === index - 1)
  const add: CurvePoint = { x, y: evalCurve(pts, x), kind: 'smooth' }
  const points = [...pts.slice(0, index), add, ...pts.slice(index)]
  if (!line || line.auto) return { points, index }
  const s = bezierParam(line, x), { a, b, c1, c2 } = line
  const mix = (p: Offset, q: Offset): Offset => [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s]
  const p0: Offset = [a.x, a.y], p3: Offset = [b.x, b.y]
  const l1 = mix(p0, c1), m = mix(c1, c2), r2 = mix(c2, p3), l2 = mix(l1, m), r1 = mix(m, r2)
  const from = (p: Offset, o: { x: number; y: number }): Offset => [p[0] - o.x, p[1] - o.y]
  points[index - 1] = { ...a, out: from(l1, a) }
  points[index] = { ...add, in: from(l2, add), out: from(r1, add) }
  points[index + 1] = { ...b, in: from(r2, b) }
  return { points, index }
}

/** The curve as coordinates: copy them, or paste others over them. */
function Coordinates({ points, onChange }: { points: CurvePoint[]; onChange: (points: CurvePoint[]) => void }) {
  const text = curveText(points)
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const commit = (value: string): boolean => {
    if (value.trim() === text) { setDraft(null); setError(null); return true }
    try {
      onChange(parseCurve(value))
      setDraft(null)
      setError(null)
      return true
    } catch (e) {
      setDraft(value)
      setError(e instanceof Error ? e.message : String(e))
      return false
    }
  }
  const copy = () => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }, () => input.current?.select())
  }
  return (
    <>
      <div className="flex gap-xs" data-slot="curve-coordinates">
        <input
          ref={input}
          value={draft ?? text}
          aria-label="Bezier coordinates"
          title="Bezier coordinates. Paste four numbers, or an SVG path."
          aria-invalid={error !== null}
          spellCheck={false}
          autoComplete="off"
          className={cn('w-0 flex-1 min-w-0 h-select-h px-md bg-surface-raised rounded-sm border text-mono-value text-fg outline-none', error ? 'border-error' : 'border-edge focus:border-indigo')}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => { setDraft(e.target.value); setError(null) }}
          onPaste={(e) => {
            // A paste over everything is a whole curve, so it takes effect at once.
            const el = e.currentTarget
            if (el.selectionStart !== 0 || el.selectionEnd !== el.value.length) return
            e.preventDefault()
            commit(e.clipboardData.getData('text'))
          }}
          onBlur={() => { if (draft !== null && !error) commit(draft) }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter' && commit(e.currentTarget.value)) e.currentTarget.blur()
            if (e.key === 'Escape') { setDraft(null); setError(null) }
          }}
        />
        <button type="button" title="Copy" aria-label="Copy coordinates" className={cn(ds.segmented.segment, 'flex-none w-select-h')} onClick={copy}>
          {copied ? <icons.check className="w-3.5 h-3.5 text-success" /> : <icons.copy className="w-3.5 h-3.5" />}
        </button>
      </div>
      {error && <span role="alert" className="text-param text-error">{error}</span>}
    </>
  )
}

export function CurveEditor({ value, onChange, onPreview }: {
  value: unknown
  onChange: (points: CurvePoint[]) => void
  /** Points being tried in the open preset menu, or null. */
  onPreview?: (points: CurvePoint[] | null) => void
}) {
  const points = useMemo(() => normalizeCurve(value), [value])
  const [selected, setSelected] = useState<number | null>(null)
  // The scale holds still during a drag, and makes room for the handles after it.
  const [heldView, setHeldView] = useState<[number, number] | null>(null)
  const svg = useRef<SVGSVGElement>(null)
  const latest = useRef(points)
  useEffect(() => { latest.current = points }, [points])
  const lines = useMemo(() => curveBeziers(points), [points])
  const view = heldView ?? viewOf(lines)
  const { line, fill, X, Y } = curvePath(points, W, H, PAD, view)
  const name = presetName(points)
  const find = (n: string) => CURVE_PRESETS.flatMap((g) => g.items).find((p) => p.name === n)?.points
  const sel = selected !== null && selected < points.length ? selected : null
  const handles = handlesOf(lines, points.length, sel)

  /** Where the pointer is on the graph, and in the svg's own px. */
  const at = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect()
    const px = (e.clientX - r.left) / r.width * W, py = (e.clientY - r.top) / r.height * H
    return { px, py, x: (px - PAD) / (W - 2 * PAD), y: view[0] + (H - PAD - py) / (H - 2 * PAD) * (view[1] - view[0]) }
  }
  const round = (v: number) => Math.round(v * 1000) / 1000

  const drag = (grab: { i: number; side?: Side }, start: CurvePoint[]) => {
    latest.current = start
    setHeldView(view)
    const { i, side } = grab
    const move = (e: PointerEvent) => {
      const pts = latest.current, p = at(e)
      if (side) latest.current = moveHandle(pts, { i, side }, round(p.x), round(p.y), e.altKey)
      else {
        // Ends stay at the edge and the centre; the others stay between their neighbours.
        const x = i === 0 ? 0 : i === pts.length - 1 ? 1 : Math.min(pts[i + 1].x, Math.max(pts[i - 1].x, clamp01(p.x)))
        latest.current = pts.map((q, k) => (k === i ? { ...q, x: round(x), y: round(clamp01(p.y)) } : q))
      }
      onChange(latest.current)
    }
    const up = () => {
      setHeldView(null)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const press = (e: React.PointerEvent) => {
    e.stopPropagation()
    const p = at(e)
    const away = (x: number, y: number) => Math.hypot(X(x) - p.px, Y(y) - p.py)
    // The nearest point or handle within reach. A point wins over a handle lying on it.
    const grabs: Array<{ i: number; side?: Side; d: number }> = [
      ...points.map((q, i) => ({ i, d: away(q.x, q.y) - 3 })).filter((g) => g.d < 10),
      ...handles.map((h) => ({ i: h.i, side: h.side, d: away(...h.at) })).filter((g) => g.d < 12),
    ].sort((a, b) => a.d - b.d)
    if (grabs.length) {
      const g = grabs[0]
      if (!g.side) setSelected(g.i)
      drag(g, points)
      return
    }
    const onLine = p.x > 0.01 && p.x < 0.99 && Math.abs(Y(evalCurve(points, p.x)) - p.py) <= 14
    if (!onLine || points.length >= MAX_POINTS) { setSelected(null); return }
    const next = insertPoint(points, round(p.x))
    setSelected(next.index)
    onChange(next.points)
    drag({ i: next.index }, next.points)
  }
  const removable = sel !== null && sel > 0 && sel < points.length - 1
  const remove = () => { if (removable) { onChange(points.filter((_, i) => i !== sel)); setSelected(null) } }
  /** A new type keeps the handles that fit it. The type it already has puts them back to automatic. */
  const setKind = (kind: PointKind) => onChange(points.map((p, i): CurvePoint => {
    if (i !== sel) return p
    const { x, y } = p
    if (kind === p.kind || kind === 'smooth') return { x, y, kind }
    return { x, y, kind, ...(p.in && kind === 'corner' && { in: p.in }), ...(p.out && { out: p.out }) }
  }))

  return (
    <div className="w-full flex flex-col gap-sm nodrag nopan" data-slot="curve-editor">
      <Select
        value={name ?? ''}
        onValueChange={(n) => { const p = find(n); if (p) { onChange(p); setSelected(null) } }}
        onPreview={onPreview && ((n) => onPreview(n ? find(n) ?? null : null))}
      >
        <SelectTrigger aria-label="Curve preset">
          <span className="flex items-center gap-md">
            <CurveThumb points={points} size={[24, 18]} />
            {name ?? 'Custom'}
          </span>
        </SelectTrigger>
        <SelectContent position="popper" align="start" className="max-w-[calc(100vw-16px)]">
          {CURVE_PRESETS.map((g) => (
            <SelectPrimitive.Group key={g.group}>
              <SelectPrimitive.Label className="text-param text-fg-subtle px-sm pt-md pb-xs">{g.group}</SelectPrimitive.Label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-xs">
                {g.items.map((p) => (
                  <SelectItem key={p.name} value={p.name} textValue={p.name}>
                    <span className="flex gap-xs">
                      <CurveThumb points={p.points} size={[56, 56]} />
                      <FalloffThumb points={p.points} />
                    </span>
                    <span className="block pt-xs">{p.name}</span>
                  </SelectItem>
                ))}
              </div>
            </SelectPrimitive.Group>
          ))}
        </SelectContent>
      </Select>
      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        className="relative z-10 w-0 min-w-full bg-surface rounded-sm border border-edge touch-none cursor-crosshair overflow-visible"
        onPointerDown={press}
        onDoubleClick={(e) => { e.stopPropagation(); remove() }}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <path key={t} d={`M${X(t)} ${Y(1)}V${Y(0)}M${PAD} ${Y(t)}H${W - PAD}`} className="stroke-edge-subtle" />
        ))}
        <path d={fill} className="fill-indigo/15" />
        <path d={cutOffPath(lines, X, Y)} data-cut-off className="fill-none stroke-indigo-hover/60" strokeWidth={1.2} strokeDasharray="2.5 2.5" />
        <path d={line} data-line className="fill-none stroke-indigo-hover" strokeWidth={1.8} />
        {handles.map((h) => (
          <g key={`${h.i}${h.side}`} data-handle={`${h.i}-${h.side}`} className={cn('cursor-grab', !h.own && 'opacity-45')}>
            <path d={`M${X(points[h.i].x)} ${Y(points[h.i].y)}L${X(h.at[0])} ${Y(h.at[1])}`} className="stroke-fg" />
            <rect x={X(h.at[0]) - 2.8} y={Y(h.at[1]) - 2.8} width={5.6} height={5.6} rx={1} strokeWidth={1.4} className="fill-surface stroke-fg" />
          </g>
        ))}
        {points.map((p, i) => (
          <g key={i} data-point={i} className="cursor-grab">
            {i === sel && <circle cx={X(p.x)} cy={Y(p.y)} r={9} className="fill-indigo/30" />}
            <circle cx={X(p.x)} cy={Y(p.y)} r={i === sel ? 4.5 : 3.6} strokeWidth={1.5} className={i === sel ? 'fill-indigo stroke-fg' : 'fill-fg stroke-indigo'} />
          </g>
        ))}
      </svg>
      {sel === null ? <Coordinates points={points} onChange={onChange} /> : (
        <div className="flex gap-xs" data-slot="curve-point-tools">
          {KINDS.map(({ kind, label, icon }) => (
            <button
              key={kind}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={points[sel].kind === kind}
              className={points[sel].kind === kind ? ds.segmented.segmentActive : ds.segmented.segment}
              onClick={() => setKind(kind)}
            >
              <svg width={14} height={11} className="fill-none stroke-current" strokeWidth={1.5}><path d={icon} /></svg>
            </button>
          ))}
          <button type="button" title="Delete point" aria-label="Delete point" disabled={!removable} className={cn(ds.segmented.segment, 'disabled:opacity-40')} onClick={remove}>
            <svg width={14} height={14} viewBox="0 0 24 24" className="fill-none stroke-current" strokeWidth={2}><path d="M3 6h18M19 6v14H5V6M8 6V3h8v3M10 11v5M14 11v5" /></svg>
          </button>
        </div>
      )}
    </div>
  )
}

/** The Curve node's body. */
export function CurveNodeBody({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useGraphStore((s) => s.updateNodeData)
  const preview = useParamPreview(nodeId)
  return (
    <div className="px-handle-offset">
      <CurveEditor
        value={data.points}
        onChange={(points) => updateNodeData(nodeId, { params: { ...data, points } })}
        onPreview={(points) => preview('points', points as never)}
      />
    </div>
  )
}
