/**
 * Edits that make, open up and change made nodes. Pure: an open level in, the
 * changed one out, or null when there is nothing to do. The graph store wraps
 * each in one undo step.
 */
import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData, NodeParameter, PortDefinition, PortType } from '../nodes/types'
import { nodeRegistry } from '../nodes/registry'
import { resolveParams, userInputs } from '../nodes/resolve-dynamic'
import { normalizeNodeLabel } from '../nodes/node-label'
import { isConnectionValid, type ConnectionCandidate } from '../nodes/connection-validity'
import { makeNodeId } from '../utils/node-id'
import { hash53, keepRandomValue } from './flatten'
import { dropUnused, documentOf, mapLevels, openAt, openDefId, type OpenLevel } from './level'
import {
  holds, IN_TYPE, isEndType, madeIdOf, madeType, NEW_HANDLE, OUT_TYPE,
  type GraphDoc, type MadeDef, type MadeDefs, type MadeInput, type MadeOutput, type PinnedParam,
} from './types'

type GNode = Node<NodeData>
type GEdge = Edge<EdgeData>

const freshId = () => hash53(makeNodeId('d'))
const NODE_WIDTH = 212
const widthOf = (n: GNode) => n.measured?.width ?? NODE_WIDTH
const heightOf = (n: GNode) => n.measured?.height ?? 200

export function wire(source: string, sourceHandle: string, target: string, targetHandle: string, type?: PortType): GEdge {
  return {
    id: `${source}-${sourceHandle}-${target}-${targetHandle}`,
    type: 'typed', source, sourceHandle, target, targetHandle,
    data: { sourcePort: sourceHandle, targetPort: targetHandle, ...(type ? { sourcePortType: type } : {}) },
  }
}

/** `want`, or `want 2`, `want 3`… */
export function freeName(want: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()))
  const base = want.replace(/ \d+$/, '')
  let name = want
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`
  return name
}

const defOf = (n: GNode) => nodeRegistry.get(n.data.type)
const nodeName = (n: GNode) => normalizeNodeLabel(n.data.label) ?? defOf(n)?.label ?? 'Node'
const portOf = (n: GNode, id: string): PortDefinition | undefined => {
  const def = defOf(n)
  return def && userInputs(def, n.data.params).find((p) => p.id === id)
}
const settingOf = (n: GNode, id: string): NodeParameter | undefined => {
  const def = defOf(n)
  return def && resolveParams(def, n.data.params).find((p) => p.id === id)
}

/** A setting's look, to draw it again on the outside. Its value now is where the outside one starts. */
function pinned(p: NodeParameter, value: unknown): PinnedParam {
  const { type, min, max, step, display, options, control, connectable, updateMode, warnAbove, warnHint } = p
  const out = { type, default: (value ?? p.default) as PinnedParam['default'], min, max, step, display, options, control, connectable, updateMode, warnAbove, warnHint }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as PinnedParam
}

/** The input an inner port or setting would become on the outside. */
function inputFor(node: GNode, handle: string, taken: readonly MadeInput[]): MadeInput | null {
  const names = taken.map((i) => i.label)
  const named = (label: string) =>
    names.some((n) => n.toLowerCase() === label.toLowerCase()) ? freeName(`${nodeName(node)} ${label}`, names) : label
  const param = settingOf(node, handle)
  if (param) {
    if (param.type === 'vec2' || param.type === 'vec3') return null
    return {
      id: freshId(), label: named(param.label),
      type: param.type === 'color' ? 'color' : 'float',
      param: pinned(param, node.data.params?.[handle]),
    }
  }
  const port = portOf(node, handle)
  if (!port || port.type === 'sampler2D') return null
  return {
    id: freshId(), label: named(port.label), type: port.type,
    ...(port.default === 'auto_uv' ? { coords: true } : {}),
    ...(port.isField ? { isField: true } : {}),
  }
}

/** Put `doc` back on screen at the same level, without the made nodes it no longer uses. */
const reopen = (doc: GraphDoc, path: readonly string[]): OpenLevel => openAt(dropUnused(doc), path)

const updateDef = (s: OpenLevel, id: string, patch: Partial<MadeDef>): OpenLevel =>
  ({ ...s, made: { ...s.made, [id]: { ...s.made[id], ...patch } } })

// ── Make / unpack ────────────────────────────────────────────────────────────

/** The chosen nodes, plus any that sit between them: leaving those out would put a loop around the new node. */
function withBetween(nodes: GNode[], edges: GEdge[], ids: Iterable<string>): Set<string> {
  const picked = new Set(ids)
  const reach = (from: 'source' | 'target', to: 'source' | 'target') => {
    const seen = new Set(picked)
    const queue = [...picked]
    while (queue.length) {
      const id = queue.pop()!
      for (const e of edges) if (e[from] === id && !seen.has(e[to])) { seen.add(e[to]); queue.push(e[to]) }
    }
    return seen
  }
  const after = reach('source', 'target'), before = reach('target', 'source')
  return new Set(nodes.filter((n) => picked.has(n.id) || (after.has(n.id) && before.has(n.id))).map((n) => n.id))
}

/** May this node go inside a made node (or come out of one) at all? */
export const canFold = (n: GNode) => !isEndType(n.data.type) && n.data.type !== 'fragment_output'

export function makeNode(s: OpenLevel, ids: Iterable<string>): { level: OpenLevel; id: string } | null {
  const chosen = new Set(ids)
  const start = s.nodes.filter((n) => chosen.has(n.id) && canFold(n)).map((n) => n.id)
  if (start.length === 0) return null
  const inside = withBetween(s.nodes, s.edges, start)
  const nodes = s.nodes.filter((n) => inside.has(n.id))
  const byId = new Map(s.nodes.map((n) => [n.id, n]))

  const id = makeNodeId('made')
  const inId = makeNodeId(IN_TYPE), outId = makeNodeId(OUT_TYPE)
  const innerEdges = s.edges.filter((e) => inside.has(e.source) && inside.has(e.target))
  const kept = s.edges.filter((e) => !inside.has(e.source) && !inside.has(e.target))

  // One input per thing that fed the nodes from outside.
  const inputs: MadeInput[] = []
  const bySource = new Map<string, GEdge[]>()
  for (const e of s.edges) {
    if (inside.has(e.source) || !inside.has(e.target) || !e.targetHandle) continue
    const key = `${e.source}/${e.sourceHandle}`
    bySource.set(key, [...(bySource.get(key) ?? []), e])
  }
  for (const wires of bySource.values()) {
    const found = wires.map((e) => inputFor(byId.get(e.target)!, e.targetHandle!, inputs)).filter((i) => i !== null)
    if (found.length === 0) continue
    const first = found[0]
    const source = defOf(byId.get(wires[0].source)!)?.outputs.find((p) => p.id === wires[0].sourceHandle)
    const input: MadeInput = found.every((i) => i.type === first.type && i.param?.type === first.param?.type && i.isField === first.isField && i.coords === first.coords)
      ? first
      : { id: first.id, label: source?.label ?? first.label, type: source?.type ?? first.type }
    inputs.push(input)
    for (const e of wires) innerEdges.push(wire(inId, input.id, e.target, e.targetHandle!, input.type))
    kept.push(wire(wires[0].source, wires[0].sourceHandle!, id, input.id, source?.type))
  }

  // One output per inner port that fed something outside.
  const outputs: MadeOutput[] = []
  const addOutput = (node: GNode, port: string): string => {
    const p = defOf(node)?.outputs.find((o) => o.id === port)
    const out = { id: freshId(), label: freeName(p?.label ?? 'Output', outputs.map((o) => o.label)), type: p?.type ?? 'color' as PortType }
    outputs.push(out)
    innerEdges.push(wire(node.id, port, outId, out.id, out.type))
    return out.id
  }
  const byPort = new Map<string, string>()
  for (const e of s.edges) {
    if (!inside.has(e.source) || inside.has(e.target) || !e.sourceHandle || !e.targetHandle) continue
    const key = `${e.source}/${e.sourceHandle}`
    if (!byPort.has(key)) byPort.set(key, addOutput(byId.get(e.source)!, e.sourceHandle))
    const port = byPort.get(key)!
    kept.push(wire(id, port, e.target, e.targetHandle, outputs.find((o) => o.id === port)!.type))
  }
  if (outputs.length === 0) {
    const last = nodes.filter((n) => defOf(n)?.outputs.length && !innerEdges.some((e) => e.source === n.id))
      .sort((a, b) => b.position.x - a.position.x)[0]
    if (last) addOutput(last, defOf(last)!.outputs[0].id)
  }

  const left = Math.min(...nodes.map((n) => n.position.x)), top = Math.min(...nodes.map((n) => n.position.y))
  const right = Math.max(...nodes.map((n) => n.position.x + widthOf(n))), bottom = Math.max(...nodes.map((n) => n.position.y + heightOf(n)))
  const end = (endId: string, type: string, x: number): GNode =>
    ({ id: endId, type: 'shaderNode', position: { x, y: top }, deletable: false, data: { type, params: {} } })
  const defId = freshId()
  const def: MadeDef = {
    id: defId,
    name: freeName('My node', Object.values(s.made).map((d) => d.name)),
    nodes: [
      end(inId, IN_TYPE, left - NODE_WIDTH - 90),
      ...nodes.map(({ selected: _s, dragging: _d, measured: _m, ...n }) => n),
      end(outId, OUT_TYPE, right + 90),
    ],
    edges: innerEdges.map(({ selected: _s, ...e }) => e),
    inputs, outputs,
  }
  const inst: GNode = {
    id, type: 'shaderNode', selected: true,
    position: { x: Math.round((left + right - NODE_WIDTH) / 2), y: Math.round((top + bottom) / 2 - heightOf(nodes[0]) / 2) },
    data: { type: madeType(defId), params: Object.fromEntries(inputs.filter((i) => i.param).map((i) => [i.id, i.param!.default])) },
  }
  let level: OpenLevel = {
    ...s,
    nodes: [...s.nodes.filter((n) => !inside.has(n.id)).map((n) => (n.selected ? { ...n, selected: false } : n)), inst],
    edges: kept, made: { ...s.made, [defId]: def },
  }
  // An outside menu of the open node that set a folded node's menu now goes through the new one.
  const open = openDefId(s)
  if (open !== null) {
    let fresh = def
    const through = s.made[open].inputs.map((i) => {
      if (!i.links?.some((l) => inside.has(l.node))) return i
      const links = i.links.map((l) => {
        if (!inside.has(l.node)) return l
        const input = inputFor(byId.get(l.node)!, l.param, fresh.inputs)
        if (!input) return l
        fresh = { ...fresh, inputs: [...fresh.inputs, { ...input, links: [l] }] }
        return { node: id, param: input.id }
      })
      return { ...i, links }
    })
    if (fresh !== def) level = updateDef(updateDef(level, defId, fresh), open, { inputs: through })
  }
  return { level, id }
}

/** What an outside setting of `inst` is set to. */
export const settingValue = (inst: GNode, i: MadeInput): unknown => inst.data.params?.[i.id] ?? i.param?.default

const CONSTANT: Record<string, { type: string; param: string; port: string }> = {
  float: { type: 'float_constant', param: 'value', port: 'value' },
  color: { type: 'color_constant', param: 'color', port: 'color' },
}

export function unpack(s: OpenLevel, instId: string): OpenLevel | null {
  const inst = s.nodes.find((n) => n.id === instId)
  const defId = inst && madeIdOf(inst.data.type)
  const def = defId ? s.made[defId] : undefined
  if (!inst || !def) return null
  const taken = new Set(s.nodes.map((n) => n.id))
  const inner = def.nodes.filter((n) => !isEndType(n.data.type))
  const ids = new Map(inner.map((n) => [n.id, taken.has(n.id) ? makeNodeId(n.data.type) : n.id]))
  const inId = def.nodes.find((n) => n.data.type === IN_TYPE)?.id
  const outId = def.nodes.find((n) => n.data.type === OUT_TYPE)?.id

  const added: GNode[] = []
  const edges = s.edges.filter((e) => e.source !== instId && e.target !== instId)
  const set = new Map<string, Record<string, unknown>>()
  const incoming = (input: string) => s.edges.find((e) => e.target === instId && e.targetHandle === input)
  const at = { x: inst.position.x, y: inst.position.y }
  const constants = new Map<string, GNode>()
  /** Wire `input`'s source, or its own value, to `handle` of a node that is now on this level. */
  const connect = (input: MadeInput | undefined, target: string, handle: string, param?: NodeParameter) => {
    if (!input) return
    const outer = incoming(input.id)
    if (outer) { edges.push(wire(outer.source, outer.sourceHandle!, target, handle, outer.data?.sourcePortType as PortType)); return }
    if (!input.param) return
    const value = settingValue(inst, input)
    if (param && param.type === input.param.type) { set.set(target, { ...set.get(target), [handle]: value }); return }
    const c = CONSTANT[input.param.type]
    if (!c) return
    let node = constants.get(input.id)
    if (!node) {
      node = { id: makeNodeId(c.type), type: 'shaderNode', position: { x: at.x - NODE_WIDTH - 90, y: at.y + constants.size * 120 }, selected: true, data: { type: c.type, params: { [c.param]: value } } }
      constants.set(input.id, node)
    }
    edges.push(wire(node.id, c.port, target, handle, input.type))
  }

  for (const e of def.edges) {
    if (e.target === outId || !e.targetHandle || !e.sourceHandle) continue
    const target = ids.get(e.target)
    if (!target) continue
    if (e.source === inId) {
      connect(def.inputs.find((i) => i.id === e.sourceHandle), target, e.targetHandle, settingOf(inner.find((n) => n.id === e.target)!, e.targetHandle))
    } else if (ids.has(e.source)) {
      edges.push(wire(ids.get(e.source)!, e.sourceHandle, target, e.targetHandle, e.data?.sourcePortType as PortType))
    }
  }
  for (const e of s.edges) {
    if (e.source !== instId || e.target === instId || !e.targetHandle) continue
    const from = def.edges.find((w) => w.target === outId && w.targetHandle === e.sourceHandle)
    if (!from?.sourceHandle) continue
    if (from.source === inId) {
      const target = s.nodes.find((n) => n.id === e.target)
      if (target) connect(def.inputs.find((i) => i.id === from.sourceHandle), e.target, e.targetHandle, settingOf(target, e.targetHandle))
    } else if (ids.has(from.source)) {
      edges.push(wire(ids.get(from.source)!, from.sourceHandle, e.target, e.targetHandle, from.data?.sourcePortType as PortType))
    }
  }

  // Outside menus set the value; if one of them was itself set from further out, that passes on.
  const open = openDefId(s)
  const moved = new Map<string, Array<{ node: string; param: string }>>()
  for (const input of def.inputs) {
    for (const l of input.links ?? []) {
      const node = ids.get(l.node)
      if (!node) continue
      set.set(node, { ...set.get(node), [l.param]: settingValue(inst, input) })
      moved.set(input.id, [...(moved.get(input.id) ?? []), { node, param: l.param }])
    }
  }

  const left = Math.min(...inner.map((n) => n.position.x)), top = Math.min(...inner.map((n) => n.position.y))
  const right = Math.max(...inner.map((n) => n.position.x + NODE_WIDTH))
  const shift = { x: at.x + (NODE_WIDTH - (right - left)) / 2 - left, y: at.y - top }
  for (const n of inner) {
    const id = ids.get(n.id)!
    let params = { ...structuredClone(n.data.params), ...set.get(id) }
    if (n.data.type === 'random' && id !== n.id) params = keepRandomValue(params, n.id, id)
    added.push({ ...n, id, selected: true, position: { x: Math.round(n.position.x + shift.x), y: Math.round(n.position.y + shift.y) }, data: { ...structuredClone(n.data), params } })
  }
  const nodes = [
    ...s.nodes.filter((n) => n.id !== instId).map((n) => {
      const own = set.get(n.id)
      return own || n.selected ? { ...n, selected: false, data: own ? { ...n.data, params: { ...n.data.params, ...own } } : n.data } : n
    }),
    ...constants.values(), ...added,
  ]
  let level: OpenLevel = { ...s, nodes, edges }
  if (open !== null) {
    level = updateDef(level, open, {
      inputs: s.made[open].inputs.map((i) => i.links?.some((l) => l.node === instId)
        ? { ...i, links: i.links.flatMap((l) => (l.node === instId ? moved.get(l.param) ?? [] : [l])) } : i),
    })
  }
  return reopen(documentOf(level), s.path)
}

// ── What shows outside ───────────────────────────────────────────────────────

/** How a setting inside the open node is driven from outside, if it is. */
export function outsideInput(s: { nodes: GNode[]; edges: Edge[] }, def: MadeDef | undefined, nodeId: string, param: string): MadeInput | undefined {
  if (!def) return undefined
  const linked = def.inputs.find((i) => i.links?.some((l) => l.node === nodeId && l.param === param))
  if (linked) return linked
  const e = s.edges.find((w) => w.target === nodeId && w.targetHandle === param)
  const from = e && s.nodes.find((n) => n.id === e.source)
  return from?.data.type === IN_TYPE ? def.inputs.find((i) => i.id === e!.sourceHandle) : undefined
}

/** The copy that is open, with the level it stands on. */
export function openInstance(s: OpenLevel): { node: GNode; parent: OpenLevel } | null {
  if (!s.path.length) return null
  const parent = openAt(documentOf(s), s.path.slice(0, -1))
  const node = parent.nodes.find((n) => n.id === s.path[s.path.length - 1])
  return node ? { node, parent } : null
}

/** What sets input `inputId` of the open copy: its own value, or something further out. */
export function outsideValue(s: OpenLevel, inputId: string): { value: unknown; set: boolean; by?: string } {
  const at = openInstance(s)
  const defId = at && madeIdOf(at.node.data.type)
  const input = defId ? s.made[defId]?.inputs.find((i) => i.id === inputId) : undefined
  if (!at || !input) return { value: null, set: false }
  const open = openDefId(at.parent)
  const further = outsideInput(at.parent, open ? at.parent.made[open] : undefined, at.node.id, inputId)
  if (further) return outsideValue(at.parent, further.id)
  const fed = at.parent.edges.find((e) => e.target === at.node.id && e.targetHandle === inputId)
  const source = fed && at.parent.nodes.find((n) => n.id === fed.source)
  return fed ? { value: null, set: false, by: source ? nodeName(source) : undefined } : { value: settingValue(at.node, input), set: true }
}

/** Set input `inputId` of the open copy, wherever its value is kept. */
export function setOutsideValue(s: OpenLevel, inputId: string, value: unknown): OpenLevel | null {
  const at = openInstance(s)
  if (!at) return null
  const { node, parent } = at
  const open = openDefId(parent)
  const further = outsideInput(parent, open ? parent.made[open] : undefined, node.id, inputId)
  if (!further && parent.edges.some((e) => e.target === node.id && e.targetHandle === inputId)) return null
  const next = further
    ? setOutsideValue(parent, further.id, value)
    : { ...parent, nodes: parent.nodes.map((n) => (n === node ? { ...n, data: { ...n.data, params: { ...n.data.params, [inputId]: value } } } : n)) }
  return next && openAt(documentOf(next), s.path)
}

/** Drop outside sliders nothing inside uses any more, and every wire to an input or output that is gone. */
export function tidyEnds(s: OpenLevel): OpenLevel {
  const open = openDefId(s)
  if (open === null) return s
  const def = s.made[open]
  const ids = new Set(s.nodes.map((n) => n.id))
  const inId = s.nodes.find((n) => n.data.type === IN_TYPE)?.id
  const inputs = def.inputs.flatMap((i) => {
    const links = i.links?.filter((l) => ids.has(l.node) && settingOf(s.nodes.find((n) => n.id === l.node)!, l.param))
    if (i.param && !links?.length && !s.edges.some((e) => e.source === inId && e.sourceHandle === i.id)) return []
    return [links && links.length !== i.links!.length ? { ...i, links } : i]
  })
  if (inputs.length === def.inputs.length && inputs.every((i, k) => i === def.inputs[k])) return s
  return withEnds(s, open, inputs, def.outputs)
}

/** Change what `defId` shows outside; copies lose the wires to ends that are gone. */
function withEnds(s: OpenLevel, defId: string, inputs: MadeInput[], outputs: MadeOutput[]): OpenLevel {
  const doc = documentOf(updateDef(s, defId, { inputs, outputs }))
  const type = madeType(defId)
  const ins = new Set(inputs.map((i) => i.id)), outs = new Set(outputs.map((o) => o.id))
  const next = mapLevels(doc, (l, d) => {
    const copies = new Set(l.nodes.filter((n) => n.data.type === type).map((n) => n.id))
    const ends = d?.id === defId ? new Map(l.nodes.filter((n) => isEndType(n.data.type)).map((n) => [n.id, n.data.type])) : null
    const edges = l.edges.filter((e) =>
      !(copies.has(e.target) && !ins.has(e.targetHandle ?? '')) &&
      !(copies.has(e.source) && !outs.has(e.sourceHandle ?? '')) &&
      !(ends?.get(e.source) === IN_TYPE && !ins.has(e.sourceHandle ?? '')) &&
      !(ends?.get(e.target) === OUT_TYPE && !outs.has(e.targetHandle ?? '')))
    return edges.length === l.edges.length ? l : { nodes: l.nodes, edges }
  })
  return openAt(next, s.path)
}

/** Show an inner slider, menu or input on the outside. */
export function expose(s: OpenLevel, nodeId: string, handle: string): OpenLevel | null {
  const open = openDefId(s)
  const node = s.nodes.find((n) => n.id === nodeId)
  const inId = s.nodes.find((n) => n.data.type === IN_TYPE)?.id
  if (open === null || !node || !inId || !canFold(node)) return null
  const def = s.made[open]
  const input = inputFor(node, handle, def.inputs)
  if (!input) return null
  const byWire = !input.param || input.param.connectable
  const next = updateDef(s, open, { inputs: [...def.inputs, byWire ? input : { ...input, links: [{ node: nodeId, param: handle }] }] })
  if (!byWire) return next
  // Replacing a wire may leave an older outside slider with nothing to do.
  return tidyEnds({ ...next, edges: [...s.edges.filter((e) => !(e.target === nodeId && e.targetHandle === handle)), wire(inId, input.id, nodeId, handle, input.type)] })
}

/** Show a setting outside, or take it back in. Taking it in keeps the value it has now. */
export function togglePin(s: OpenLevel, nodeId: string, param: string): OpenLevel | null {
  const open = openDefId(s)
  if (open === null) return null
  const input = outsideInput(s, s.made[open], nodeId, param)
  if (!input) return expose(s, nodeId, param)
  const { value, set } = outsideValue(s, input.id)
  const next: OpenLevel = {
    ...updateDef(s, open, {
      inputs: s.made[open].inputs.map((i) => (i === input && i.links ? { ...i, links: i.links.filter((l) => !(l.node === nodeId && l.param === param)) } : i)),
    }),
    nodes: set ? s.nodes.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, params: { ...n.data.params, [param]: value } } } : n)) : s.nodes,
    edges: s.edges.filter((e) => !(e.target === nodeId && e.targetHandle === param)),
  }
  return tidyEnds(next)
}

/** Take an input or output off the node. Settings it drove keep the value they have now. */
export function removeEnd(s: OpenLevel, id: string): OpenLevel | null {
  const open = openDefId(s)
  if (open === null) return null
  const def = s.made[open]
  if (def.outputs.some((o) => o.id === id)) {
    return def.outputs.length > 1 ? withEnds(s, open, def.inputs, def.outputs.filter((o) => o.id !== id)) : null
  }
  const input = def.inputs.find((i) => i.id === id)
  if (!input) return null
  const { value, set } = outsideValue(s, id)
  const inId = s.nodes.find((n) => n.data.type === IN_TYPE)?.id
  const driven = [...(input.links ?? []), ...s.edges.filter((e) => e.source === inId && e.sourceHandle === id).map((e) => ({ node: e.target, param: e.targetHandle! }))]
  const nodes = input.param && set
    ? s.nodes.map((n) => {
      const own = driven.filter((d) => d.node === n.id && settingOf(n, d.param)?.type === input.param!.type)
      return own.length ? { ...n, data: { ...n.data, params: { ...n.data.params, ...Object.fromEntries(own.map((d) => [d.param, value])) } } } : n
    })
    : s.nodes
  return withEnds({ ...s, nodes }, open, def.inputs.filter((i) => i.id !== id), def.outputs)
}

export function renameEnd(s: OpenLevel, id: string, label: string): OpenLevel | null {
  const open = openDefId(s)
  const name = normalizeNodeLabel(label)
  if (open === null || name === undefined) return null
  const def = s.made[open]
  const at = <T extends { id: string; label: string }>(list: T[]) => list.map((x) => (x.id === id ? { ...x, label: name } : x))
  return [...def.inputs, ...def.outputs].some((x) => x.id === id && x.label !== name)
    ? updateDef(s, open, { inputs: at(def.inputs), outputs: at(def.outputs) }) : null
}

export function moveEndUp(s: OpenLevel, id: string): OpenLevel | null {
  const open = openDefId(s)
  if (open === null) return null
  const up = <T extends { id: string }>(list: T[]): T[] | null => {
    const i = list.findIndex((x) => x.id === id)
    if (i < 1) return null
    const out = [...list]
    ;[out[i - 1], out[i]] = [out[i], out[i - 1]]
    return out
  }
  const def = s.made[open]
  const inputs = up(def.inputs), outputs = up(def.outputs)
  return inputs || outputs ? updateDef(s, open, { inputs: inputs ?? def.inputs, outputs: outputs ?? def.outputs }) : null
}

/** Is this wire one from, or to, the circle that adds an input or output? */
export const addsEnd = (c: ConnectionCandidate) => c.sourceHandle === NEW_HANDLE || c.targetHandle === NEW_HANDLE

/** A wire dropped on (or pulled from) that circle. */
export function connectNewEnd(s: OpenLevel, c: ConnectionCandidate): OpenLevel | null {
  if (!c.source || !c.target || !c.sourceHandle || !c.targetHandle || !canAddEnd(s, c)) return null
  if (c.sourceHandle === NEW_HANDLE) return expose(s, c.target, c.targetHandle)
  const open = openDefId(s)
  const node = s.nodes.find((n) => n.id === c.source)
  if (open === null || !node) return null
  const def = s.made[open]
  const port = defOf(node)?.outputs.find((p) => p.id === c.sourceHandle)
  if (!port) return null
  const out: MadeOutput = { id: freshId(), label: freeName(port.label, def.outputs.map((o) => o.label)), type: port.type }
  return {
    ...updateDef(s, open, { outputs: [...def.outputs, out] }),
    edges: [...s.edges, wire(c.source, c.sourceHandle, c.target, out.id, port.type)],
  }
}

export function canAddEnd(s: OpenLevel, c: ConnectionCandidate): boolean {
  const from = s.nodes.find((n) => n.id === c.source), to = s.nodes.find((n) => n.id === c.target)
  if (!from || !to) return false
  if (c.sourceHandle === NEW_HANDLE) return from.data.type === IN_TYPE && !!c.targetHandle && canFold(to) && inputFor(to, c.targetHandle, []) !== null
  // Inputs straight to Output goes through an existing input; both ends new would mean nothing.
  return c.targetHandle === NEW_HANDLE && to.data.type === OUT_TYPE &&
    !!defOf(from)?.outputs.some((p) => p.id === c.sourceHandle && p.id !== NEW_HANDLE)
}

// ── Copies and whole made nodes ──────────────────────────────────────────────

export function renameMade(s: OpenLevel, defId: string, label: string | undefined): OpenLevel | null {
  const name = normalizeNodeLabel(label)
  if (!s.made[defId] || name === undefined || name === s.made[defId].name) return null
  return updateDef(s, defId, { name })
}

/** Give one copy its own insides. */
export function makeSeparate(s: OpenLevel, instId: string): OpenLevel | null {
  const defId = madeIdOf(s.nodes.find((n) => n.id === instId)?.data.type ?? '')
  const def = defId ? s.made[defId] : undefined
  if (!def) return null
  const { rev: _rev, ...own } = def
  const id = freshId()
  const copy: MadeDef = { ...structuredClone(own), id, name: freeName(def.name, Object.values(s.made).map((d) => d.name)) }
  return {
    ...s, made: { ...s.made, [id]: copy },
    nodes: s.nodes.map((n) => (n.id === instId ? { ...n, data: { ...n.data, type: madeType(id) } } : n)),
  }
}

/** Would putting a node of `type` on the open level put a made node inside itself? */
export function holdsOpen(s: OpenLevel, type: string, made: MadeDefs = s.made): boolean {
  const id = madeIdOf(type), open = openDefId(s)
  return id !== null && open !== null && holds(made, id, open)
}

// ── My nodes ─────────────────────────────────────────────────────────────────

/** A made node on its own, with the made nodes it uses. */
export interface MadeBundle { top: string; made: MadeDefs }

/** What counts as the same made node: everything but positions, which version it is, and view state. */
export function sameMade(a: MadeBundle, b: MadeBundle): boolean {
  const plain = (d: MadeDef | undefined) => d && JSON.stringify({
    name: d.name, inputs: d.inputs, outputs: d.outputs,
    nodes: d.nodes.map((n) => [n.id, n.data.type, n.data.label, n.data.params, n.data.knobs]).sort(byFirst),
    edges: d.edges.map((e) => [e.source, e.sourceHandle, e.target, e.targetHandle]).map(String).sort(),
  })
  const keys = new Set([...Object.keys(a.made), ...Object.keys(b.made)])
  return a.top === b.top && [...keys].every((k) => plain(a.made[k]) === plain(b.made[k]))
}
const byFirst = (a: unknown[], b: unknown[]) => (String(a[0]) < String(b[0]) ? -1 : 1)

export function bundleOf(made: MadeDefs, id: string): MadeBundle {
  const out: MadeDefs = {}
  const visit = (k: string) => {
    if (out[k] || !made[k]) return
    out[k] = made[k]
    for (const n of made[k].nodes) { const inner = madeIdOf(n.data.type); if (inner !== null) visit(inner) }
  }
  visit(id)
  return { top: id, made: out }
}

/** `bundle`'s made nodes added to `made`. Ones of the same id that differ come in under a new id. */
export function mergeMade(made: MadeDefs, bundle: MadeBundle, replaceTop = false): { made: MadeDefs; top: string } {
  const ids = new Map<string, string>()
  for (const k of Object.keys(bundle.made)) {
    const clash = made[k] && !(k === bundle.top) && !sameMade(bundleOf(made, k), bundleOf(bundle.made, k))
    ids.set(k, clash ? freshId() : k)
  }
  const out = { ...made }
  for (const [k, d] of Object.entries(bundle.made)) {
    const id = ids.get(k)!
    if (out[id] && !(replaceTop && k === bundle.top)) continue
    out[id] = {
      ...structuredClone(d), id,
      nodes: structuredClone(d.nodes).map((n) => {
        const inner = madeIdOf(n.data.type)
        return inner !== null && ids.has(inner) ? { ...n, data: { ...n.data, type: madeType(ids.get(inner)!) } } : n
      }),
    }
  }
  return { made: out, top: bundle.top }
}

/** A new copy of `defId`, showing the values it was saved with. */
export function newCopy(def: MadeDef, position: { x: number; y: number }): GNode {
  return {
    id: makeNodeId('made'), type: 'shaderNode', position,
    data: { type: madeType(def.id), params: structuredClone(Object.fromEntries(def.inputs.filter((i) => i.param).map((i) => [i.id, i.param!.default]))) },
  }
}

/** Copies follow the starting value of a slider nobody moved: write it down before the starting values change. */
export function keepValues(doc: GraphDoc, ids: readonly string[]): GraphDoc {
  const start = new Map(ids.filter((id) => doc.made[id]).map((id) => [
    madeType(id), Object.fromEntries(doc.made[id].inputs.filter((i) => i.param).map((i) => [i.id, i.param!.default])),
  ]))
  return mapLevels(doc, (l) => {
    let same = true
    const nodes = l.nodes.map((n) => {
      const values = start.get(n.data.type)
      if (!values || Object.keys(values).every((k) => n.data.params[k] !== undefined)) return n
      same = false
      return { ...n, data: { ...n.data, params: { ...values, ...n.data.params } } }
    })
    return same ? l : { ...l, nodes }
  })
}

/** Swap a made node for its saved version, in every copy. Copies keep their own slider values. */
export function updateMade(s: OpenLevel, bundle: MadeBundle): OpenLevel | null {
  if (!s.made[bundle.top]) return null
  const open = openDefId(s)
  if (open !== null && holds(bundle.made, bundle.top, open)) return null
  const doc = keepValues(documentOf(s), Object.keys(bundle.made))
  const level = { ...openAt(doc, s.path), made: mergeMade(doc.made, bundle, true).made }
  const def = level.made[bundle.top]
  const next = withEnds(level, bundle.top, def.inputs, def.outputs)
  return reopen(documentOf(next), s.path)
}

/** Is a wire allowed, counting the circles that add an input or output? */
export function wireAllowed(s: OpenLevel, c: ConnectionCandidate): boolean {
  return addsEnd(c) ? canAddEnd(s, c) : isConnectionValid(c, s.nodes, s.edges, (t) => nodeRegistry.get(t))
}

