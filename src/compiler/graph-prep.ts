/**
 * Graph rewrite run before every compile path (called by expand-passes.ts).
 *
 * A `curve` wire carries points, not a per-pixel value, so it cannot cross into the shader.
 * It is resolved here instead: the wired Curve node's points are copied onto the consumer and the
 * wire is dropped. Nodes with curve ports also get WIRED_PARAM, the list of their wired inputs,
 * because a generator cannot otherwise tell a wired Position from the typed X / Y.
 */
import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData } from '../nodes/types'
import { nodeRegistry } from '../nodes/registry'

export const WIRED_PARAM = '__wired'

export function resolveCurveWires(nodes: Node<NodeData>[], edges: Edge<EdgeData>[]) {
  const dropped = new Set<string>()
  const byId = new Map(nodes.map((n) => [n.id, n]))
  let changed = false
  const out = nodes.map((node) => {
    const ports = nodeRegistry.get(node.data.type)?.inputs.filter((p) => p.type === 'curve') ?? []
    if (ports.length === 0) return node
    changed = true
    const incoming = edges.filter((e) => e.target === node.id)
    const params: Record<string, unknown> = { ...node.data.params }
    for (const port of ports) {
      const edge = incoming.find((e) => e.targetHandle === port.id)
      if (!edge) continue
      dropped.add(edge.id)
      params[port.id] = byId.get(edge.source)?.data.params?.points
    }
    params[WIRED_PARAM] = incoming.map((e) => e.targetHandle ?? '')
    return { ...node, data: { ...node.data, params } }
  })
  if (!changed) return { nodes, edges }
  return { nodes: out, edges: dropped.size ? edges.filter((e) => !dropped.has(e.id)) : edges }
}
