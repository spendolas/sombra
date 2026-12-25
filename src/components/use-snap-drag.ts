/**
 * Hold Shift while dragging nodes to snap them to the canvas grid.
 *
 * Shift can go down before the press or at any point during the drag. Snapping
 * is switched on in React Flow's store only while a node is held, because the
 * same flag also changes how far the arrow keys move a node.
 */

import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { useStoreApi } from '@xyflow/react'

/** Half the spacing of the background marks, so nodes can sit on or midway between them. */
export const SNAP_GRID: [number, number] = [32, 32]

const DRAGGABLE = '.react-flow__node, .react-flow__nodesselection'

/** Returns the capture-phase pointerdown handler for an element around the canvas. */
export function useSnapDrag(): (e: ReactPointerEvent) => void {
  const store = useStoreApi()
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  return useCallback((e: ReactPointerEvent) => {
    const held = e.target instanceof Element ? e.target.closest(DRAGGABLE) : null
    if (!held || e.button !== 0 || !e.isPrimary) return

    if (e.shiftKey && !held.classList.contains('nokey')) {
      // Shift+press also starts React Flow's selection box, even over a node.
      // Its opt-out is the `nokey` class, which would block Backspace on a
      // focused node if it stayed, so it is there for this one event only.
      held.classList.add('nokey')
      queueMicrotask(() => held.classList.remove('nokey'))
    }

    stop.current?.()
    // pointermove fires before the mousemove React Flow drags on.
    const onMove = (m: PointerEvent) => store.setState({ snapToGrid: m.shiftKey })
    const onEnd = () => {
      store.setState({ snapToGrid: false })
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onEnd, true)
      window.removeEventListener('pointercancel', onEnd, true)
      stop.current = null
    }
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onEnd, true)
    window.addEventListener('pointercancel', onEnd, true)
    stop.current = onEnd
  }, [store])
}
