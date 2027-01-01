/**
 * The canvas zoom actions, shared by the zoom bar and the keyboard:
 * Shift+1 frames every node, Shift+2 the selected ones, Shift+0 goes to 100%.
 */

import { useCallback, useEffect } from 'react'
import { getViewportForBounds, useReactFlow, useStoreApi, type Rect } from '@xyflow/react'
import { getFitViewPadding } from '@/components/nodes-panel-layout'
import { useGraphStore } from '@/stores/graphStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { canvasCovered } from '@/utils/canvas-covered'
import { isTextEntry } from '@/utils/text-entry'

const DURATION = 300
/** One small node would otherwise fill the canvas at 400%. */
const SELECTION_MAX_ZOOM = 2

/**
 * What the nodes cover as drawn, in canvas units. React Flow's own bounds leave
 * out a preview that sits above its node, so its fit ends up too high.
 */
function drawnBounds(canvas: HTMLElement): Rect | null {
  const plane = canvas.querySelector('.react-flow__viewport')
  const cards = [...canvas.querySelectorAll('.react-flow__node header')].map((h) => h.parentElement!.getBoundingClientRect())
  if (!plane || cards.length === 0) return null
  // The plane has no size of its own: its corner is the canvas origin.
  const origin = plane.getBoundingClientRect()
  const { a: zoom } = new DOMMatrix(getComputedStyle(plane).transform)
  const x = Math.min(...cards.map((r) => r.left)), y = Math.min(...cards.map((r) => r.top))
  const right = Math.max(...cards.map((r) => r.right)), bottom = Math.max(...cards.map((r) => r.bottom))
  return { x: (x - origin.x) / zoom, y: (y - origin.y) / zoom, width: (right - x) / zoom, height: (bottom - y) / zoom }
}

export function useCanvasZoom() {
  const { fitView, zoomTo, setViewport } = useReactFlow()
  const store = useStoreApi()

  const frameFor = useCallback((duration: number) => {
    const { domNode, width, height, minZoom, maxZoom } = store.getState()
    const bounds = domNode && drawnBounds(domNode)
    if (!bounds) return
    void setViewport(getViewportForBounds(bounds, width, height, minZoom, maxZoom, getFitViewPadding(useSettingsStore.getState().nodesPanelOpen)), { duration })
  }, [store, setViewport])
  const frameAll = useCallback(() => frameFor(DURATION), [frameFor])
  const frameAllNow = useCallback(() => frameFor(0), [frameFor])

  const frameSelection = useCallback(() => {
    const nodes = useGraphStore.getState().nodes.filter((n) => n.selected)
    if (nodes.length === 0) return
    void fitView({
      nodes,
      padding: getFitViewPadding(useSettingsStore.getState().nodesPanelOpen),
      maxZoom: SELECTION_MAX_ZOOM,
      duration: DURATION,
    })
  }, [fitView])

  const zoomToActualSize = useCallback(() => { void zoomTo(1, { duration: DURATION }) }, [zoomTo])

  return { frameAll, frameAllNow, frameSelection, zoomToActualSize }
}

export function useZoomShortcuts(): void {
  const { frameAll, frameSelection, zoomToActualSize } = useCanvasZoom()

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return
      // Physical key position (e.code) so it works on any keyboard layout
      const action = { Digit0: zoomToActualSize, Digit1: frameAll, Digit2: frameSelection }[e.code]
      if (!action || isTextEntry(e.target) || canvasCovered()) return
      e.preventDefault()
      if (!e.repeat) action()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [frameAll, frameSelection, zoomToActualSize])
}
