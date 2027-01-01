/**
 * Copying part of a graph — shared by Duplicate (Cmd+D) and copy / paste.
 *
 * A "part" is a set of nodes plus every wire INTO them: from each other, and
 * from nodes outside the set, so a copy is fed by the same sources as its
 * original. Wires leaving the set are not copied, because an input takes only
 * one wire. Copies always get fresh node ids (see node-id.ts for why a shared
 * id silently merges two nodes), and their wires are rebuilt against those ids.
 *
 * On the clipboard a part is plain-text JSON in the `.sombra` envelope, so it
 * can be pasted into another tab, and a pasted part goes through the same
 * validation as an opened file.
 */

import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData } from '../nodes/types'
import { labelSlug, NODE_LABEL_MAX, normalizeNodeLabel } from '../nodes/node-label'
import { isEndType, madeIdOf, usedDefs, type MadeDefs } from '../made/types'
import { writeMade } from '../made/read-made'
import { makeNodeId } from './node-id'
import { importFromFile, SOMBRA_FILE_VERSION } from './sombra-file'

export interface GraphPart {
  nodes: Node<NodeData>[]
  edges: Edge<EdgeData>[]
  /** What is inside the made nodes among them (src/made), when they go to another shader. */
  made?: MadeDefs
}

export interface Point {
  x: number
  y: number
}

/** How far a copy is shifted so it does not sit exactly on what it covers. */
export const COPY_OFFSET = 32

/** Only one of these may exist in a graph; the compiler reads the first. */
const SINGLETON_TYPE = 'fragment_output'

/** The selected nodes and every wire into them. */
export function selectedPart(nodes: Node<NodeData>[], edges: Edge<EdgeData>[]): GraphPart {
  const picked = nodes.filter((n) => n.selected && !isEndType(n.data.type))
  const ids = new Set(picked.map((n) => n.id))
  return { nodes: picked, edges: edges.filter((e) => ids.has(e.target)) }
}

/** Top-left corner of a part. */
export function partOrigin(part: GraphPart): Point {
  return {
    x: Math.min(...part.nodes.map((n) => n.position.x)),
    y: Math.min(...part.nodes.map((n) => n.position.y)),
  }
}

/** `label`, or `label 2`, `label 3`… — the first whose embed-key slug is free. */
function freeLabel(label: string, taken: Set<string>): string {
  if (!taken.has(labelSlug(label))) return label
  const base = label.replace(/ \d+$/, '')
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`
    const candidate = base.slice(0, NODE_LABEL_MAX - suffix.length) + suffix
    if (!taken.has(labelSlug(candidate))) return candidate
  }
}

/**
 * A copy of `part` ready to insert into a graph that already holds `existing`,
 * with its top-left corner at `origin` (moved on diagonally while a node
 * already sits exactly there). Copies come back selected. A second Fragment
 * Output is dropped, and a custom name already in use is numbered. A wire from
 * outside the part is kept when its source is still in `existing`.
 */
export function clonePart(part: GraphPart, existing: Node<NodeData>[], origin: Point): GraphPart {
  let hasOutput = existing.some((n) => n.data.type === SINGLETON_TYPE)
  const source = part.nodes.filter((n) => {
    if (n.data.type !== SINGLETON_TYPE) return true
    if (hasOutput) return false
    hasOutput = true
    return true
  })
  if (source.length === 0) return { nodes: [], edges: [] }

  const from = partOrigin({ nodes: source, edges: [] })
  const occupied = new Set(existing.map((n) => `${n.position.x},${n.position.y}`))
  const delta = { x: origin.x - from.x, y: origin.y - from.y }
  while (source.some((n) => occupied.has(`${n.position.x + delta.x},${n.position.y + delta.y}`))) {
    delta.x += COPY_OFFSET
    delta.y += COPY_OFFSET
  }

  const labels = new Set<string>()
  for (const n of existing) {
    const label = normalizeNodeLabel(n.data.label)
    if (label !== undefined) labels.add(labelSlug(label))
  }

  const newIds = new Map<string, string>()
  const nodes = source.map((n): Node<NodeData> => {
    const id = makeNodeId(madeIdOf(n.data.type) === null ? n.data.type : 'made')
    newIds.set(n.id, id)
    // Deep copy: params hold arrays (ramp stops, Stack layers) that must not be shared.
    const data = structuredClone(n.data)
    const label = normalizeNodeLabel(data.label)
    if (label !== undefined) {
      data.label = freeLabel(label, labels)
      labels.add(labelSlug(data.label))
    }
    return {
      id,
      type: 'shaderNode',
      position: { x: n.position.x + delta.x, y: n.position.y + delta.y },
      selected: true,
      data,
    }
  })

  const existingIds = new Set(existing.map((n) => n.id))
  const partIds = new Set(part.nodes.map((n) => n.id))
  const edges = part.edges.flatMap((e): Edge<EdgeData>[] => {
    const outside = !partIds.has(e.source) && existingIds.has(e.source)
    const src = outside ? e.source : newIds.get(e.source)
    const tgt = newIds.get(e.target)
    if (!src || !tgt) return []
    return [{
      id: `${src}-${e.sourceHandle}-${tgt}-${e.targetHandle}`,
      source: src,
      target: tgt,
      sourceHandle: e.sourceHandle,
      targetHandle: e.targetHandle,
      type: 'typed',
      ...(e.data ? { data: structuredClone(e.data) } : {}),
    }]
  })

  return { nodes, edges }
}

/** Clipboard text for a part. */
export function serializePart(part: GraphPart): string {
  const made = writeMade(usedDefs(part.nodes, part.made ?? {}))
  return JSON.stringify({
    sombra: SOMBRA_FILE_VERSION,
    nodes: part.nodes.map(({ id, type, position, data }) => ({ id, type, position, data })),
    edges: part.edges.map(({ id, type, source, target, sourceHandle, targetHandle, data }) =>
      ({ id, type, source, target, sourceHandle, targetHandle, data })),
    ...(made.length > 0 ? { made } : {}),
  })
}

/**
 * The part held in clipboard text, or null when the text is something else.
 * Throws when it claims to be Sombra nodes but fails validation. A wire from
 * outside the part survives only when `existing` holds its source.
 */
export function parsePart(text: string, existing: Node<NodeData>[], existingMade: MadeDefs = {}): GraphPart | null {
  if (!text.trimStart().startsWith('{')) return null
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return null
  }
  if (!json || typeof json !== 'object' || !('sombra' in json)) return null
  const file = json as { nodes?: unknown; edges?: unknown; made?: unknown }
  if (!Array.isArray(file.nodes) || !Array.isArray(file.edges)) return null
  // Validate the wires from outside against the live nodes they start at.
  const own = new Set(file.nodes.map((n) => n?.id))
  const wanted = new Set(file.edges.map((e) => e?.source))
  const sources = existing.filter((n) => wanted.has(n.id) && !own.has(n.id))
  // A made node this shader already has stays as it is here, so check against that one.
  const made = [
    ...(Array.isArray(file.made) ? file.made.filter((d) => !existingMade[String(d?.id)]) : []),
    ...writeMade(existingMade),
  ]
  const imported = importFromFile({ ...file, nodes: [...file.nodes, ...sources], ...(made.length > 0 ? { made } : {}) })
  const nodes = imported.nodes.filter((n) => own.has(n.id))
  const edges = imported.edges.filter((e) => own.has(e.target))
  if (nodes.some((n) => !Number.isFinite(n.position.x) || !Number.isFinite(n.position.y))) {
    throw new Error('Invalid nodes: position must be numeric')
  }
  return nodes.length > 0 ? { nodes, edges, made: usedDefs(nodes, imported.made) } : null
}
