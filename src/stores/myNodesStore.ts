/**
 * My nodes: made nodes kept in this browser for use in any shader.
 *
 * A shader always carries its own copy of what it uses; `rev` says which saved
 * version that copy is. Saving again raises it, and shaders that hold an older
 * one offer Update.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { bundleOf, sameMade, type MadeBundle } from '../made/edit'
import { mapLevels, offScreen } from '../made/level'
import type { MadeDefs } from '../made/types'
import { graphDocument, useGraphStore } from './graphStore'
import { say } from './noticeStore'

export interface SavedNode { rev: number; bundle: MadeBundle }

const KEY = 'sombra-my-nodes'

export const useMyNodes = create<{ saved: Record<string, SavedNode> }>()(
  persist(() => ({ saved: {} }), { name: KEY, version: 1 }),
)
// Another tab saved a node: show it here too.
if (typeof window !== 'undefined') {
  window.addEventListener?.('storage', (e) => { if (e.key === KEY) void useMyNodes.persist.rehydrate() })
}

/** Write, or put everything back and say so when the browser has no room. */
function store(saved: Record<string, SavedNode>): boolean {
  const before = useMyNodes.getState()
  try {
    useMyNodes.setState({ saved })
    return true
  } catch {
    try { useMyNodes.setState(before) } catch { /* what is stored is still the old list */ }
    say('This browser has no room left for My nodes.')
    return false
  }
}

/** Save made node `id` as it is in the open shader. New copies start with `values`. */
export function saveToMyNodes(id: string, values: Record<string, unknown> = {}): void {
  const { made } = graphDocument()
  if (!made[id]) return
  const rev = Math.max(useMyNodes.getState().saved[id]?.rev ?? 0, made[id].rev ?? 0) + 1
  const inputs = made[id].inputs.map((i) => (i.param && values[i.id] !== undefined
    ? { ...i, param: { ...i.param, default: values[i.id] as typeof i.param.default } } : i))
  const bundle = bundleOf({ ...made, [id]: { ...made[id], rev, inputs } }, id)
  const clean = mapLevels({ nodes: [], edges: [], made: bundle.made }, (l) => ({ nodes: l.nodes.map(offScreen), edges: l.edges })).made
  if (store({ ...useMyNodes.getState().saved, [id]: { rev, bundle: structuredClone({ top: id, made: clean }) } })) {
    useGraphStore.getState().setMadeSaved(id, rev, inputs)
  }
}

export function removeFromMyNodes(id: string): void {
  const { [id]: _gone, ...saved } = useMyNodes.getState().saved
  store(saved)
}

/** 'changed': edited here since it was saved. 'newer': saved again elsewhere, so this shader can update. */
export type SavedState = 'none' | 'saved' | 'changed' | 'newer'

export function savedState(id: string, made: MadeDefs, saved: SavedNode | undefined): SavedState {
  if (!saved || !made[id]) return 'none'
  if (sameMade(bundleOf(made, id), saved.bundle)) return 'saved'
  return saved.rev > (made[id].rev ?? 0) ? 'newer' : 'changed'
}

/** A made node to place, from the open shader or from My nodes. */
export function madeBundle(id: string): MadeBundle | null {
  const { made } = graphDocument()
  return made[id] ? bundleOf(made, id) : useMyNodes.getState().saved[id]?.bundle ?? null
}

/** Put a copy of made node `id` on the open level. */
export function placeMade(id: string, position: { x: number; y: number }): void {
  const bundle = madeBundle(id)
  if (bundle && useGraphStore.getState().addMade(bundle, position) === null) say('A node can’t contain itself.')
}
