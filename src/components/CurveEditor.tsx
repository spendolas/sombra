/**
 * CurveEditor - drag points, tap the line to add one, pick a preset. Used by the Curve node and by
 * the Field's own Falloff Curve. A selected point shows its type buttons and a bin.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Select as SelectPrimitive } from 'radix-ui'
import { Select, SelectContent, SelectTrigger, SelectItem } from '@/components/ui/select'
import { useGraphStore } from '@/stores/graphStore'
import { useParamPreview } from '@/stores/paramPreviewStore'
import { CURVE_PRESETS, MAX_POINTS, curveSegments, evalCurve, normalizeCurve, presetName, type CurvePoint, type PointKind } from '@/nodes/field/curve'
import { cn } from '@/lib/utils'
import { ds } from '@/generated/ds'

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** SVG path of the curve in a w x h box with padding p. Samples follow the pieces, so jumps stay vertical. */
function curvePath(pts: CurvePoint[], w: number, h: number, p: number) {
  const X = (t: number) => p + t * (w - 2 * p), Y = (v: number) => h - p - v * (h - 2 * p)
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

export function CurveEditor({ value, onChange, onPreview }: {
  value: unknown
  onChange: (points: CurvePoint[]) => void
  /** Points being tried in the open preset menu, or null. */
  onPreview?: (points: CurvePoint[] | null) => void
}) {
  const points = useMemo(() => normalizeCurve(value), [value])
  const [selected, setSelected] = useState<number | null>(null)
  const svg = useRef<SVGSVGElement>(null)
  const latest = useRef(points)
  useEffect(() => { latest.current = points }, [points])
  const { line, fill, X, Y } = curvePath(points, W, H, PAD)
  const name = presetName(points)
  const find = (n: string) => CURVE_PRESETS.flatMap((g) => g.items).find((p) => p.name === n)?.points
  const sel = selected !== null && selected < points.length ? selected : null

  const at = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect()
    return {
      x: clamp01(((e.clientX - r.left) / r.width * W - PAD) / (W - 2 * PAD)),
      y: clamp01((H - PAD - (e.clientY - r.top) / r.height * H) / (H - 2 * PAD)),
    }
  }
  const round = (v: number) => Math.round(v * 1000) / 1000

  const drag = (i: number, start: CurvePoint[]) => {
    latest.current = start
    const move = (e: PointerEvent) => {
      const pts = latest.current, p = at(e)
      // Ends stay at the edge and the centre; the others stay between their neighbours.
      const x = i === 0 ? 0 : i === pts.length - 1 ? 1 : Math.min(pts[i + 1].x, Math.max(pts[i - 1].x, p.x))
      latest.current = pts.map((q, k) => (k === i ? { ...q, x: round(x), y: round(p.y) } : q))
      onChange(latest.current)
    }
    const up = () => {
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
    const px = (q: { x: number; y: number }) => Math.hypot(X(q.x) - X(p.x), Y(q.y) - Y(p.y))
    const near = points.reduce((best, q, i) => (px(q) < px(points[best]) ? i : best), 0)
    if (px(points[near]) < 13) { setSelected(near); drag(near, points); return }
    if (Math.abs(Y(evalCurve(points, p.x)) - Y(p.y)) > 14 || points.length >= MAX_POINTS) { setSelected(null); return }
    const i = points.findIndex((q) => q.x > p.x)
    const next = [...points.slice(0, i), { x: round(p.x), y: round(evalCurve(points, p.x)), kind: 'smooth' as const }, ...points.slice(i)]
    setSelected(i)
    onChange(next)
    drag(i, next)
  }
  const removable = sel !== null && sel > 0 && sel < points.length - 1
  const remove = () => { if (removable) { onChange(points.filter((_, i) => i !== sel)); setSelected(null) } }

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
        className="w-0 min-w-full bg-surface rounded-sm border border-edge touch-none cursor-crosshair"
        onPointerDown={press}
        onDoubleClick={(e) => { e.stopPropagation(); remove() }}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <path key={t} d={`M${X(t)} ${PAD}V${H - PAD}M${PAD} ${Y(t)}H${W - PAD}`} className="stroke-edge-subtle" />
        ))}
        <path d={fill} className="fill-indigo/15" />
        <path d={line} className="fill-none stroke-indigo-hover" strokeWidth={1.8} />
        {points.map((p, i) => (
          <g key={i} data-point={i} className="cursor-grab">
            {i === sel && <circle cx={X(p.x)} cy={Y(p.y)} r={9} className="fill-indigo/30" />}
            <circle cx={X(p.x)} cy={Y(p.y)} r={i === sel ? 4.5 : 3.6} strokeWidth={1.5} className={i === sel ? 'fill-indigo stroke-fg' : 'fill-fg stroke-indigo'} />
          </g>
        ))}
      </svg>
      {sel !== null && (
        <div className="flex gap-xs" data-slot="curve-point-tools">
          {KINDS.map(({ kind, label, icon }) => (
            <button
              key={kind}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={points[sel].kind === kind}
              className={points[sel].kind === kind ? ds.segmented.segmentActive : ds.segmented.segment}
              onClick={() => onChange(points.map((p, i) => (i === sel ? { ...p, kind } : p)))}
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
