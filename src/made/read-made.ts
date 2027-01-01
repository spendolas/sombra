/**
 * Made nodes out of a file, link or the clipboard: untrusted input. Everything
 * is rebuilt field by field, so nothing unknown gets in; the nodes and wires of
 * each level go through the same checks as the main canvas (`readLevel`).
 */
import type { NodeParameter, PortType } from '../nodes/types'
import { nodeRegistry } from '../nodes/registry'
import { normalizeNodeLabel } from '../nodes/node-label'
import { isSafeId } from '../utils/node-id'
import { MAX_GRAPH_NODES } from '../utils/sanitize-graph'
import { docDefinitions, endDefinitions } from './definitions'
import { flatCount } from './flatten'
import { offScreen } from './level'
import {
  IN_TYPE, OUT_TYPE, usedDefs,
  type GraphDoc, type Level, type MadeDef, type MadeDefs, type MadeInput, type MadeOutput, type PinnedParam,
} from './types'

const MAX_DEFS = 200
const MAX_ENDS = 200
const MAX_OPTIONS = 100
const PORT_TYPES: readonly PortType[] = ['float', 'vec2', 'vec3', 'vec4', 'color', 'curve']

type Raw = Record<string, unknown>
const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, MAX_ENDS) : [])
const bad = (what: string): never => { throw new Error(`Invalid file: ${what}`) }

function readParam(raw: unknown): PinnedParam | undefined {
  if (!isRaw(raw)) return undefined
  const { type } = raw
  const d = raw.default
  const fits = type === 'float' ? num(d) !== undefined
    : type === 'bool' ? typeof d === 'boolean'
    : type === 'enum' ? typeof d === 'string' && d.length <= 200
    : type === 'color' ? Array.isArray(d) && d.length >= 3 && d.length <= 4 && d.every((x) => num(x) !== undefined)
    : false
  if (!fits) return bad('a slider of one of your nodes cannot be read')
  const options = type === 'enum' && Array.isArray(raw.options)
    ? raw.options.slice(0, MAX_OPTIONS).filter(isRaw).map((o) => ({ value: String(o.value).slice(0, 200), label: String(o.label).slice(0, 200) }))
    : undefined
  if (type === 'enum' && !options?.length) return bad('a menu of one of your nodes has no choices')
  const min = num(raw.min), max = num(raw.max), step = num(raw.step), warnAbove = num(raw.warnAbove)
  return {
    type: type as NodeParameter['type'],
    default: d as PinnedParam['default'],
    updateMode: raw.updateMode === 'recompile' ? 'recompile' : 'uniform',
    ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), ...(step !== undefined ? { step } : {}),
    ...(raw.display === 'percent' ? { display: 'percent' as const } : {}),
    ...(options ? { options } : {}),
    ...(raw.control === 'segmented' || (raw.control === 'anchor-grid' && options?.length === 9) ? { control: raw.control as 'segmented' | 'anchor-grid' } : {}),
    ...(raw.connectable === true ? { connectable: true } : {}),
    ...(warnAbove !== undefined ? { warnAbove } : {}),
    ...(typeof raw.warnHint === 'string' ? { warnHint: raw.warnHint.slice(0, 300) } : {}),
  }
}

function readEnd(raw: unknown, seen: Set<string>): { raw: Raw; id: string; label: string; type: PortType } {
  if (!isRaw(raw) || !isSafeId(raw.id) || seen.has(raw.id) || !PORT_TYPES.includes(raw.type as PortType)) return bad('one of your nodes has an input or output that cannot be read')
  seen.add(raw.id)
  return { raw, id: raw.id, label: normalizeNodeLabel(raw.label) ?? 'Input', type: raw.type as PortType }
}

function readDef(raw: unknown): { def: MadeDef; level: Raw } {
  if (!isRaw(raw) || !isSafeId(raw.id)) return bad('one of your nodes cannot be read')
  const seen = new Set<string>()
  const inputs = list(raw.inputs).map((i): MadeInput => {
    const { raw: r, ...end } = readEnd(i, seen)
    const param = readParam(r.param)
    const links = list(r.links).filter((l): l is { node: string; param: string } => isRaw(l) && isSafeId(l.node) && isSafeId(l.param))
      .map(({ node, param: p }) => ({ node, param: p }))
    return {
      ...end, ...(param ? { param } : {}), ...(links.length ? { links } : {}),
      ...(r.coords === true ? { coords: true } : {}), ...(r.isField === true ? { isField: true } : {}),
    }
  })
  const outputs = list(raw.outputs).map((o): MadeOutput => { const { raw: _r, ...end } = readEnd(o, seen); return end })
  const rev = num(raw.rev)
  return {
    def: { id: raw.id, name: normalizeNodeLabel(raw.name) ?? 'My node', nodes: [], edges: [], inputs, outputs, ...(rev !== undefined ? { rev } : {}) },
    level: raw,
  }
}

/** Read a document: `readLevel` validates one level, with its made nodes known to the registry. */
export function readDocument(rawTop: Raw, rawMade: unknown, readLevel: (raw: Raw) => Level): GraphDoc {
  const before = nodeRegistry.getMade()
  try {
    const read = rawMade === undefined ? [] : Array.isArray(rawMade) && rawMade.length <= MAX_DEFS ? rawMade.map(readDef) : bad('its own nodes cannot be read')
    const made: MadeDefs = Object.create(null)
    for (const { def } of read) {
      if (made[def.id]) bad('two of your nodes have the same id')
      made[def.id] = def
    }
    const shells = docDefinitions(made)
    nodeRegistry.setMade(shells)
    const top = readLevel(rawTop)
    for (const { def, level } of read) {
      nodeRegistry.setMade([...shells, ...endDefinitions(def, false)])
      Object.assign(def, readLevel(level))
      const has = (type: string) => def.nodes.filter((n) => n.data.type === type).length
      if (has(IN_TYPE) !== 1 || has(OUT_TYPE) !== 1 || has('fragment_output') > 0) bad('the inside of one of your nodes cannot be read')
      // React Flow reads this; nothing in the file decides it.
      def.nodes = def.nodes.map((n) => (n.data.type === IN_TYPE || n.data.type === OUT_TYPE ? { ...n, deletable: false } : n))
      // A name two nodes inside share would be one node to the compiler.
      if (new Set(def.nodes.map((n) => n.id)).size !== def.nodes.length) bad('the inside of one of your nodes cannot be read')
    }
    const doc: GraphDoc = { nodes: top.nodes, edges: top.edges, made: { ...usedDefs(top.nodes, made) } }
    const size = flatCount(doc)
    if (size === Infinity) bad('a node contains itself')
    if (size > MAX_GRAPH_NODES) bad(`too many nodes (${size} > ${MAX_GRAPH_NODES})`)
    return doc
  } finally {
    nodeRegistry.setMade(before)
  }
}

/** Made nodes as a file holds them: only what they are, in a list. */
export function writeMade(made: MadeDefs): unknown[] {
  return Object.values(made).map(({ id, name, rev, inputs, outputs, nodes, edges }) => ({
    id, name, ...(rev !== undefined ? { rev } : {}), inputs, outputs,
    nodes: nodes.map(offScreen), edges,
  }))
}
