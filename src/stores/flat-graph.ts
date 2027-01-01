/**
 * The open document with every made node back in place as plain nodes: the
 * graph that compiles, draws, exports and embeds. Worked out once per change.
 */
import { flatId, flattenDoc, type FlatGraph } from '../made/flatten'
import { documentOf } from '../made/level'
import type { GraphDoc } from '../made/types'
import { useGraphStore } from './graphStore'

const flats = new WeakMap<GraphDoc, FlatGraph>()

export function flatOf(doc: GraphDoc): FlatGraph {
  let flat = flats.get(doc)
  if (!flat) flats.set(doc, flat = flattenDoc(doc))
  return flat
}

export const currentFlatGraph = (): FlatGraph => flatOf(documentOf(useGraphStore.getState()))

/** Re-renders when the document changes. */
export const useFlatGraph = (): FlatGraph => useGraphStore((s) => flatOf(documentOf(s)))

/** The plain node that draws node `id` of the level on screen: a made node shows its first output. */
export const useDrawnBy = (id: string): string => useGraphStore((s) => {
  if (s.path.length === 0 && !s.nodes.some((n) => n.id === id && n.data.type.startsWith('made:'))) return id
  const flat = flatId(s.path, id)
  return flatOf(documentOf(s)).shows.get(flat)?.node ?? flat
})
