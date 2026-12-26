/**
 * True while a wire is being dragged over the element in `ref`.
 *
 * Hit-tests the drag's own position: touch and pen drags capture the pointer, so
 * the element never sees pointerenter. The selector returns a boolean, so the
 * caller re-renders only when the drag enters or leaves, not on every move.
 */
import type { RefObject } from 'react'
import { useConnection } from '@xyflow/react'

export function useConnectionOver(ref: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  return useConnection((c) => {
    if (!c.inProgress || !enabled || !c.pointer) return false
    const el = ref.current
    if (!el) return false
    // `pointer` is the raw drag position in px relative to the React Flow
    // container (not flow units, and never snapped to a nearby handle as `to` is).
    const pane = el.closest('.react-flow')?.getBoundingClientRect()
    if (!pane) return false
    const x = pane.left + c.pointer.x, y = pane.top + c.pointer.y
    const r = el.getBoundingClientRect()
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  })
}
