/** Every made node that can be placed: saved in My nodes, or only in the open shader. */
import { useMemo } from 'react'
import { madeDefinition } from '../made/definitions'
import { documentOf } from '../made/level'
import type { MadeDef, MadeDefs } from '../made/types'
import type { NodeDefinition } from '../nodes/types'
import { useGraphStore } from './graphStore'
import { savedState, useMyNodes, type SavedState } from './myNodesStore'

export interface MyNode { id: string; name: string; saved: boolean; definition: NodeDefinition }

export function useMyNodeList(): MyNode[] {
  const made = useGraphStore((s) => s.made)
  const saved = useMyNodes((s) => s.saved)
  return useMemo(() => {
    const entry = (def: MadeDef, all: MadeDefs, isSaved: boolean): MyNode =>
      ({ id: def.id, name: def.name, saved: isSaved, definition: madeDefinition(def, all) })
    const byName = (a: MyNode, b: MyNode) => a.name.localeCompare(b.name)
    return [
      ...Object.values(saved).map(({ bundle }) => entry(bundle.made[bundle.top], bundle.made, true)).sort(byName),
      ...Object.values(documentOf(useGraphStore.getState()).made).filter((d) => !saved[d.id]).map((d) => entry(d, made, false)).sort(byName),
    ]
  }, [made, saved])
}

export function useSavedState(defId: string | null): SavedState {
  const made = useGraphStore((s) => (defId === null ? null : documentOf(s).made))
  const saved = useMyNodes((s) => (defId === null ? undefined : s.saved[defId]))
  return useMemo(() => (defId === null || !made ? 'none' : savedState(defId, made, saved)), [defId, made, saved])
}
