/**
 * Param preview store — a value being TRIED, not chosen.
 *
 * While a dropdown is open, the highlighted option is shown in the live
 * viewport without being applied: it lives here, never in graphStore, so it
 * reaches no undo history, no localStorage, no share URL and no thumbnail.
 * Only `useLiveCompiler` reads it, overlaying it on the graph it compiles.
 * Ephemeral (not persisted).
 */

import { useCallback } from 'react'
import { create } from 'zustand'
import type { Node } from '@xyflow/react'
import type { NodeData } from '../nodes/types'
import { mapLevels } from '../made/level'
import type { GraphDoc } from '../made/types'

export interface ParamPreview {
  nodeId: string
  /** Params to lay over the node's own, shallowly — the same shape updateNodeData writes. */
  params: Record<string, unknown>
}

interface ParamPreviewState {
  preview: ParamPreview | null
  setPreview: (preview: ParamPreview) => void
  clearPreview: () => void
}

export const useParamPreviewStore = create<ParamPreviewState>((set) => ({
  preview: null,
  setPreview: (preview) => set({ preview }),
  clearPreview: () => set((s) => (s.preview ? { preview: null } : s)),
}))

/** The shader as the viewport should show it: `doc` with the preview laid over its node, whichever level that is on. */
export function withParamPreview(doc: GraphDoc, preview: ParamPreview | null): GraphDoc {
  if (!preview) return doc
  const over = (n: Node<NodeData>) => (n.id === preview.nodeId
    ? { ...n, data: { ...n.data, params: { ...n.data.params, ...preview.params } } }
    : n)
  return mapLevels(doc, (l) => (l.nodes.some((n) => n.id === preview.nodeId) ? { ...l, nodes: l.nodes.map(over) } : l))
}

/** `(paramId, value | null)` for a node's menus: try a value, or stop trying. */
export function useParamPreview(nodeId: string) {
  const setPreview = useParamPreviewStore((state) => state.setPreview)
  const clearPreview = useParamPreviewStore((state) => state.clearPreview)
  return useCallback(
    (paramId: string, value: unknown) => {
      if (value === null) clearPreview()
      else setPreview({ nodeId, params: { [paramId]: value } })
    },
    [nodeId, setPreview, clearPreview],
  )
}
