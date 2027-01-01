/**
 * What counts as ONE undo step, and how a step is restored.
 *
 * A press-and-drag is one step however long the pointer rests in the middle of
 * it, and two presses are always two steps. Edits without a pointer (arrow
 * keys, typing) join up when they change the same thing in quick succession.
 */
import type { Node } from '@xyflow/react'
import type { NodeData } from '../nodes/types'
import { carryUiState } from '../nodes/node-ui'
import { documentOf, offScreen, type OpenLevel } from '../made/level'
import type { Level } from '../made/types'

/** The whole document, and which made node was open when the edit was made. */
export type HistoryEntry = OpenLevel

/** Snapshots share every untouched node, so a deep history costs little memory. */
export const MAX_HISTORY = 200
const JOIN_MS = 800

// ── Pointer presses ──────────────────────────────────────────────────────────

let press = 0
let down = false
/** Outlasts `down` by a moment, for handlers that write their last value on release. */
let writing = false

if (typeof document !== 'undefined') {
  const release = () => {
    const ended = press
    down = false
    setTimeout(() => { if (ended === press) writing = false }, 0)
  }
  window.addEventListener('pointerdown', (e) => { if (e.isPrimary) { press++; down = writing = true } }, true)
  window.addEventListener('pointerup', (e) => { if (e.isPrimary) release() }, true)
  window.addEventListener('pointercancel', (e) => { if (e.isPrimary) release() }, true)
  // A release outside the window is never reported; the next move shows it.
  window.addEventListener('pointermove', (e) => { if (down && e.isPrimary && e.buttons === 0) release() }, true)
}

/** Is a mouse button, finger or pen down right now? */
export const pointerHeld = () => down

/** Names an edit: which press made it, what it is about, and what exactly it changed. */
export function editKey(subject: string, detail: string): string {
  return `${press}|${subject}|${detail}`
}

/** Does the edit `key` belong to the step that `lastKey` started? */
export function joinsLastStep(key: string, lastKey: string | null, lastTime: number, now: number): boolean {
  if (lastKey === null) return false
  if (key === lastKey && now - lastTime < JOIN_MS) return true
  const untilDetail = (k: string) => k.slice(0, k.lastIndexOf('|') + 1)
  return writing && untilDetail(key) === untilDetail(lastKey)
}

export function pushHistory(past: HistoryEntry[], entry: HistoryEntry): HistoryEntry[] {
  return [...past, entry].slice(-MAX_HISTORY)
}

// ── Comparing ────────────────────────────────────────────────────────────────

export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a), kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) =>
    k in b && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/** A drag back to the start lands a rounding error away from it. */
const samePlace = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01

/** The same shader graph and layout; selection, measurements and open sections aside. */
export function sameGraph(a: Level, b: Level): boolean {
  if (a.nodes.length !== b.nodes.length || a.edges.length !== b.edges.length) return false
  const content = (n: Node<NodeData>) => ({ ...n.data, ui: undefined })
  return a.nodes.every((n, i) => {
    const m = b.nodes[i]
    return n === m || (n.id === m.id && samePlace(n.position, m.position) &&
      (n.data === m.data || sameValue(content(n), content(m))))
  }) && a.edges.every((e, i) => {
    const f = b.edges[i]
    return e === f || (e.id === f.id && e.source === f.source && e.target === f.target &&
      e.sourceHandle === f.sourceHandle && e.targetHandle === f.targetHandle)
  })
}

/** The same document, whichever made node is open. */
export function sameDocument(a: HistoryEntry, b: HistoryEntry): boolean {
  const x = documentOf(a), y = documentOf(b)
  if (!sameGraph(x, y)) return false
  if (x.made === y.made) return true
  const ids = Object.keys(x.made)
  const rest = ({ nodes: _n, edges: _e, ...d }: (typeof x.made)[string]) => d
  return ids.length === Object.keys(y.made).length && ids.every((id) => {
    const d = x.made[id], e = y.made[id]
    return d === e || (!!e && sameGraph(d, e) && sameValue(rest(d), rest(e)))
  })
}

// ── Restoring ────────────────────────────────────────────────────────────────

/**
 * `entry` as it should look now. Selecting and opening sections are not edits,
 * so what is on screen keeps them. Only when deleted nodes come back does the
 * selection come back too, so they are what is selected. Measured sizes always
 * stay current: they describe the DOM, not the graph. An edit made in another
 * made node opens that one, so the change is in view.
 */
export function restoreEntry(entry: HistoryEntry, current: HistoryEntry): HistoryEntry {
  if (!sameValue(entry.path, current.path)) return { ...entry, nodes: entry.nodes.map(offScreen) }
  const liveNodes = new Map(current.nodes.map((n) => [n.id, n]))
  const liveEdges = new Map(current.edges.map((e) => [e.id, e]))
  const nodesReturn = entry.nodes.some((n) => !liveNodes.has(n.id))
  return {
    ...entry,
    nodes: carryUiState(entry.nodes, current.nodes).map((n) => {
      const now = liveNodes.get(n.id)
      const selected = nodesReturn || !now ? n.selected : now.selected
      const measured = now ? now.measured : n.measured
      if (!n.dragging && n.selected === selected && n.measured === measured) return n
      return { ...n, dragging: false, selected, measured }
    }),
    edges: entry.edges.map((e) => {
      const now = liveEdges.get(e.id)
      const selected = nodesReturn ? e.selected : now?.selected
      return !!e.selected === !!selected ? e : { ...e, selected }
    }),
  }
}
