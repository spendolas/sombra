/**
 * Made nodes back to plain ones, before anything is compiled.
 *
 * Every consumer that turns a graph into a picture (live compiler, thumbnails,
 * viewer, export, embed, perf) takes the flat graph from here, so the code
 * generators and renderers never learn that made nodes exist, and a folded
 * graph gives the very same shader as the loose nodes.
 *
 * A node keeps its id on the main canvas. An inner node gets an id derived from
 * the copies it sits in (flatId), stable from one edit to the next.
 */
import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData } from '../nodes/types'
import { nodeRegistry } from '../nodes/registry'
import { resolveParams } from '../nodes/resolve-dynamic'
import { hashNodeId } from '../nodes/input/random'
import { IN_TYPE, madeIdOf, OUT_TYPE, isEndType, type GraphDoc, type Level, type MadeDef } from './types'

/** cyrb53: 53 bits are plenty to keep the nodes of one graph apart. */
export function hash53(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}

/** The flat id of node `id` inside the copies `path` (ids from the main canvas inwards). */
export const flatId = (path: readonly string[], id: string): string =>
  path.length === 0 ? id : `in-${hash53([...path, id].join('/'))}`

/** A Random node's number comes from its id; under another id the seed makes up the difference. */
export function keepRandomValue(params: Record<string, unknown>, fromId: string, toId: string): Record<string, unknown> {
  const hash = (id: string) => Number(hashNodeId(id).toFixed(6))
  return { ...params, seed: (Number(params.seed) || 0) + hash(fromId) - hash(toId) }
}

/** An outside setting: input `input` of the node `inst` on the main canvas. */
export interface Outside { inst: string; input: string }

export interface FlatGraph extends Level {
  /** Flat id of a made node → the plain node and port its first output shows. */
  shows: Map<string, { node: string; port: string }>
  /** Flat id of an inner node → the flat ids of the copies it sits in. */
  within: Map<string, string[]>
  /** `${node}:${param}` → the main-canvas setting that drives it. Inner settings not listed are internal. */
  drivenBy: Map<string, Outside>
}

interface Ctx extends Level {
  path: string[]
  def?: MadeDef
  parent?: Ctx
  inst?: Node<NodeData>
}

type Src =
  | { node: string; port: string; type?: string }
  | { value: unknown; kind: string; outside: Outside | null }
  | null

export interface FlattenOptions {
  /** One outside slider that drives several settings becomes ONE uniform, so an embed can turn it with one knob. */
  oneUniformPerInput?: boolean
}

/** Cache of inner nodes, so an unrelated edit leaves them the same objects (thumbnails compare params by identity). */
const madeNodes = new WeakMap<Node<NodeData>, Map<string, { over: Array<[string, unknown]>; out: Node<NodeData> }>>()

function innerNode(node: Node<NodeData>, id: string, over: Array<[string, unknown]>): Node<NodeData> {
  let byId = madeNodes.get(node)
  if (!byId) madeNodes.set(node, byId = new Map())
  const hit = byId.get(id)
  if (hit && hit.over.length === over.length && hit.over.every(([k, v], i) => k === over[i][0] && v === over[i][1])) return hit.out
  let params = over.length ? { ...node.data.params, ...Object.fromEntries(over) } : node.data.params
  if (node.data.type === 'random') params = keepRandomValue(params ?? {}, node.id, id)
  const out = { ...node, id, selected: false, data: { ...node.data, params } }
  byId.set(id, { over, out })
  return out
}

const CONSTANTS: Record<string, { type: string; param: string; port: string }> = {
  float: { type: 'float_constant', param: 'value', port: 'value' },
  color: { type: 'color_constant', param: 'color', port: 'color' },
}

export function flattenDoc(doc: GraphDoc, options: FlattenOptions = {}): FlatGraph {
  const shows: FlatGraph['shows'] = new Map()
  const within: FlatGraph['within'] = new Map()
  const drivenBy: FlatGraph['drivenBy'] = new Map()
  const made = (n: Node<NodeData> | undefined): MadeDef | undefined => {
    const id = n && madeIdOf(n.data.type)
    return id ? doc.made[id] : undefined
  }
  if (!doc.nodes.some((n) => madeIdOf(n.data.type) !== null)) return { nodes: doc.nodes, edges: doc.edges, shows, within, drivenBy }

  const outNodes: Node<NodeData>[] = []
  const outEdges: Edge<EdgeData>[] = []
  const children = new Map<string, Ctx>()

  const child = (ctx: Ctx, inst: Node<NodeData>, def: MadeDef): Ctx => {
    const key = flatId(ctx.path, inst.id)
    let c = children.get(key)
    if (!c) children.set(key, c = { nodes: def.nodes, edges: def.edges, path: [...ctx.path, inst.id], def, parent: ctx, inst })
    return c
  }

  /** The value of an unwired outside setting: the copy's own, or that of the menu that drives it. */
  const inputValue = (ctx: Ctx, inputId: string): Extract<Src, { value: unknown }> | null => {
    const input = ctx.def!.inputs.find((i) => i.id === inputId)
    if (!input?.param) return null
    const parent = ctx.parent!
    const link = parent.def?.inputs.find((i) => i.links?.some((l) => l.node === ctx.inst!.id && l.param === inputId))
    if (link) return inputValue(parent, link.id)
    return {
      value: ctx.inst!.data.params?.[inputId] ?? input.param.default,
      kind: input.param.type,
      outside: parent.def ? null : { inst: ctx.inst!.id, input: inputId },
    }
  }

  /** What arrives at `handle` of `nodeId`, followed through any number of made nodes. */
  const into = (ctx: Ctx, nodeId: string, handle: string): Src => {
    const wire = ctx.edges.find((e) => e.target === nodeId && e.targetHandle === handle)
    return wire ? from(ctx, wire.source, wire.sourceHandle ?? '', wire.data?.sourcePortType) : null
  }
  const from = (ctx: Ctx, nodeId: string, handle: string, type?: string): Src => {
    const node = ctx.nodes.find((n) => n.id === nodeId)
    if (!node) return null
    if (node.data.type === IN_TYPE) {
      return ctx.def && ctx.parent ? into(ctx.parent, ctx.inst!.id, handle) ?? inputValue(ctx, handle) : null
    }
    const def = made(node)
    if (def) {
      const c = child(ctx, node, def)
      const end = c.nodes.find((n) => n.data.type === OUT_TYPE)
      return end ? into(c, end.id, handle) : null
    }
    if (madeIdOf(node.data.type) !== null) return null
    return { node: flatId(ctx.path, nodeId), port: handle, type: type ?? nodeRegistry.get(node.data.type)?.outputs.find((o) => o.id === handle)?.type }
  }

  /** Settings each outside slider drives by wire, counted only when they are to share a uniform. */
  const shared = new Map<string, number>()
  const constants = new Map<string, { node: string; port: string }>()
  const constant = (s: Extract<Src, { value: unknown }>, key: string): { node: string; port: string } | null => {
    const c = CONSTANTS[s.kind]
    if (!c) return null
    let hit = constants.get(key)
    if (!hit) {
      const id = `in-${hash53(`const/${key}`)}`
      constants.set(key, hit = { node: id, port: c.port })
      outNodes.push({ id, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type: c.type, params: { [c.param]: s.value } } })
      if (s.outside) drivenBy.set(`${id}:${c.param}`, s.outside)
    }
    return hit
  }

  const visit = (ctx: Ctx, emit: boolean) => {
    for (const node of ctx.nodes) {
      const type = node.data.type
      if (isEndType(type)) continue
      const id = flatId(ctx.path, node.id)
      const def = made(node)
      if (def) {
        const c = child(ctx, node, def)
        if (emit) {
          const end = c.nodes.find((n) => n.data.type === OUT_TYPE)
          const first = end && def.outputs[0] ? into(c, end.id, def.outputs[0].id) : null
          if (first && 'node' in first) shows.set(id, { node: first.node, port: first.port })
        }
        visit(c, emit)
        continue
      }
      if (madeIdOf(type) !== null) continue // what it was made from is gone

      const over: Array<[string, unknown]> = []
      const setting = (handle: string) => resolveParams(nodeRegistry.get(type) ?? { params: [] } as never, node.data.params).find((p) => p.id === handle)
      for (const e of ctx.edges) {
        if (e.target !== node.id || !e.targetHandle) continue
        const s = from(ctx, e.source, e.sourceHandle ?? '', e.data?.sourcePortType)
        if (!s) continue
        let source: { node: string; port: string; type?: string } | null = null
        if ('node' in s) source = s
        else {
          const key = s.outside ? `${s.outside.inst}:${s.outside.input}` : `${id}:${e.targetHandle}`
          const p = setting(e.targetHandle)
          if (!emit) { shared.set(key, (shared.get(key) ?? 0) + 1); continue }
          const oneKnob = options.oneUniformPerInput && s.outside && (shared.get(key) ?? 0) > 1 && CONSTANTS[s.kind]
          if (p && p.type === s.kind && !oneKnob) {
            over.push([e.targetHandle, s.value])
            if (s.outside) drivenBy.set(`${id}:${e.targetHandle}`, s.outside)
            continue
          }
          const c = constant(s, key)
          if (c) source = { ...c, type: s.kind }
        }
        if (!emit || !source) continue
        if (ctx.path.length === 0 && source.node === e.source && source.port === e.sourceHandle) { outEdges.push(e); continue }
        outEdges.push({
          ...e,
          id: `${source.node}-${source.port}-${id}-${e.targetHandle}`,
          source: source.node, sourceHandle: source.port, target: id,
          data: { ...e.data, sourcePort: source.port, targetPort: e.targetHandle, sourcePortType: source.type } as EdgeData,
        })
      }
      if (!emit) continue
      for (const input of ctx.def?.inputs ?? []) {
        for (const l of input.links ?? []) {
          if (l.node !== node.id) continue
          const v = inputValue(ctx, input.id)
          if (!v) continue
          over.push([l.param, v.value])
          if (v.outside) drivenBy.set(`${id}:${l.param}`, v.outside)
        }
      }
      outNodes.push(ctx.path.length === 0 && over.length === 0 ? node : innerNode(node, id, over))
      if (ctx.path.length) within.set(id, ctx.path.map((inst, i) => flatId(ctx.path.slice(0, i), inst)))
    }
  }
  const root: Ctx = { ...doc, path: [] }
  if (options.oneUniformPerInput) visit(root, false)
  visit(root, true)
  return { nodes: outNodes, edges: outEdges, shows, within, drivenBy }
}

/** How many nodes flattening would give, without doing it. Infinity when a made node holds itself. */
export function flatCount(doc: GraphDoc): number {
  const known = new Map<string, number>()
  const count = (nodes: readonly Node<NodeData>[], open: ReadonlySet<string>): number => nodes.reduce((sum, n) => {
    const id = madeIdOf(n.data.type)
    if (id === null) return sum + 1
    if (open.has(id)) return Infinity
    if (!known.has(id)) known.set(id, count(doc.made[id]?.nodes ?? [], new Set(open).add(id)))
    return sum + known.get(id)!
  }, 0)
  return count(doc.nodes, new Set())
}
