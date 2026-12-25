/**
 * Duplicating and pasting nodes (src/utils/graph-clipboard.ts + the store's
 * insertPart): fresh ids, every wire into the copied nodes and none out of them,
 * nothing shared with the original, one undo step, and clipboard text treated as untrusted.
 *
 * The keyboard half is verify:edit-shortcuts-ui.
 * Run: npm run verify:graph-clipboard
 */
// First: the store must see a working localStorage when it is created.
import './lib/memory-local-storage'
import type { Node, Edge } from '@xyflow/react'
import { useGraphStore } from '../src/stores/graphStore'
import { initializeNodeLibrary } from '../src/nodes'
import { nodeRegistry } from '../src/nodes/registry'
import { defaultParams } from '../src/nodes/default-params'
import type { NodeData, EdgeData } from '../src/nodes/types'
import { clonePart, parsePart, selectedPart, serializePart } from '../src/utils/graph-clipboard'
import { arrowSteps } from '../src/utils/arrow-step'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

initializeNodeLibrary()

const mk = (id: string, type: string, x: number, y: number, selected = false, label?: string): Node<NodeData> => ({
  id, type: 'shaderNode', position: { x, y }, selected,
  data: { type, params: defaultParams(nodeRegistry.get(type)), ...(label ? { label } : {}) },
})
const wire = (source: string, sourceHandle: string, target: string, targetHandle: string): Edge<EdgeData> =>
  ({ id: `${source}-${target}-${targetHandle}`, type: 'typed', source, sourceHandle, target, targetHandle })

/** time → noise.phase → ramp → out, with noise + ramp selected. */
function fixture() {
  const nodes = [
    mk('t', 'time', 0, 0),
    mk('nz', 'noise', 300, 40, true, 'site.glow'),
    mk('rp', 'color_ramp', 600, 10, true),
    mk('out', 'fragment_output', 900, 0),
  ]
  const edges = [wire('t', 'time', 'nz', 'phase'), wire('nz', 'value', 'rp', 't'), wire('rp', 'color', 'out', 'color')]
  nodes[2].data.params!.stops = [{ position: 0, color: [1, 0, 0, 1] }, { position: 1, color: [0, 0, 1, 1] }]
  useGraphStore.setState({ nodes, edges, _past: [], _future: [], _lastActionKey: null, canUndo: false, canRedo: false })
}
const S = () => useGraphStore.getState()
const part = () => selectedPart(S().nodes, S().edges)
const throws = (f: () => unknown) => { try { f(); return false } catch { return true } }

test('a copy has fresh ids, its inner wire and its incoming wire, and no outgoing one', () => {
  fixture()
  const c = clonePart(part(), S().nodes, { x: 332, y: 42 })
  assert(c.nodes.length === 2, `${c.nodes.length} nodes`)
  assert(c.nodes.every((n) => !S().nodes.some((o) => o.id === n.id)), 'an id was reused')
  assert(c.edges.length === 2, `${c.edges.length} wires, expected time → noise → ramp`)
  const [into, e] = c.edges
  assert(into.source === 't' && into.target === c.nodes[0].id && into.targetHandle === 'phase', 'the copy is not fed by the original source')
  assert(e.source === c.nodes[0].id && e.target === c.nodes[1].id, 'the wire does not join the copies')
  assert(e.sourceHandle === 'value' && e.targetHandle === 't', 'the wire moved to another port')
  assert(c.nodes[0].position.x === 332 && c.nodes[0].position.y === 72, 'layout or origin is wrong')
})

test('params are deep copies', () => {
  fixture()
  const c = clonePart(part(), S().nodes, { x: 0, y: 500 })
  const a = S().nodes[2].data.params!, b = c.nodes[1].data.params!
  const nested = Object.keys(a).filter((k) => a[k] !== null && typeof a[k] === 'object')
  assert(nested.length > 0, 'fixture has no nested param — this test proves nothing')
  assert(JSON.stringify(a) === JSON.stringify(b), 'values differ')
  assert(nested.every((k) => a[k] !== b[k]), 'a nested param is shared with the original')
})

test('custom names are numbered so copies never clash', () => {
  fixture()
  const labels = [0, 1].map(() => {
    S().insertPart(clonePart({ nodes: [S().nodes[1]], edges: [] }, S().nodes, { x: 0, y: 0 }))
    return S().nodes.at(-1)!.data.label
  })
  assert(labels.join() === 'site.glow 2,site.glow 3', labels.join())
})

test('a second Fragment Output is dropped; the first one in an empty graph is kept', () => {
  fixture()
  const all = { nodes: S().nodes, edges: S().edges }
  const into = clonePart(all, S().nodes, { x: 0, y: 500 })
  assert(into.nodes.length === 3 && into.edges.length === 2, `${into.nodes.length} nodes / ${into.edges.length} wires`)
  const fresh = clonePart(all, [], { x: 0, y: 0 })
  assert(fresh.nodes.length === 4 && fresh.edges.length === 3, 'the whole graph did not survive a paste into an empty one')
})

test('pasting twice at one point does not stack copies exactly', () => {
  fixture()
  for (let i = 0; i < 3; i++) S().insertPart(clonePart(part(), S().nodes, { x: 0, y: 700 }))
  const at = S().nodes.map((n) => `${n.position.x},${n.position.y}`)
  assert(new Set(at).size === at.length, 'two nodes share a position')
})

test('insertPart: one undo step, and the copies become the selection', () => {
  fixture()
  const before = S().nodes.length
  S().insertPart(clonePart(part(), S().nodes, { x: 0, y: 500 }))
  assert(S().nodes.length === before + 2 && S().edges.length === 5, 'not inserted')
  assert(S().nodes.filter((n) => n.selected).every((n) => S().nodes.indexOf(n) >= before), 'originals still selected')
  assert(S()._past.length === 1, `${S()._past.length} history entries`)
  S().undo()
  assert(S().nodes.length === before && S().edges.length === 3, 'one undo did not remove copies and wires together')
  S().insertPart({ nodes: [], edges: [] })
  assert(S()._past.length === 0, 'an empty insert added history')
})

test('clipboard text round-trips; other text is ignored; bad node data is rejected', () => {
  fixture()
  const back = parsePart(serializePart(part()), S().nodes)
  assert(back?.nodes.length === 2 && back.edges.length === 2, 'round trip lost something')
  assert(JSON.stringify(back!.nodes[0].data) === JSON.stringify(S().nodes[1].data), 'node data changed')
  for (const t of ['', 'hello', '{', '{"a":1}', '[1]', 'null']) assert(parsePart(t, []) === null, `accepted ${t}`)
  const evil = (f: (n: Record<string, unknown>) => void) => {
    const j = JSON.parse(serializePart(part())); f(j.nodes[0]); return JSON.stringify(j)
  }
  assert(throws(() => parsePart(evil((n) => { n.id = 'a;}//' }), [])), 'unsafe id accepted')
  assert(throws(() => parsePart(evil((n) => { n.position = { x: 'a', y: 0 } }), [])), 'non-numeric position accepted')
  assert(throws(() => parsePart(evil((n) => { n.data = { type: 'nope' } }), [])), 'unknown node type accepted')
})

test('pasting where the outside source is missing drops only that wire', () => {
  fixture()
  const text = serializePart(part())
  const c = clonePart(parsePart(text, [])!, [], { x: 0, y: 0 })
  assert(c.nodes.length === 2 && c.edges.length === 1 && c.edges[0].source === c.nodes[0].id, `${c.edges.length} wires`)
  // The source was deleted between the copy and the paste.
  S().removeNode('t')
  const d = clonePart(parsePart(text, S().nodes)!, S().nodes, { x: 0, y: 0 })
  assert(d.edges.length === 1, 'a wire to a deleted node was pasted')
  // A wire from a port the live source does not have.
  fixture()
  const j = JSON.parse(text); j.edges[0].sourceHandle = 'nope'
  assert(parsePart(JSON.stringify(j), S().nodes)!.edges.length === 1, 'a wire from a missing port was accepted')
})

test('arrowSteps: one step, ten with Shift, nothing with other modifiers or keys', () => {
  const k = (key: string, m = {}) => arrowSteps({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...m })
  assert(k('ArrowUp') === 1 && k('ArrowDown') === -1, 'plain')
  assert(k('ArrowUp', { shiftKey: true }) === 10 && k('ArrowDown', { shiftKey: true }) === -10, 'shift')
  assert(k('ArrowUp', { metaKey: true }) === 0 && k('ArrowLeft') === 0 && k('Enter') === 0, 'others')
})

run('verify-graph-clipboard')
