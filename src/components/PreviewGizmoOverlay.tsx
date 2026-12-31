/**
 * PreviewGizmoOverlay — draggable control points rendered over the active
 * preview canvas for the single selected node, when its NodeDefinition
 * declares a `gizmo` (see `GizmoConfig`/`GizmoPoint` in `../nodes/types`).
 *
 * Mounted once from App.tsx (see mount comment there). The canvas is
 * reparented between four target containers depending on `previewMode`
 * (docked/floating/fullwindow/background) — this overlay is handed all the target
 * refs, picks the active one via `previewMode`, and locates the live
 * `<canvas>` child to read its rect. Position is `fixed` (viewport-relative,
 * matching `getBoundingClientRect()`) so the overlay works regardless of
 * where in the DOM tree it's mounted.
 */

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useGraphStore } from '../stores/graphStore'
import { useSettingsStore } from '../stores/settingsStore'
import { nodeRegistry } from '../nodes/registry'
import { matchesShowWhen, type NodeDefinition, type GizmoPoint, type GizmoAspectHandle, type GizmoOutline, type GizmoFigure } from '../nodes/types'
import { pointPxToScreen, screenToPointPx, uvToScreen, screenToUv, footprintAxes, aspectAt, type Rect } from '../utils/gizmo-coords'
import { moveCursor } from '../utils/cursors'
import { resolveSRT } from '../compiler/ir/srt-resolve'
import { REFERENCE_SIZE } from '../renderer/constants'
import { anchorToVec2 } from '../nodes/output/fragment-output'
import { cn } from '@/lib/utils'
import { ds } from '@/generated/ds'

/** Tailwind override for the marker's border-radius: 'circle' (default) keeps
 *  the base `rounded-full`; 'square'/'diamond' switch to `rounded-none` (a
 *  diamond is a square rotated 45deg — see `markerTransform`). */
function markerShapeClass(shape: 'circle' | 'diamond' | 'square' | undefined): string {
  return shape === 'square' || shape === 'diamond' ? 'rounded-none' : ''
}

/** Marker's inline `transform`: always re-centers on its (left, top) via
 *  translate(-50%, -50%); 'diamond' additionally rotates 45deg. Computed
 *  inline (not via a Tailwind `rotate-45` class) because the centering
 *  translate is already an inline style and would otherwise clobber it. */
function markerTransform(shape: 'circle' | 'diamond' | 'square' | undefined): string {
  return shape === 'diamond' ? 'translate(-50%, -50%) rotate(45deg)' : 'translate(-50%, -50%)'
}

/** Geometry (before the node's Transform) of an outline or aspect handle: its center, its two semi-axes
 *  (see footprintAxes) and the aspect scalar (current param value, falling back to the
 *  param's declared default, then 1). */
interface AspectGeometry {
  Cs: { x: number; y: number }
  along: { x: number; y: number }
  /** Already scaled by the aspect. */
  side: { x: number; y: number }
}

function computeAspectGeometry(
  handle: Pick<GizmoAspectHandle, 'centerPoint' | 'endPoint' | 'aspectParam'>,
  points: GizmoPoint[],
  positions: Map<string, { x: number; y: number }>,
  currentParams: Record<string, unknown>,
  allParams: { id: string; default: unknown }[],
  rect: Rect,
): AspectGeometry | null {
  const Cs = positions.get(handle.centerPoint)
  const Es = positions.get(handle.endPoint)
  if (!Cs || !Es) return null
  const aspect =
    (currentParams[handle.aspectParam] as number | undefined) ??
    (allParams.find((pp) => pp.id === handle.aspectParam)?.default as number | undefined) ??
    1
  const { along, across } = footprintAxes(Cs, Es, points.find((p) => p.id === handle.centerPoint)?.space, rect)
  return { Cs, along, side: { x: across.x * aspect, y: across.y * aspect } }
}

/**
 * Fractional screen position (0..1 of the canvas rect) of the shader's px-space
 * origin — where `grad_center` (coords `(0.5,0.5)`) lands on screen: the inverse
 * of `auto_uv`, `anchor + (0.5 - anchor) * (REFERENCE_SIZE / cssSize)` (dpr
 * cancels). At the reference size this is 0.5 for any anchor; as the canvas
 * diverges it slides toward `outputAnchor` — matching the gradient's on-resize
 * pinning to the Output node anchor. px offsets add straight in CSS px.
 */
function pxOriginFrac(rect: Rect, outputAnchor: [number, number]): [number, number] {
  const mx = rect.width > 0 ? REFERENCE_SIZE / rect.width : 1
  const my = rect.height > 0 ? REFERENCE_SIZE / rect.height : 1
  return [
    outputAnchor[0] + (0.5 - outputAnchor[0]) * mx,
    outputAnchor[1] + (0.5 - outputAnchor[1]) * my,
  ]
}

/** Colour of the 9-point snap targets shown while dragging (yellow). Inline
 *  affordance colour (like `handleColor`), not a brand token — DS-ify later if
 *  it needs to be themeable. Must match the magnet in the point-drag handler. */
const SNAP_TARGET_COLOR = '#eab308'
/** Snap-magnet radius in screen px (must match THRESHOLD in the point-drag handler). */
const SNAP_THRESHOLD = 10

/** Coordinate-space dispatch: a point declares `space` ('px' default, or 'uv').
 *  These map its stored param values to/from screen so px and UV handles share
 *  the same render/drag code — only the mapping differs. UV renormalizes with
 *  `rect`, so a UV handle tracks its canvas landmark across resizes. */
function pointToScreen(
  point: Pick<GizmoPoint, 'space'>,
  xVal: number,
  yVal: number,
  rect: Rect,
  anchor: [number, number],
): { x: number; y: number } {
  return point.space === 'uv' ? uvToScreen(xVal, yVal, rect) : pointPxToScreen(xVal, yVal, rect, anchor)
}

function screenToPoint(
  point: Pick<GizmoPoint, 'space'>,
  sx: number,
  sy: number,
  rect: Rect,
  anchor: [number, number],
): { x: number; y: number } {
  if (point.space === 'uv') {
    const { u, v } = screenToUv(sx, sy, rect)
    return { x: u, y: v }
  }
  return screenToPointPx(sx, sy, rect, anchor)
}

type Pos = { x: number; y: number }

/**
 * The points live inside the node's Transform, so they are drawn where it puts
 * them, and a drag is read back through it. `along` is `place` for a direction.
 * Everything works on screen positions; resolveSRT owns the maths.
 */
function transformPlacement(
  definition: NodeDefinition | undefined,
  params: Record<string, unknown>,
  rect: Rect,
  outputAnchor: [number, number],
  bufferW: number,
): { place: (p: Pos) => Pos; unplace: (p: Pos) => Pos; along: (d: Pos) => Pos } {
  if (!definition?.spatial) return { place: (p) => p, unplace: (p) => p, along: (d) => d }
  const srt = resolveSRT(params, {
    transforms: definition.spatial.transforms,
    metrics: { cssW: rect.width, cssH: rect.height, bufferW },
    space: 'world',
  })
  const ax = rect.left + rect.width * outputAnchor[0], ay = rect.top + rect.height * outputAnchor[1]
  return {
    place: (p) => { const s = srt.contentToScreen({ x: p.x - ax, y: p.y - ay }); return { x: ax + s.x, y: ay + s.y } },
    unplace: (p) => { const c = srt.screenToContent({ x: p.x - ax, y: p.y - ay }); return { x: ax + c.x, y: ay + c.y } },
    along: (d) => { const s = srt.contentToScreen(d); return { x: s.x - srt.originOffset.x, y: s.y - srt.originOffset.y } },
  }
}

interface PreviewGizmoOverlayProps {
  dockTargetRef: RefObject<HTMLDivElement | null>
  floatTargetRef: RefObject<HTMLDivElement | null>
  fullTargetRef: RefObject<HTMLDivElement | null>
  backgroundTargetRef: RefObject<HTMLDivElement | null>
}

type DragState =
  | { kind: 'point'; pointId: string; xParam: string; yParam: string }
  | { kind: 'aspect'; handleId: string; aspectParam: string; centerPoint: string; endPoint: string }
  | { kind: 'figure'; handleId: string }

/** A node's figure for these params, with unset ones at their defaults. */
function figureOf(definition: NodeDefinition | undefined, params: Record<string, unknown>): GizmoFigure | undefined {
  return definition?.gizmo?.figure?.((id) => {
    const v = params[id] ?? definition.params?.find((p) => p.id === id)?.default
    return typeof v === 'number' && Number.isFinite(v) ? v : 0
  }, params)
}

export function PreviewGizmoOverlay({ dockTargetRef, floatTargetRef, fullTargetRef, backgroundTargetRef }: PreviewGizmoOverlayProps) {
  const previewMode = useSettingsStore((s) => s.previewMode)
  const nodes = useGraphStore((s) => s.nodes)
  const edges = useGraphStore((s) => s.edges)
  const updateNodeData = useGraphStore((s) => s.updateNodeData)

  // --- Active-node / gizmo resolution -------------------------------------

  const selectedNode = useMemo(() => {
    const selected = nodes.filter((n) => n.selected)
    return selected.length === 1 ? selected[0] : null
  }, [nodes])

  const definition = selectedNode ? nodeRegistry.get(selectedNode.data.type) : undefined
  const gizmo = definition?.gizmo
  const allParams = useMemo(() => definition?.params ?? [], [definition])
  const currentParams = useMemo(
    () => (selectedNode?.data.params ?? {}) as Record<string, unknown>,
    [selectedNode],
  )

  const placedByWire = useGraphStore((s) => !!gizmo?.hideWhenWired && !!selectedNode &&
    s.edges.some((e) => e.target === selectedNode.id && e.targetHandle === gizmo.hideWhenWired))
  const gizmoActive = !!gizmo && !placedByWire && matchesShowWhen(gizmo.showWhen, currentParams, allParams)

  const visiblePoints = useMemo<GizmoPoint[]>(() => {
    if (!gizmo) return []
    return gizmo.points.filter((p) => matchesShowWhen(p.showWhen, currentParams, allParams))
  }, [gizmo, currentParams, allParams])

  const visibleAspectHandles = useMemo<GizmoAspectHandle[]>(() => {
    if (!gizmo?.aspectHandles) return []
    return gizmo.aspectHandles.filter((h) => matchesShowWhen(h.showWhen, currentParams, allParams))
  }, [gizmo, currentParams, allParams])

  const visibleOutlines = useMemo<GizmoOutline[]>(() => {
    if (!gizmo?.outline) return []
    return gizmo.outline.filter((o) => matchesShowWhen(o.showWhen, currentParams, allParams))
  }, [gizmo, currentParams, allParams])

  // Inputs of the node that a wire feeds: their value is only known in the shader.
  const wired = useMemo(
    () => new Set(edges.filter((e) => e.target === selectedNode?.id).map((e) => e.targetHandle ?? '')),
    [edges, selectedNode?.id],
  )

  // The Output node anchor (as an [x,y] fraction) — the shader's px-space
  // origin (grad_center) slides toward it as the canvas diverges from
  // REFERENCE_SIZE, so the px gizmo must follow. Read from the fragment_output node.
  const outputAnchor = useMemo<[number, number]>(() => {
    const fo = nodes.find((n) => n.data.type === 'fragment_output')
    return anchorToVec2((fo?.data.params?.anchor as string) ?? 'center')
  }, [nodes])

  // --- Canvas rect tracking -------------------------------------------------

  const canvasElRef = useRef<HTMLCanvasElement | null>(null)
  const [canvasRect, setCanvasRect] = useState<Rect | null>(null)
  // Mirror of canvasRect for the rAF change-check (avoids a stale-closure read).
  const canvasRectRef = useRef<Rect | null>(null)
  // Offsets are measured in render pixels, so the handles also move when the render
  // quality changes the canvas's own width, with its place on the page unchanged.
  const [bufferW, setBufferW] = useState(0)
  const bufferWRef = useRef(0)
  const [dragging, setDragging] = useState<DragState | null>(null)

  // Resolve the active target container's <canvas> child and keep canvasRect
  // synced via ResizeObserver (size changes) + window resize/scroll
  // (position changes from layout/viewport changes).
  useEffect(() => {
    if (!gizmoActive) {
      canvasElRef.current = null
      canvasRectRef.current = null
      setCanvasRect(null)
      return
    }
    const targetMap = {
      docked: dockTargetRef.current,
      floating: floatTargetRef.current,
      fullwindow: fullTargetRef.current,
      background: backgroundTargetRef.current,
    }
    const container = targetMap[previewMode]
    const canvas = container?.querySelector('canvas') ?? null
    canvasElRef.current = canvas
    if (!canvas) {
      setCanvasRect(null)
      return
    }

    const updateRect = () => {
      const r = canvas.getBoundingClientRect()
      const next = { left: r.left, top: r.top, width: r.width, height: r.height }
      canvasRectRef.current = next
      setCanvasRect(next)
    }
    updateRect()

    const ro = new ResizeObserver(updateRect)
    ro.observe(canvas)
    window.addEventListener('resize', updateRect)
    window.addEventListener('scroll', updateRect, true)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', updateRect)
      window.removeEventListener('scroll', updateRect, true)
    }
  }, [gizmoActive, previewMode, dockTargetRef, floatTargetRef, fullTargetRef, backgroundTargetRef])

  // Follow the preview live: the docked/floating/full-window panel (or its
  // canvas) can move/resize without a discrete resize/scroll event — panel
  // drags, split-handle drags, layout settling. A rAF loop while the gizmo is
  // active keeps canvasRect exact every frame, and only calls setState when the
  // rect actually changed so a static preview costs no re-renders.
  useEffect(() => {
    if (!gizmoActive) return
    let raf = 0
    const tick = () => {
      const canvas = canvasElRef.current
      if (canvas) {
        if (canvas.width !== bufferWRef.current) {
          bufferWRef.current = canvas.width
          flushSync(() => setBufferW(canvas.width))
        }
        const r = canvas.getBoundingClientRect()
        const prev = canvasRectRef.current
        const changed =
          !prev || prev.left !== r.left || prev.top !== r.top || prev.width !== r.width || prev.height !== r.height
        if (changed) {
          const next = { left: r.left, top: r.top, width: r.width, height: r.height }
          canvasRectRef.current = next
          // flushSync so handles reposition in the SAME frame the canvas moved/
          // resized (plain setState commits a frame later — visible lag while
          // dragging the window/split). Only runs when the rect actually changed
          // (a canvas resize), so a static preview — and anchor switches, which
          // don't resize the canvas — cost nothing and are unaffected.
          flushSync(() => setCanvasRect(next))
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [gizmoActive])

  // Drag lifetime: bind move/up/cancel on `window` so release is caught even
  // off-canvas — no setPointerCapture, mirroring the ImageUploader gizmo.
  useEffect(() => {
    if (!dragging || !selectedNode) return
    const nodeId = selectedNode.id

    const onMove = (e: PointerEvent) => {
      const canvas = canvasElRef.current
      if (!canvas) return
      const r = canvas.getBoundingClientRect()
      const anchor = pxOriginFrac(r, outputAnchor)
      const latest = useGraphStore.getState().nodes.find((n) => n.id === nodeId)
      const latestParams = (latest?.data.params ?? {}) as Record<string, unknown>
      const { place, unplace } = transformPlacement(definition, latestParams, r, outputAnchor, canvas.width)

      if (dragging.kind === 'point') {
        const draggedPoint = gizmo?.points.find((p) => p.id === dragging.pointId)
        let sx = e.clientX
        let sy = e.clientY
        if (e.shiftKey) {
          // Shift = angle snap. Constrain the cursor to 15deg increments around
          // this point's PIVOT — the `from` end of the connector that points at
          // this point (dragging p1 pivots around p0). Distance preserved; only
          // the angle snaps. Magnet is suppressed while Shift is held so precise
          // angle work isn't yanked to a landmark.
          const pivotId = gizmo?.connectors?.find((c) => c.to === dragging.pointId)?.from
          const pivot = pivotId ? gizmo?.points.find((p) => p.id === pivotId) : undefined
          if (pivot) {
            const pvx = (latestParams[pivot.xParam] as number | undefined) ??
              (allParams.find((pp) => pp.id === pivot.xParam)?.default as number | undefined) ?? 0
            const pvy = (latestParams[pivot.yParam] as number | undefined) ??
              (allParams.find((pp) => pp.id === pivot.yParam)?.default as number | undefined) ?? 0
            const Ps = place(pointToScreen(pivot, pvx, pvy, r, anchor))
            const ddx = sx - Ps.x
            const ddy = sy - Ps.y
            const dist = Math.hypot(ddx, ddy)
            if (dist > 1e-6) {
              const step = Math.PI / 12 // 15deg
              const snapped = Math.round(Math.atan2(ddy, ddx) / step) * step
              sx = Ps.x + Math.cos(snapped) * dist
              sy = Ps.y + Math.sin(snapped) * dist
            }
          }
        } else {
          // 9-point canvas magnet: snap onto the nearest canvas anchor (corners /
          // edge-midpoints / centre) when within THRESHOLD screen px. Always on
          // (no modifier) — the small radius keeps it unobtrusive and you can
          // pull away freely.
          const THRESHOLD = SNAP_THRESHOLD
          const xs = [r.left, r.left + r.width / 2, r.left + r.width]
          const ys = [r.top, r.top + r.height / 2, r.top + r.height]
          let bestD = THRESHOLD
          let bestX = sx
          let bestY = sy
          for (const ax of xs) {
            for (const ay of ys) {
              const d = Math.hypot(sx - ax, sy - ay)
              if (d <= bestD) {
                bestD = d
                bestX = ax
                bestY = ay
              }
            }
          }
          sx = bestX
          sy = bestY
        }
        const content = unplace({ x: sx, y: sy })
        const { x, y } = screenToPoint(draggedPoint ?? {}, content.x, content.y, r, anchor)
        updateNodeData(nodeId, {
          params: { ...latestParams, [dragging.xParam]: x, [dragging.yParam]: y },
        })
        return
      }

      if (dragging.kind === 'figure') {
        const handle = figureOf(definition, latestParams)?.handles.find((h) => h.id === dragging.handleId)
        if (!handle) return
        const content = unplace({ x: e.clientX, y: e.clientY })
        const { x, y } = screenToPointPx(content.x, content.y, r, anchor)
        updateNodeData(nodeId, { params: { ...latestParams, ...handle.drag({ x, y: -y }) } })
        return
      }

      // Aspect handle: read the cursor along the footprint's side axis, using each point's LATEST params (not the
      // possibly-stale render-time pointScreenPos).
      const centerPoint = gizmo?.points.find((p) => p.id === dragging.centerPoint)
      const endPoint = gizmo?.points.find((p) => p.id === dragging.endPoint)
      if (!centerPoint || !endPoint) return
      const cx = (latestParams[centerPoint.xParam] as number | undefined) ??
        (allParams.find((pp) => pp.id === centerPoint.xParam)?.default as number | undefined) ?? 0
      const cy = (latestParams[centerPoint.yParam] as number | undefined) ??
        (allParams.find((pp) => pp.id === centerPoint.yParam)?.default as number | undefined) ?? 0
      const ex = (latestParams[endPoint.xParam] as number | undefined) ??
        (allParams.find((pp) => pp.id === endPoint.xParam)?.default as number | undefined) ?? 0
      const ey = (latestParams[endPoint.yParam] as number | undefined) ??
        (allParams.find((pp) => pp.id === endPoint.yParam)?.default as number | undefined) ?? 0
      const Cs = pointToScreen(centerPoint, cx, cy, r, anchor)
      const Es = pointToScreen(endPoint, ex, ey, r, anchor)
      const aspectNew = aspectAt(unplace({ x: e.clientX, y: e.clientY }), Cs, footprintAxes(Cs, Es, centerPoint.space, r))
      if (aspectNew === null) return
      updateNodeData(nodeId, {
        params: { ...latestParams, [dragging.aspectParam]: aspectNew },
      })
    }
    const onEnd = () => setDragging(null)

    // Hold the Move cursor for the whole drag, even when the pointer leaves the
    // small handle (restored on release).
    const prevCursor = document.body.style.cursor
    document.body.style.cursor = moveCursor()

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
    return () => {
      document.body.style.cursor = prevCursor
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
    }
  }, [dragging, outputAnchor, selectedNode, updateNodeData, definition, gizmo, allParams])

  if (!gizmoActive || !gizmo || !canvasRect) return null

  // Built from ALL gizmo points (not just currently-visible ones) so aspect
  // handles/outline can resolve their centerPoint/endPoint even if that point
  // itself isn't rendered as a handle.
  const pxAnchor = pxOriginFrac(canvasRect, outputAnchor)
  const { place, along: carry } = transformPlacement(
    definition, currentParams, canvasRect, outputAnchor, bufferW || canvasRect.width,
  )
  // Where each point is before and after the node's Transform.
  const pointContentPos = new Map<string, { x: number; y: number }>()
  const pointScreenPos = new Map<string, { x: number; y: number }>()
  for (const p of gizmo.points) {
    // Fall back to the param's DEFINITION default (not 0) for points the user
    // hasn't dragged yet — else every unset point collapses onto the anchor.
    const xDef = allParams.find((pp) => pp.id === p.xParam)?.default
    const yDef = allParams.find((pp) => pp.id === p.yParam)?.default
    const px = (currentParams[p.xParam] as number) ?? (xDef as number) ?? 0
    const py = (currentParams[p.yParam] as number) ?? (yDef as number) ?? 0
    const content = pointToScreen(p, px, py, canvasRect, pxAnchor)
    pointContentPos.set(p.id, content)
    pointScreenPos.set(p.id, place(content))
  }
  /** An outline or aspect handle, measured on the points and then carried by the Transform. */
  const footprint = (handle: Pick<GizmoAspectHandle, 'centerPoint' | 'endPoint' | 'aspectParam'>) => {
    const g = computeAspectGeometry(handle, gizmo.points, pointContentPos, currentParams, allParams, canvasRect)
    return g && { Cs: place(g.Cs), along: carry(g.along), side: carry(g.side) }
  }

  // The figure sits where the node's coords and Transform put it, so a wire into one
  // of those leaves nowhere right to draw it.
  const placed = !wired.has('coords') && ![...wired].some((id) => id.startsWith('srt_'))
  const figure = placed ? figureOf(definition, currentParams) : undefined
  const known = (uses: string[]) => !uses.some((id) => wired.has(id))
  const figureOrigin = place(pointPxToScreen(0, 0, canvasRect, pxAnchor))
  const figureX = carry({ x: 1, y: 0 }), figureY = carry({ x: 0, y: 1 })

  // Ids of points currently rendered — used to gate connectors (which have no
  // showWhen of their own) so a hidden point set draws no connector.
  const visiblePointIds = new Set(visiblePoints.map((p) => p.id))

  return (
    <div
      className="fixed pointer-events-none z-[55]"
      style={{ left: canvasRect.left, top: canvasRect.top, width: canvasRect.width, height: canvasRect.height }}
    >
      {visibleOutlines.map((outline, i) => {
        const outlineGeom = footprint(outline)
        if (!outlineGeom) return null
        const { Cs, along, side } = outlineGeom
        return (
          <svg key={`outline-${i}`} className="absolute inset-0 w-full h-full overflow-visible pointer-events-none">
            {/* A unit circle or diamond, carried onto the two semi-axes. */}
            <g transform={`matrix(${along.x} ${along.y} ${side.x} ${side.y} ${Cs.x - canvasRect.left} ${Cs.y - canvasRect.top})`}>
              {outline.shape === 'ellipse' ? (
                <circle r={1} fill="none" stroke="var(--indigo)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              ) : (
                <polygon points="1,0 0,1 -1,0 0,-1" fill="none" stroke="var(--indigo)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              )}
            </g>
          </svg>
        )
      })}

      {figure?.path && known(figure.uses) && (
        <svg className="absolute inset-0 w-full h-full overflow-visible pointer-events-none">
          <path
            d={figure.path}
            transform={`matrix(${figureX.x} ${figureX.y} ${figureY.x} ${figureY.y} ${figureOrigin.x - canvasRect.left} ${figureOrigin.y - canvasRect.top})`}
            fill="none" stroke="var(--indigo)" strokeWidth={1} vectorEffect="non-scaling-stroke"
          />
        </svg>
      )}

      {/* 9-point snap targets — visible only while dragging a point, marking the
          canvas anchors (corners / edge-midpoints / centre) the magnet snaps to. */}
      {dragging?.kind === 'point' && (
        <svg className="absolute inset-0 w-full h-full overflow-visible pointer-events-none">
          {[0, 0.5, 1].flatMap((fx) =>
            [0, 0.5, 1].map((fy) => (
              <circle
                key={`snap-${fx}-${fy}`}
                cx={fx * canvasRect.width}
                cy={fy * canvasRect.height}
                r={SNAP_THRESHOLD / 2}
                fill={SNAP_TARGET_COLOR}
                fillOpacity={0.85}
              />
            )),
          )}
        </svg>
      )}

      {gizmo.connectors && gizmo.connectors.length > 0 && (
        <svg className="absolute inset-0 w-full h-full overflow-visible pointer-events-none">
          {gizmo.connectors.map((c) => {
            // Only draw a connector when BOTH its endpoints are visible — else a
            // hidden point set (e.g. the Pinned points while in Stretch mode)
            // would still draw its connector, using stale/off-screen positions.
            if (!visiblePointIds.has(c.from) || !visiblePointIds.has(c.to)) return null
            const from = pointScreenPos.get(c.from)
            const to = pointScreenPos.get(c.to)
            if (!from || !to) return null
            return (
              <line
                key={`${c.from}-${c.to}`}
                x1={from.x - canvasRect.left}
                y1={from.y - canvasRect.top}
                x2={to.x - canvasRect.left}
                y2={to.y - canvasRect.top}
                stroke="var(--indigo)"
                strokeWidth={1.5}
              />
            )
          })}
        </svg>
      )}

      {visiblePoints.map((point) => {
        const pos = pointScreenPos.get(point.id)
        if (!pos) return null
        const isCenter = point.role === 'center'
        return (
          <div
            key={point.id}
            className={cn(
              'absolute nodrag nopan pointer-events-auto touch-none',
              isCenter ? ds.gizmo.center : ds.gizmo.handle,
              markerShapeClass(point.shape),
            )}
            style={{
              left: pos.x - canvasRect.left,
              top: pos.y - canvasRect.top,
              transform: markerTransform(point.shape),
              cursor: moveCursor(),
            }}
            onPointerDown={(e) => {
              e.stopPropagation()
              e.preventDefault()
              setDragging({ kind: 'point', pointId: point.id, xParam: point.xParam, yParam: point.yParam })
            }}
          />
        )
      })}

      {figure?.handles.filter((h) => known(h.uses)).map((handle) => {
        const pos = place(pointPxToScreen(handle.at.x, -handle.at.y, canvasRect, pxAnchor))
        return (
          <div
            key={`figure-${handle.id}`}
            title={handle.title}
            className={cn('absolute nodrag nopan pointer-events-auto touch-none', ds.gizmo.handle, markerShapeClass(handle.marker))}
            style={{
              left: pos.x - canvasRect.left,
              top: pos.y - canvasRect.top,
              transform: markerTransform(handle.marker),
              cursor: moveCursor(),
            }}
            onPointerDown={(e) => {
              e.stopPropagation()
              e.preventDefault()
              setDragging({ kind: 'figure', handleId: handle.id })
            }}
          />
        )
      })}

      {visibleAspectHandles.map((handle) => {
        const geom = footprint(handle)
        if (!geom) return null
        const pos = {
          x: geom.Cs.x + geom.side.x,
          y: geom.Cs.y + geom.side.y,
        }
        return (
          <div
            key={handle.id}
            className={cn(
              'absolute nodrag nopan pointer-events-auto touch-none',
              ds.gizmo.handle,
              markerShapeClass(handle.shape),
            )}
            style={{
              left: pos.x - canvasRect.left,
              top: pos.y - canvasRect.top,
              transform: markerTransform(handle.shape),
              cursor: moveCursor(),
            }}
            onPointerDown={(e) => {
              e.stopPropagation()
              e.preventDefault()
              setDragging({
                kind: 'aspect',
                handleId: handle.id,
                aspectParam: handle.aspectParam,
                centerPoint: handle.centerPoint,
                endPoint: handle.endPoint,
              })
            }}
          />
        )
      })}
    </div>
  )
}
