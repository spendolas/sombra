/** Make node, Unpack and going back up: the buttons and shortcuts share these. */
import { useEffect, useRef } from 'react'
import { useReactFlow } from '@xyflow/react'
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

/** How long the canvas takes to shrink into its card (`duration-200` in CanvasCard). */
const CARD_MS = 200

/** Each level keeps its own place: opening frames the insides, going back returns to where you were. */
export function useLevelViewport(frame: () => void): void {
  const level = useGraphStore((s) => s.path.join('/'))
  const { getViewport, setViewport, getNodes } = useReactFlow()
  const places = useRef(new Map<string, ReturnType<typeof getViewport>>())
  const last = useRef(level)
  // Kept in a ref: a new `frame` in the middle of opening must not cancel the framing.
  const frameNow = useRef(frame)
  useEffect(() => { frameNow.current = frame }, [frame])
  useEffect(() => {
    if (last.current === level) return
    places.current.set(last.current, getViewport())
    const back = last.current.startsWith(level)
    last.current = level
    const place = places.current.get(level)
    if (back && place) { void setViewport(place); return }
    let raf = 0, tries = 0
    // The canvas still holds the nodes of the level just left for a frame or two.
    const drawn = () => {
      const on = new Map(getNodes().map((n) => [n.id, n]))
      return useGraphStore.getState().nodes.every((n) => on.get(n.id)?.measured?.width)
    }
    // Keep them framed while the canvas shrinks into its card.
    const follow = (until: number) => {
      frameNow.current()
      if (performance.now() < until) raf = requestAnimationFrame(() => follow(until))
    }
    const whenMeasured = () => {
      if (tries++ < 60 && !drawn()) raf = requestAnimationFrame(whenMeasured)
      else follow(performance.now() + CARD_MS + 50)
    }
    raf = requestAnimationFrame(whenMeasured)
    return () => cancelAnimationFrame(raf)
  }, [level, getViewport, setViewport, getNodes])
}
