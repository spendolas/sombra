/**
 * Which part of a document is open on the canvas.
 *
 * The graph store's `nodes` / `edges` are the level on screen, so every tool
 * that edits nodes works the same inside a made node. `path` names the copies
 * it was opened through; `root` holds the main canvas meanwhile.
 */
import type { Node } from '@xyflow/react'
import type { NodeData } from '../nodes/types'
import { madeIdOf, usedDefs, type GraphDoc, type Level, type MadeDef, type MadeDefs } from './types'

export interface OpenLevel extends Level {
  made: MadeDefs
  path: string[]
  root: Level | null
}

/** A node as it is when off screen: not selected, and not measured. */
export const offScreen = (n: Node<NodeData>): Node<NodeData> => {
  if (!n.selected && !n.dragging && !n.measured) return n
  const { selected: _s, dragging: _d, measured: _m, ...rest } = n
  return rest
}

/** Ids of the made nodes along `path`, outermost first; cut short where a step is gone. */
export function openDefIds(doc: GraphDoc, path: readonly string[]): string[] {
  const ids: string[] = []
  let nodes = doc.nodes
  for (const step of path) {
    const type = nodes.find((n) => n.id === step)?.data.type
    const id = type === undefined ? null : madeIdOf(type)
    if (id === null || !doc.made[id]) break
    ids.push(id)
    nodes = doc.made[id].nodes
  }
  return ids
}

/** Id of the made node that is open, or null on the main canvas. */
export function openDefId(s: Pick<OpenLevel, 'path' | 'root' | 'made' | 'nodes' | 'edges'>): string | null {
  if (s.path.length === 0 || !s.root) return null
  // The levels above the open one are never stale, so `made` can be read as it is.
  return openDefIds({ ...s.root, made: s.made }, s.path)[s.path.length - 1] ?? null
}

const docs = new WeakMap<Node<NodeData>[], { s: OpenLevel; doc: GraphDoc }>()

/** The whole shader, whatever is open. The same object while nothing changed. */
export function documentOf(s: OpenLevel): GraphDoc {
  const hit = docs.get(s.nodes)
  if (hit && hit.s.edges === s.edges && hit.s.made === s.made && hit.s.path === s.path && hit.s.root === s.root) return hit.doc
  const open = openDefId(s)
  const doc: GraphDoc = open === null || !s.root
    ? { nodes: s.nodes, edges: s.edges, made: s.made }
    : { ...s.root, made: { ...s.made, [open]: { ...s.made[open], nodes: s.nodes, edges: s.edges } } }
  docs.set(s.nodes, { s: { nodes: s.nodes, edges: s.edges, made: s.made, path: s.path, root: s.root }, doc })
  return doc
}

/** `doc` with the level `path` leads to on screen (or the deepest one that still exists). */
export function openAt(doc: GraphDoc, path: readonly string[]): OpenLevel {
  const ids = openDefIds(doc, path)
  const made = doc.made
  if (ids.length === 0) return { nodes: doc.nodes, edges: doc.edges, made, path: [], root: null }
  const def = made[ids[ids.length - 1]]
  return { nodes: def.nodes, edges: def.edges, made, path: path.slice(0, ids.length), root: { nodes: doc.nodes, edges: doc.edges } }
}

/** What a level looks like once it is no longer on screen. */
export function closeLevel(doc: GraphDoc): GraphDoc {
  const tidy = <T extends Level>(l: T): T => {
    const nodes = l.nodes.map(offScreen)
    return nodes.every((n, i) => n === l.nodes[i]) ? l : { ...l, nodes }
  }
  return { ...tidy(doc), made: Object.fromEntries(Object.entries(doc.made).map(([k, d]) => [k, tidy(d)])) }
}

/** Forget made nodes the shader no longer uses. */
export function dropUnused(doc: GraphDoc): GraphDoc {
  const made = usedDefs(doc.nodes, doc.made)
  return Object.keys(made).length === Object.keys(doc.made).length ? doc : { ...doc, made }
}

/** `change` on every level: the main canvas and the inside of every made node. */
export function mapLevels(doc: GraphDoc, change: (level: Level, def?: MadeDef) => Level): GraphDoc {
  const made: MadeDefs = {}
  let same = true
  for (const [k, d] of Object.entries(doc.made)) {
    const l = change(d, d)
    made[k] = l.nodes === d.nodes && l.edges === d.edges ? d : { ...d, nodes: l.nodes, edges: l.edges }
    same &&= made[k] === d
  }
  const top = change(doc)
  return { nodes: top.nodes, edges: top.edges, made: same ? doc.made : made }
}
