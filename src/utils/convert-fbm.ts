/**
 * Turn retired FBM nodes into Noise nodes with Fractal on — the same picture, the
 * same wires and the same embed knob keys.
 *
 * Node ids, param ids and ports are shared by the two types, so only the type
 * changes. Knob keys come from the node's name, so a node that never had one is
 * named what the manifest called it until now ("FBM", "FBM 2").
 */

import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData } from '../nodes/types'
import { FRACTAL_MODE_OPTIONS } from '../nodes/noise/fractal'
import { labelSlug, normalizeNodeLabel } from '../nodes/node-label'
import { topologicalSort } from '../compiler/topological-sort'

export const fbmNodes = (nodes: Node<NodeData>[]) => nodes.filter((n) => n.data.type === 'fbm')

/** The order the manifest numbers unnamed nodes in; graph order when nothing compiles. */
function compileOrder(nodes: Node<NodeData>[], edges: Edge<EdgeData>[]): string[] {
  let used: string[] = []
  try { used = topologicalSort(nodes, edges) } catch { /* no Output node, or a cycle */ }
  return [...new Set([...used, ...nodes.map((n) => n.id)])]
}

export function convertFbmNodes(nodes: Node<NodeData>[], edges: Edge<EdgeData>[]): Node<NodeData>[] {
  const old = new Map(fbmNodes(nodes).map((n) => [n.id, n]))
  if (old.size === 0) return nodes

  const taken = new Set(nodes.flatMap((n) => {
    const label = normalizeNodeLabel(n.data.label)
    return label === undefined ? [] : [labelSlug(label)]
  }))
  const names = new Map<string, string>()
  let count = 0
  for (const id of compileOrder(nodes, edges)) {
    const node = old.get(id)
    if (!node || normalizeNodeLabel(node.data.label) !== undefined) continue
    let name: string
    do { count++; name = count > 1 ? `FBM ${count}` : 'FBM' } while (taken.has(labelSlug(name)))
    names.set(id, name)
  }

  return nodes.map((node) => {
    if (!old.has(node.id)) return node
    const { params } = node.data
    // Noise reads a missing or unknown mode as None; FBM's default was Standard.
    const fractalMode = FRACTAL_MODE_OPTIONS.find((o) => o.value === params.fractalMode)?.value ?? 'standard'
    const label = names.get(node.id) ?? node.data.label
    return { ...node, data: { ...node.data, type: 'noise', label, params: { ...params, fractalMode } } }
  })
}
