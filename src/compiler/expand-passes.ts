/**
 * Multi-pass node expansion.
 *
 * Some effects genuinely cannot be done in one render pass. A separable Gaussian
 * blur is the motivating case: it must filter horizontally, store the result, and
 * filter vertically. Doing it in a single pass means a 2D gather, which measurably
 * fails at useful radii (see docs/research/2026-07-27-blur-algorithm-bakeoff.md),
 * and asking users to wire two nodes is not an acceptable interface.
 *
 * The compiler assigns exactly one pass depth per node, so instead of reworking
 * partitioning, a node that declares `multiPass` is expanded into a chain of
 * virtual nodes BEFORE compilation:
 *
 *     [blur]                ->   [blur] --color--> [blur__p1]
 *       ^ incoming                 ^ incoming        outgoing ^
 *
 * The first sub-pass keeps the authored id so incoming edges and error reporting
 * still line up; outgoing edges move to the last sub-pass. Every downstream stage
 * — partitionPasses, findTextureBoundaries, the renderers — then works unchanged,
 * and nodes without `multiPass` are returned untouched.
 */

import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData } from '../nodes/types'
import { nodeRegistry } from '../nodes/registry'
import { resolveCurveWires } from './graph-prep'

/** Param key carrying the sub-pass index into a node's generator. */
export const SUB_PASS_PARAM = '__subPass'

/**
 * Sub-pass id suffix. Node ids become GLSL identifiers with hyphens turned into
 * underscores, so this must not produce a double underscore — GLSL ES reserves
 * identifiers containing `__`, and the GPU compile fails outright.
 */
const SUFFIX = '-sp'

/** Map a possibly-expanded node id back to the id the user authored. */
export function baseNodeId(id: string): string {
  const i = id.lastIndexOf(SUFFIX)
  if (i < 0) return id
  const tail = id.slice(i + SUFFIX.length)
  return /^\d+$/.test(tail) ? id.slice(0, i) : id
}

/**
 * Expand every multi-pass node into a chain. Returns the original arrays when
 * nothing needs expanding, so the common path allocates nothing.
 */
export function expandMultiPassNodes(
  nodes: Node<NodeData>[],
  edges: Edge<EdgeData>[],
): {
  nodes: Node<NodeData>[]
  edges: Edge<EdgeData>[]
  /**
   * Authored id → id of its final sub-pass. Callers that render a specific node
   * (the per-node preview) must retarget through this, or they would render only
   * the first sub-pass — a blur would come out filtered on one axis only.
   */
  lastOf: Map<string, string>
} {
  ;({ nodes, edges } = resolveCurveWires(nodes, edges))

  // Which nodes actually need expansion?
  const plans = new Map<
    string,
    {
      count: number
      from: string
      to: string
      routeEdge?: (targetHandle: string, passIndex: number, params: Record<string, unknown>) => boolean
    }
  >()
  for (const node of nodes) {
    const def = nodeRegistry.get(node.data.type)
    const mp = def?.multiPass
    if (!mp) continue
    // A node with nothing wired into its chained input has no upstream texture to
    // filter, so extra passes would only re-read a blank target.
    // A node that FILTERS an upstream texture has nothing to do without one, so
    // the default stands. A node that GENERATES its chain wires `to` during
    // expansion, so requiring it wired first would never let it start.
    if (mp.requiresWiredSource !== false) {
      const hasSource = edges.some((e) => e.target === node.id && e.targetHandle === mp.to)
      if (!hasSource) continue
    }
    const count = Math.max(1, Math.floor(mp.count(node.data.params || {})))
    // A plan is needed whenever there is more than one sub-pass to expand into
    // OR routing has something to filter — a node whose `count` counts VISIBLE
    // sub-passes (e.g. layers, with some hidden) can land on count === 1 while
    // several textures are still wired to it. Without a plan neither filter
    // below applies, and every wired input binds straight into the single pass
    // — the exact sampler pile-up per-sub-pass routing exists to prevent.
    // Expansion itself (the k > 0 duplication loop) stays gated on count > 1;
    // a count === 1 plan just runs one sub-pass keeping the authored id.
    if (count > 1 || mp.routeEdge) plans.set(node.id, { count, from: mp.from, to: mp.to, routeEdge: mp.routeEdge })
  }
  if (plans.size === 0) return { nodes, edges, lastOf: new Map() }

  const outNodes: Node<NodeData>[] = []
  // Sub-pass 0 keeps the authored node id, so an original edge targeting it is
  // never touched by the k > 0 duplication loop below — it must be filtered
  // here instead, or a routeEdge that withholds layer_1/layer_2 from sub-pass 0
  // has no effect, because those edges already point at the authored id.
  const outEdges: Edge<EdgeData>[] = edges.filter((e) => {
    const plan = plans.get(e.target)
    if (!plan || !plan.routeEdge) return true
    if (e.targetHandle === plan.to) return true // that is the chain input
    if (!e.targetHandle) return true
    return plan.routeEdge(e.targetHandle, 0, nodes.find((n) => n.id === e.target)?.data.params || {})
  })
  /** authored id → id of its final sub-pass (what downstream should read) */
  const lastOf = new Map<string, string>()

  for (const node of nodes) {
    const plan = plans.get(node.id)
    if (!plan) {
      outNodes.push(node)
      continue
    }
    let prevId = node.id
    for (let k = 0; k < plan.count; k++) {
      const id = k === 0 ? node.id : `${node.id}${SUFFIX}${k}`
      outNodes.push({
        ...node,
        id,
        data: {
          ...node.data,
          params: { ...(node.data.params || {}), [SUB_PASS_PARAM]: k },
        },
      })
      if (k > 0) {
        outEdges.push({
          id: `${node.id}${SUFFIX}link${k}`,
          source: prevId,
          sourceHandle: plan.from,
          target: id,
          targetHandle: plan.to,
        } as Edge<EdgeData>)
        // Every OTHER incoming edge — connectable params especially — has to reach
        // the later sub-passes too. Without this a wired param feeds only the first
        // sub-pass and the rest silently fall back to the stored default, which for
        // a blur means the two axes disagree and the result is anisotropic.
        for (const e of edges) {
          if (e.target !== node.id) continue
          if (e.targetHandle === plan.to) continue // that is the chain input
          // Without a routing function every edge reaches every sub-pass, which
          // is what a blur's connectable radius needs. With one, an input that
          // belongs to a single step stays there instead of binding into all.
          if (plan.routeEdge && e.targetHandle
              && !plan.routeEdge(e.targetHandle, k, node.data.params || {})) continue
          outEdges.push({ ...e, id: `${e.id}${SUFFIX}${k}`, target: id } as Edge<EdgeData>)
        }
      }
      prevId = id
    }
    lastOf.set(node.id, prevId)
  }

  // Downstream consumers must read the end of the chain, not the head. Only
  // rewire edges that existed before expansion; the internal links are already
  // pointed correctly.
  const rewired = outEdges.map((e) => {
    const last = lastOf.get(e.source)
    if (!last || last === e.source) return e
    if (e.id.startsWith(`${e.source}${SUFFIX}link`)) return e
    return { ...e, source: last }
  })

  return { nodes: outNodes, edges: rewired, lastOf }
}
