/**
 * Nodes the user makes out of other nodes ("Make node" in the editor; a subgraph).
 *
 * A made node is an ordinary node on the canvas whose `data.type` is
 * `made:<id>`; what is inside it lives once per document in `GraphDoc.made`, so
 * every copy shares it. Inside, two extra nodes stand for the outside: Inputs
 * (`made_in`) and Output (`made_out`). Nothing here reaches the compiler:
 * flatten.ts puts the insides back in place before any code is generated.
 */
import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData, NodeParameter, PortType } from '../nodes/types'

export const IN_TYPE = 'made_in'
export const OUT_TYPE = 'made_out'
const PREFIX = 'made:'

/** The empty circle on Inputs / Output: a wire on it adds an input / output. */
export const NEW_HANDLE = 'new_port'

export const madeType = (id: string) => `${PREFIX}${id}`
/** The id of what a node was made from, or null for a built-in node. */
export const madeIdOf = (type: string): string | null => (type.startsWith(PREFIX) ? type.slice(PREFIX.length) : null)
export const isEndType = (type: string) => type === IN_TYPE || type === OUT_TYPE

export interface Level {
  nodes: Node<NodeData>[]
  edges: Edge<EdgeData>[]
}

/** What an outside slider or menu looks like: the inner setting's look, copied when it was pinned. */
export type PinnedParam = Pick<NodeParameter,
  'type' | 'default' | 'min' | 'max' | 'step' | 'display' | 'options' | 'control' | 'connectable' | 'updateMode' | 'warnAbove' | 'warnHint'>

export interface MadeInput {
  id: string
  label: string
  type: PortType
  /** Absent: a plain input circle. Present: a slider, menu, colour or checkbox. */
  param?: PinnedParam
  /** The inner settings a menu or checkbox drives. They take no wire, so they are listed here. */
  links?: Array<{ node: string; param: string }>
  /** Copied from the inner port: a coordinate input, or a Field input. */
  coords?: boolean
  isField?: boolean
}

export interface MadeOutput {
  id: string
  label: string
  type: PortType
}

export interface MadeDef extends Level {
  id: string
  name: string
  inputs: MadeInput[]
  outputs: MadeOutput[]
  /** Which saved version in My nodes this is. Absent: never saved. */
  rev?: number
}

export type MadeDefs = Record<string, MadeDef>

/** A whole shader: the main canvas and everything made nodes hold. */
export interface GraphDoc extends Level {
  made: MadeDefs
}

/** Is made node `id` used, at any depth, inside made node `inside` (or the same one)? */
export function holds(made: MadeDefs, inside: string, id: string, seen = new Set<string>()): boolean {
  if (inside === id) return true
  if (seen.has(inside)) return false
  seen.add(inside)
  return (made[inside]?.nodes ?? []).some((n) => {
    const inner = madeIdOf(n.data.type)
    return inner !== null && holds(made, inner, id, seen)
  })
}

/** The made nodes `nodes` need, at any depth. */
export function usedDefs(nodes: readonly Node<NodeData>[], made: MadeDefs): MadeDefs {
  const out: MadeDefs = {}
  const visit = (list: readonly Node<NodeData>[]) => {
    for (const n of list) {
      const id = madeIdOf(n.data.type)
      if (id === null || out[id] || !made[id]) continue
      out[id] = made[id]
      visit(made[id].nodes)
    }
  }
  visit(nodes)
  return out
}

/** How many copies of made node `id` the document has, on every level. */
export function countCopies(doc: GraphDoc, id: string): number {
  const type = madeType(id)
  return [doc, ...Object.values(doc.made)].reduce((sum, l) => sum + l.nodes.filter((n) => n.data.type === type).length, 0)
}
