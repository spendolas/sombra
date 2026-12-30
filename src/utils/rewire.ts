/**
 * Closing the gap when nodes are deleted: whatever fed a deleted node is wired
 * to whatever it fed, so removing a step from a chain does not break it.
 *
 * Only a wire that carries on through the node counts. For each output:
 *  - an input port of the same type passes through (first wired one wins, so
 *    Mix keeps A), and a node's only input passes to its first output even when
 *    the type changes (Color Ramp, Grayscale);
 *  - a node that starts from coordinates (Noise, Stripes, Image) makes its own
 *    picture, so only a vec2 output passes through it (UV Transform);
 *  - wires into parameters never pass through, except where they are the node's
 *    real inputs (Math's A, B, …).
 */

import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData, NodeDefinition, PortType } from '../nodes/types'
import { isConnectionValid } from '../nodes/connection-validity'
import { nodeRegistry } from '../nodes/registry'
import { resolveParams, userInputs } from '../nodes/resolve-dynamic'

/** The ports that carry a node's content. Math has no input ports: it names the params that are. */
function contentInputs(def: NodeDefinition, params: Record<string, unknown>): Array<{ id: string; type: PortType; default?: unknown }> {
  // A Field says where the effect applies: it is never the picture passing through.
  const inputs = userInputs(def, params).filter((p) => !p.isField)
  if (inputs.length > 0 || !def.previewPorts) return inputs
  const ids = new Set(def.previewPorts(params))
  return resolveParams(def, params)
    .filter((p) => p.connectable && ids.has(p.id))
    .map((p) => ({ id: p.id, type: p.type as PortType }))
}

/** Input ports whose wire stands in for `outputId`, best first. */
function passThroughPorts(def: NodeDefinition, params: Record<string, unknown>, outputId: string): string[] {
  const inputs = contentInputs(def, params)
  const output = def.outputs.find((p) => p.id === outputId)
  if (!output || inputs.length === 0) return []
  if (inputs[0].default === 'auto_uv' && output.type !== 'vec2') return []
  const same = inputs.filter((p) => p.type === output.type)
  if (same.length > 0) return same.map((p) => p.id)
  return inputs.length === 1 && output === def.outputs[0] ? [inputs[0].id] : []
}

/** The wires that replace the ones lost by deleting `removed`. */
export function rewiredEdges(
  nodes: Node<NodeData>[],
  edges: Edge<EdgeData>[],
  removed: ReadonlySet<string>,
): Edge<EdgeData>[] {
  const byId = new Map(nodes.map((n) => [n.id, n]))

  /** Follow an output back through deleted nodes to one that stays. */
  const survivingSource = (
    id: string,
    handle: string,
    seen: ReadonlySet<string>,
  ): { source: string; sourceHandle: string } | null => {
    if (!removed.has(id)) return { source: id, sourceHandle: handle }
    const data = byId.get(id)?.data
    const def = data && nodeRegistry.get(data.type)
    if (!def || seen.has(id)) return null
    const next = new Set(seen).add(id)
    for (const port of passThroughPorts(def, data.params ?? {}, handle)) {
      const wire = edges.find((e) => e.target === id && e.targetHandle === port)
      const found = wire?.sourceHandle && survivingSource(wire.source, wire.sourceHandle, next)
      if (found) return found
    }
    return null
  }

  const keptNodes = nodes.filter((n) => !removed.has(n.id))
  const kept = edges.filter((e) => !removed.has(e.source) && !removed.has(e.target))
  const added: Edge<EdgeData>[] = []
  for (const edge of edges) {
    if (!removed.has(edge.source) || removed.has(edge.target) || !edge.sourceHandle || !edge.targetHandle) continue
    const from = survivingSource(edge.source, edge.sourceHandle, new Set())
    if (!from) continue
    const wire = { ...from, target: edge.target, targetHandle: edge.targetHandle }
    if (!isConnectionValid(wire, keptNodes, [...kept, ...added], (type) => nodeRegistry.get(type))) continue
    const def = nodeRegistry.get(byId.get(from.source)!.data.type)
    added.push({
      id: `${wire.source}-${wire.sourceHandle}-${wire.target}-${wire.targetHandle}`,
      ...wire,
      type: 'typed',
      data: {
        sourcePort: wire.sourceHandle,
        targetPort: wire.targetHandle,
        sourcePortType: def?.outputs.find((p) => p.id === wire.sourceHandle)?.type,
      },
    })
  }
  return added
}
