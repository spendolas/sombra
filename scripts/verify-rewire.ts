/**
 * Deleting a node joins the wires that ran through it (src/utils/rewire.ts +
 * the store's removeElements): which input stands in for which output, chains,
 * what must NOT be joined, and one undo step for the lot.
 *
 * The mouse and keyboard half is verify:canvas-editing-ui.
 * Run: npm run verify:rewire
 */
// First: the store must see a working localStorage when it is created.
import './lib/memory-local-storage'
import type { Node, Edge } from '@xyflow/react'
import { useGraphStore } from '../src/stores/graphStore'
import { initializeNodeLibrary } from '../src/nodes'
import { nodeRegistry } from '../src/nodes/registry'
import { resolveParams } from '../src/nodes/resolve-dynamic'
import { defaultParams } from '../src/nodes/default-params'
import type { NodeData, EdgeData } from '../src/nodes/types'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

initializeNodeLibrary()
const S = () => useGraphStore.getState()

/** `'a.out>b.in'` wires; node ids map to types. Rejects a port that does not exist. */
function graph(types: Record<string, string>, wires: string[]) {
  const nodes = Object.entries(types).map(([id, type]): Node<NodeData> => ({
    id, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type, params: defaultParams(nodeRegistry.get(type)) },
  }))
  const edges = wires.map((w): Edge<EdgeData> => {
    const [source, sourceHandle, target, targetHandle] = w.split(/[.>]/)
    const out = nodeRegistry.get(types[source])!.outputs.some((p) => p.id === sourceHandle)
    const def = nodeRegistry.get(types[target])!
    const into = [...(def.dynamicInputs?.(nodes.find((n) => n.id === target)!.data.params) ?? def.inputs), ...resolveParams(def, nodes.find((n) => n.id === target)!.data.params)]
      .some((p) => p.id === targetHandle)
    if (!out || !into) throw new Error(`fixture: no such ports in ${w}`)
    return { id: w, type: 'typed', source, sourceHandle, target, targetHandle }
  })
  useGraphStore.setState({ nodes, edges, _past: [], _future: [], _lastActionKey: null, canUndo: false, canRedo: false })
}
const wires = () => S().edges.map((e) => `${e.source}.${e.sourceHandle}>${e.target}.${e.targetHandle}`).sort()
const expect = (want: string[]) =>
  assert(wires().join() === [...want].sort().join(), `wires are [${wires().join(', ')}], expected [${want.join(', ')}]`)

test('a node in a chain: its source feeds everything it fed, and one undo restores it', () => {
  graph({ g: 'gradient', inv: 'invert', out: 'fragment_output', p: 'posterize' },
    ['g.color>inv.color', 'inv.result>out.color', 'inv.result>p.color'])
  const before = wires()
  S().removeElements(['inv'], ['g.color>inv.color', 'inv.result>out.color', 'inv.result>p.color'])
  expect(['g.color>out.color', 'g.color>p.color'])
  assert(S().edges.every((e) => e.type === 'typed' && e.data?.sourcePortType === 'color'), 'the new wire lacks its colour')
  assert(S()._past.length === 1, `${S()._past.length} undo steps`)
  S().undo()
  assert(wires().join() === before.join() && S().nodes.length === 4, 'undo did not restore the graph')
})

test('several nodes in a row are bridged in one go', () => {
  graph({ g: 'gradient', a: 'invert', b: 'blur', c: 'posterize', out: 'fragment_output' },
    ['g.color>a.color', 'a.result>b.source', 'b.color>c.color', 'c.result>out.color'])
  S().removeElements(['a', 'b', 'c'], [])
  expect(['g.color>out.color'])
})

test('the only input passes through a type change', () => {
  graph({ n: 'noise', r: 'color_ramp', out: 'fragment_output' }, ['n.value>r.t', 'r.color>out.color'])
  S().removeElements(['r'], [])
  expect(['n.value>out.color'])
})

test('two inputs: the first wired one wins, also when its own source is deleted', () => {
  const types = { a: 'gradient', b: 'stripes', m: 'mix', out: 'fragment_output' }
  const w = ['a.color>m.a', 'b.color>m.b', 'm.result>out.color']
  graph(types, w); S().removeElements(['m'], [])
  expect(['a.color>out.color'])
  graph(types, w); S().removeElements(['m', 'a'], [])
  expect(['b.color>out.color'])
})

test('Math: its values are its inputs, so the first wired one passes', () => {
  graph({ a: 'noise', b: 'fbm', m: 'arithmetic', r: 'color_ramp' }, ['a.value>m.in_0', 'b.value>m.in_1', 'm.result>r.t'])
  S().removeElements(['m'], [])
  expect(['a.value>r.t'])
})

test('Warp: each output follows its own input', () => {
  graph({ g: 'gradient', uv: 'uv_transform', w: 'warp', s: 'stripes', out: 'fragment_output' },
    ['g.color>w.source', 'uv.uv>w.coords', 'w.color>out.color', 'w.warped>s.coords'])
  S().removeElements(['w'], [])
  expect(['g.color>out.color', 'uv.uv>s.coords'])
})

test('a Field is never what passes through', () => {
  graph({ g: 'gradient', f: 'field', w: 'warp', m: 'arithmetic', out: 'fragment_output' },
    ['g.color>w.source', 'f.field>w.field', 'w.color>out.color', 'w.warpedPhase>m.in_0'])
  S().removeElements(['w'], [])
  expect(['g.color>out.color'])
})

test('nothing is joined through a generator, a parameter, or an unrelated output', () => {
  graph({ t: 'time', uv: 'uv_transform', n: 'noise', r: 'color_ramp' }, ['t.time>n.phase', 'uv.uv>n.coords', 'n.value>r.t'])
  S().removeElements(['n'], [])
  expect([])
  graph({ t: 'time', b: 'blur', out: 'fragment_output' }, ['t.time>b.radius', 'b.color>out.color'])
  S().removeElements(['b'], [])
  expect([])
  graph({ g: 'gradient', p: 'pixelate', s: 'stripes' }, ['g.color>p.source', 'p.uv>s.coords'])
  S().removeElements(['p'], [])
  expect([])
})

test('deleting only a wire leaves it deleted', () => {
  graph({ g: 'gradient', inv: 'invert', out: 'fragment_output' }, ['g.color>inv.color', 'inv.result>out.color'])
  S().removeElements([], ['g.color>inv.color'])
  expect(['inv.result>out.color'])
})

await run('verify-rewire')
