/**
 * The canvas zoom actions, shared by the zoom bar and the keyboard:
 * Shift+1 frames every node, Shift+2 the selected ones, Shift+0 goes to 100%.
 */

import { useCallback, useEffect } from 'react'
import { useReactFlow } from '@xyflow/react'
import { getFitViewPadding } from '@/components/nodes-panel-layout'
import { useGraphStore } from '@/stores/graphStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { canvasCovered } from '@/utils/canvas-covered'
import { isTextEntry } from '@/utils/text-entry'

const DURATION = 300
/** One small node would otherwise fill the canvas at 400%. */
const SELECTION_MAX_ZOOM = 2

export function useCanvasZoom() {
  const { fitView, zoomTo } = useReactFlow()

  const frameFor = useCallback((duration: number) => {
    void fitView({ padding: getFitViewPadding(useSettingsStore.getState().nodesPanelOpen), duration })
  }, [fitView])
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
