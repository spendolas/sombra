/**
 * ImageCropEditor — picks which part of the Image node's picture the node uses.
 *
 * Shows the WHOLE picture, faded outside the crop. Independent of the node's
 * scale / rotate / offset: those apply to the cropped result. Drag inside to move the
 * crop, or an edge or corner to resize it. The source picture is never cut.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useGraphStore } from '@/stores/graphStore'
import type { ImageCrop } from '@/nodes/input/image'
import { moveCursor } from '@/utils/cursors'
import { ds } from '@/generated/ds'

/** Smallest crop, as a fraction of the picture's edge. */
const MIN_SIZE = 0.02
/** How close (CSS px) the pointer must be to an edge to grab it. */
const GRAB = 8

/** Which sides a drag moves: −1 = left / top, 1 = right / bottom, 0 = neither. */
interface Grip { x: -1 | 0 | 1; y: -1 | 0 | 1 }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
/** 4 decimals: finer than a pixel at 4096, and keeps saved files short. */
const round = (v: number) => Math.round(v * 1e4) / 1e4

function dragCrop(start: ImageCrop, grip: Grip, dx: number, dy: number): ImageCrop {
  const axis = (pos: number, size: number, side: -1 | 0 | 1, moving: boolean, d: number): [number, number] => {
    if (moving) return [clamp(pos + d, 0, 1 - size), size]
    if (side < 0) {
      const p = clamp(pos + d, 0, pos + size - MIN_SIZE)
      return [p, pos + size - p]
    }
    if (side > 0) return [pos, clamp(size + d, MIN_SIZE, 1 - pos)]
    return [pos, size]
  }
  const moving = grip.x === 0 && grip.y === 0
  const [cropX, cropW] = axis(start.cropX, start.cropW, grip.x, moving, dx)
  const [cropY, cropH] = axis(start.cropY, start.cropH, grip.y, moving, dy)
  return { cropX: round(cropX), cropY: round(cropY), cropW: round(cropW), cropH: round(cropH) }
}

function cursorFor(grip: Grip | null): string {
  if (!grip) return 'default'
  if (grip.x === 0 && grip.y === 0) return moveCursor()
  if (grip.x === 0) return 'ns-resize'
  if (grip.y === 0) return 'ew-resize'
  return grip.x === grip.y ? 'nwse-resize' : 'nesw-resize'
}

export function ImageCropEditor({ nodeId, data, crop, src, aspect }: {
  nodeId: string
  data: Record<string, unknown>
  crop: ImageCrop
  src: string
  aspect: number
}) {
  const updateNodeData = useGraphStore((s) => s.updateNodeData)
  const boxRef = useRef<HTMLDivElement>(null)
  const dataRef = useRef(data)
  dataRef.current = data
  const dragRef = useRef<{ grip: Grip; x: number; y: number; start: ImageCrop } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [cursor, setCursor] = useState('default')

  const gripAt = useCallback((clientX: number, clientY: number): Grip | null => {
    const r = boxRef.current?.getBoundingClientRect()
    if (!r) return null
    // The canvas may be zoomed: measure in on-screen px so the grab zone stays usable.
    const x0 = r.left + crop.cropX * r.width, x1 = x0 + crop.cropW * r.width
    const y0 = r.top + crop.cropY * r.height, y1 = y0 + crop.cropH * r.height
    if (clientX < x0 - GRAB || clientX > x1 + GRAB || clientY < y0 - GRAB || clientY > y1 + GRAB) return null
    // On a tiny crop both edges are in reach: take the nearer one.
    const side = (p: number, a: number, b: number): -1 | 0 | 1 => {
      const da = Math.abs(p - a), db = Math.abs(p - b)
      if (Math.min(da, db) > Math.min(GRAB, (b - a) / 3 + 2)) return 0
      return da <= db ? -1 : 1
    }
    return { x: side(clientX, x0, x1), y: side(clientY, y0, y1) }
  }, [crop])

  const onPointerDown = (e: React.PointerEvent) => {
    const grip = gripAt(e.clientX, e.clientY)
    if (!grip) return
    e.stopPropagation()
    e.preventDefault()
    dragRef.current = { grip, x: e.clientX, y: e.clientY, start: crop }
    document.body.style.cursor = cursorFor(grip)
    setDragging(true)
  }

  // Listeners live on `window` for the drag, so a release anywhere ends it.
  useEffect(() => {
    if (!dragging) return
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current
      const r = boxRef.current?.getBoundingClientRect()
      if (!drag || !r) return
      e.preventDefault()
      const next = dragCrop(drag.start, drag.grip, (e.clientX - drag.x) / r.width, (e.clientY - drag.y) / r.height)
      updateNodeData(nodeId, { params: { ...dataRef.current, ...next } })
    }
    const onEnd = () => {
      dragRef.current = null
      document.body.style.cursor = ''
      setDragging(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      document.body.style.cursor = ''
    }
  }, [dragging, nodeId, updateNodeData])

  const pct = (v: number) => `${v * 100}%`
  const corners = [[0, 0], [1, 0], [0, 1], [1, 1]]
  return (
    <div
      ref={boxRef}
      data-crop-editor
      className={`${ds.imageViewportOverlay.root} w-full touch-none select-none`}
      style={{ aspectRatio: aspect, cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={(e) => { if (!dragRef.current) setCursor(cursorFor(gripAt(e.clientX, e.clientY))) }}
    >
      <img src={src} alt="" draggable={false} className="absolute inset-0 w-full h-full opacity-30 pointer-events-none" />
      <img
        src={src} alt="" draggable={false}
        className="absolute inset-0 w-full h-full pointer-events-none"
        style={{
          clipPath: `inset(${pct(crop.cropY)} ${pct(1 - crop.cropX - crop.cropW)} ${pct(1 - crop.cropY - crop.cropH)} ${pct(crop.cropX)})`,
        }}
      />
      <div
        className="absolute border border-indigo pointer-events-none"
        style={{ left: pct(crop.cropX), top: pct(crop.cropY), width: pct(crop.cropW), height: pct(crop.cropH) }}
      >
        {corners.map(([x, y]) => (
          <span
            key={`${x}${y}`}
            className="absolute size-[6px] -translate-x-1/2 -translate-y-1/2 bg-surface border border-indigo"
            style={{ left: pct(x), top: pct(y) }}
          />
        ))}
      </div>
    </div>
  )
}
