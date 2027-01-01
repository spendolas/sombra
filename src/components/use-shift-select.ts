/**
 * Shift+click adds a node to the selection, or takes it out.
 *
 * Shift is not React Flow's multi-select key on purpose: that key also changes
 * what a drag does, and Shift-drag snaps to the grid (use-snap-drag.ts). A
 * press that moved is a drag, so it leaves the selection alone here.
 */

import { useCallback, useRef, type MouseEvent, type PointerEvent } from 'react'
import { useStoreApi } from '@xyflow/react'

const CONTROLS = 'button, input, [role="slider"], .nodrag, .react-flow__handle'
const MOVED = 4

/** Capture-phase handlers for an element around the canvas. */
export function useShiftSelect() {
  const store = useStoreApi()
  const press = useRef<[number, number] | null>(null)

  const onPointerDown = useCallback((e: PointerEvent) => { press.current = [e.clientX, e.clientY] }, [])

  const onClick = useCallback((e: MouseEvent) => {
    if (!e.shiftKey || !(e.target instanceof Element) || !e.target.closest('.react-flow__pane')) return
    if (e.target.closest('[data-slot="selection-pill"]')) return // it floats over the nodes
    const from = press.current
    if (!from || Math.hypot(e.clientX - from[0], e.clientY - from[1]) >= MOVED) return
    // After a box selection, the group's own handle covers its nodes: look under it.
    const hit = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.closest('.react-flow__node'))
    const id = hit?.closest<HTMLElement>('.react-flow__node')?.dataset.id
    if (!hit || !id || hit.closest(CONTROLS)) return

    const { nodeLookup, triggerNodeChanges } = store.getState()
    const node = nodeLookup.get(id)
    if (!node) return
    e.stopPropagation() // React Flow would select this node alone
    triggerNodeChanges([{ id, type: 'select', selected: !node.selected }])
    store.setState({ nodesSelectionActive: false })
  }, [store])

  return { onPointerDown, onClick }
}
