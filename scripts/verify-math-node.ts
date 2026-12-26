/**
 * The Math node (type id `arithmetic`): A, B, … are sliders that can be wired,
 * and graphs saved when they were plain input ports still load and render the same.
 *
 * Run: npx tsx scripts/verify-math-node.ts
 */
import type { Node, Edge } from '@xyflow/react'
import { initializeNodeLibrary } from '../src/nodes'
import { nodeRegistry } from '../src/nodes/registry'
import { defaultParams } from '../src/nodes/default-params'
import { resolveParams } from '../src/nodes/resolve-dynamic'
import { isConnectionValid } from '../src/nodes/connection-validity'
import { compileGraph } from '../src/compiler/glsl-generator'
import { compileGraphIR } from '../src/compiler/ir-compiler'
import { buildSemanticKey, buildUniformKey } from '../src/compiler/param-keys'
import { importFromFile, exportToFile, encodeCompactHash, decodeCompactHash } from '../src/utils/sombra-file'
import { test, run, assert } from './blur-bakeoff/lib/test-util'
import type { NodeData, EdgeData } from '../src/nodes/types'

initializeNodeLibrary()
type N = Node<NodeData>; type E = Edge<EdgeData>
const def = nodeRegistry.get('arithmetic')!
const n = (id: string, type: string, params: Record<string, unknown> = {}) =>
  ({ id, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type, params } }) as N
const e = (s: string, sh: string, t: string, th: string) =>
  ({ id: `${s}-${th}`, source: s, sourceHandle: sh, target: t, targetHandle: th, type: 'typed', data: { sourcePort: sh, targetPort: th } }) as E

/** Number → A of a Math node with everything else open, as files saved before the sliders hold it. */
const oldGraph = (operation: string, inputCount = 2) => ({
  nodes: [n('num', 'float_constant', { value: 0.5 }), n('m', 'arithmetic', { operation, inputCount }), n('out', 'fragment_output')],
  edges: [e('num', 'value', 'm', 'in_0'), e('m', 'result', 'out', 'color')],
})
/** The Math node's own uniform values; the WGSL plan must declare and read the same ones. */
const uniformsOf = (nodes: N[], edges: E[]) => {
  const g = compileGraph(nodes, edges), i = compileGraphIR(nodes, edges)
  assert(g.success, `GLSL: ${JSON.stringify(g.errors)}`)
  assert(i !== null, 'WGSL compile returned null')
  const own = g.userUniforms.filter((u) => u.nodeId === 'm')
  for (const u of own) {
    assert(i!.passes.some((p) => p.uniformLayout.offsets.has(u.name) && p.shaderCode.split(u.name).length > 2), `WGSL does not use ${u.name}`)
  }
  return Object.fromEntries(own.map((u) => [u.paramId, u.value]))
}
const same = (a: unknown, b: unknown, what: string) =>
  assert(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`)

test('it reads "Math" and keeps the type id saved files store', () => {
  same([def.label, def.type], ['Math', 'arithmetic'], 'label / type')
})

test('a new node has A and B as wireable sliders', () => {
  const values = resolveParams(def, defaultParams(def)).filter((p) => p.connectable)
  same(values.map((p) => [p.id, p.label, p.updateMode]), [['in_0', 'A', 'uniform'], ['in_1', 'B', 'uniform']], 'values')
  const nodes = [n('num', 'float_constant'), n('m', 'arithmetic', defaultParams(def))]
  for (const th of ['in_0', 'in_1']) {
    assert(isConnectionValid({ source: 'num', sourceHandle: 'value', target: 'm', targetHandle: th }, nodes, [], (t) => nodeRegistry.get(t)), `${th} refuses a wire`)
  }
})

for (const [op, neutral] of [['add', 0], ['subtract', 0], ['multiply', 1], ['divide', 1]] as const) {
  test(`old ${op} with open inputs: file and link keep the wire and the neutral value ${neutral}`, () => {
    const g = oldGraph(op, 3)
    const file = importFromFile(JSON.parse(JSON.stringify(exportToFile(g.nodes, g.edges))))
    const link = decodeCompactHash(encodeCompactHash(g.nodes, g.edges))
    for (const [what, { nodes, edges }] of [['file', file], ['link', link]] as const) {
      assert(edges.some((x) => x.target === 'm' && x.targetHandle === 'in_0'), `${what}: the wire into A was dropped`)
      same(uniformsOf(nodes, edges), { in_1: neutral, in_2: neutral }, `${what} open values`)
    }
  })
}

test('a slider value reaches both backends, survives file and link, and does not recompile', () => {
  const g = oldGraph('multiply')
  const set = (v: number) => g.nodes.map((x) => x.id === 'm' ? n('m', 'arithmetic', { ...x.data.params, in_1: v }) : x)
  same(uniformsOf(set(2.5), g.edges), { in_1: 2.5 }, 'uniforms')
  assert(buildSemanticKey(set(2.5), g.edges) === buildSemanticKey(set(3), g.edges), 'a drag recompiles')
  assert(buildUniformKey(set(2.5)) !== buildUniformKey(set(3)), 'a drag never uploads')
  const file = importFromFile(JSON.parse(JSON.stringify(exportToFile(set(1), g.edges))))
  const link = decodeCompactHash(encodeCompactHash(set(1), g.edges))
  for (const { nodes } of [file, link]) assert(nodes.find((x) => x.id === 'm')!.data.params.in_1 === 1, 'value lost')
})

test('16 values all reach both backends, and no more than 16', () => {
  for (const [asked, got] of [[16, 16], [40, 16]]) {
    const { nodes, edges } = oldGraph('add', asked)
    same(Object.keys(uniformsOf(nodes, edges)).length, got - 1, `${asked} asked, one wired`)
  }
})

test('a non-number value from a crafted file falls back to the default', () => {
  const g = oldGraph('multiply')
  g.nodes[1].data.params.in_1 = 'x'
  const { nodes } = decodeCompactHash(encodeCompactHash(g.nodes, g.edges))
  assert(nodes.find((x) => x.id === 'm')!.data.params.in_1 === 1, 'the bad value was kept')
})

void run('math-node')
