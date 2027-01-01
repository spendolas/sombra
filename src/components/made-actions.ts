/** Make node, Unpack and going back up: the buttons and shortcuts share these. */
import { useEffect, useRef } from 'react'
import { useReactFlow, useStoreApi } from '@xyflow/react'
import { showLevel } from '@/components/level-transition'
import { useGraphStore } from '@/stores/graphStore'
import { useNaming } from '@/stores/namingStore'
import { canFold } from '@/made/edit'
import { madeIdOf } from '@/made/types'
import { canvasCovered } from '@/utils/canvas-covered'
import { isTextEntry } from '@/utils/text-entry'

export const MOD = typeof navigator !== 'undefined' && /Mac|iP/.test(navigator.platform) ? '⌘' : 'Ctrl+'
export const SHIFT = MOD === '⌘' ? '⇧' : 'Shift+'

/** Fold the selection into one node, with its name open to type over. */
export function makeNodeFromSelection(): void {
  const s = useGraphStore.getState()
  const id = s.makeNode(s.nodes.filter((n) => n.selected && canFold(n)).map((n) => n.id))
  if (id !== null) useNaming.setState({ nodeId: id })
}

export function unpackSelection(): void {
  const s = useGraphStore.getState()
  for (const n of s.nodes) if (n.selected && madeIdOf(n.data.type) !== null) s.unpackNode(n.id)
}

export function useMadeShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTextEntry(e.target) || canvasCovered()) return
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === 'KeyG') {
        e.preventDefault() // the browser's "find next"
        if (!e.repeat) (e.shiftKey ? unpackSelection : makeNodeFromSelection)()
      } else if (e.key === 'Escape' && !e.repeat) {
        // An open menu or colour picker takes Escape first.
        if (document.querySelector('[role="listbox"], [data-slot="color-picker"]')) return
        const { path, closeTo } = useGraphStore.getState()
        if (path.length > 0) closeTo(path.length - 1)
      }
    }
    // Capture: by the time it bubbles here, the menu that took it has closed.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
}

/**
 * Each level keeps its own place: opening frames the insides, going back returns
 * to where you were. The level stays hidden (level-transition.ts) until it is there.
 */
export function useLevelViewport(frame: () => void): void {
  const level = useGraphStore((s) => s.path.join('/'))
  const { getViewport, setViewport, getNodes } = useReactFlow()
  const store = useStoreApi()
  const places = useRef(new Map<string, ReturnType<typeof getViewport>>())
  const last = useRef(level)
  // Kept in a ref: a new `frame` in the middle of opening must not cancel the framing.
  const frameNow = useRef(frame)
  useEffect(() => { frameNow.current = frame }, [frame])
  useEffect(() => {
    if (last.current === level) return
    places.current.set(last.current, getViewport())
    const place = last.current.startsWith(level) ? places.current.get(level) : undefined
    last.current = level
    let raf = 0, tries = 0
    const next = (then: () => void) => { raf = requestAnimationFrame(then) }
    // For a frame or two the canvas still holds the nodes of the level just left, and its old size.
    const ready = () => {
      const on = new Map(getNodes().map((n) => [n.id, n]))
      const { domNode, width, height } = store.getState()
      return useGraphStore.getState().nodes.every((n) => on.get(n.id)?.measured?.width)
        && (!domNode || (domNode.offsetWidth === width && domNode.offsetHeight === height))
    }
    const settle = () => {
      if (tries++ < 60 && !ready()) { next(settle); return }
      if (place) void setViewport(place)
      else frameNow.current()
      // One frame for React to draw the nodes there, then show them.
      next(() => next(showLevel))
    }
    next(settle)
    return () => cancelAnimationFrame(raf)
  }, [level, getViewport, setViewport, getNodes, store])
}
