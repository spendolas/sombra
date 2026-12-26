/**
 * One Noise node: Fractal (octaves) lives on Noise, and FBM is retired — still
 * loaded, compiled and published exactly as before, but no longer offered.
 *
 * Run: npx tsx scripts/verify-noise-node.ts
 */
import type { Node, Edge } from '@xyflow/react'
import { initializeNodeLibrary } from '../src/nodes'
import { nodeRegistry } from '../src/nodes/registry'
import { defaultParams } from '../src/nodes/default-params'
import { compileGraph } from '../src/compiler/glsl-generator'
import { compileGraphIR } from '../src/compiler/ir-compiler'
import { buildManifest } from '../src/embed/manifest'
import { importFromFile, exportToFile, encodeCompactHash, decodeCompactHash } from '../src/utils/sombra-file'
import { test, run, assert } from './blur-bakeoff/lib/test-util'
import type { NodeData, EdgeData } from '../src/nodes/types'

initializeNodeLibrary()
type N = Node<NodeData>; type E = Edge<EdgeData>
const n = (id: string, type: string, params: Record<string, unknown> = {}) =>
  ({ id, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type, params } }) as N
const e = (s: string, sh: string, t: string, th: string) =>
  ({ id: `${s}-${t}-${th}`, source: s, sourceHandle: sh, target: t, targetHandle: th, type: 'typed', data: { sourcePort: sh, targetPort: th } }) as E

const graph = (type: string, params: Record<string, unknown>, wire?: string) => ({
  nodes: [n('num', 'float_constant', { value: 3 }), n('x', type, params), n('out', 'fragment_output')],
  edges: [e('x', 'value', 'out', 'color'), ...(wire ? [e('num', 'value', 'x', wire)] : [])],
})
const compile = (g: { nodes: N[]; edges: E[] }) => {
  const glsl = compileGraph(g.nodes, g.edges), wgsl = compileGraphIR(g.nodes, g.edges)
  assert(glsl.success, `GLSL: ${JSON.stringify(glsl.errors)}`)
  assert(wgsl !== null, 'WGSL compile returned null')
  return {
    texts: [glsl.passes[0].fragmentShader, wgsl!.passes[0].shaderCode],
    ids: glsl.userUniforms.filter((u) => u.nodeId === 'x').map((u) => u.paramId),
    keys: buildManifest(glsl.userUniforms, g.nodes).filter((k) => k.nodeId === 'x').map((k) => k.key),
  }
}
const same = (a: unknown, b: unknown, what: string) =>
  assert(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`)

const SRT = ['srt_scale', 'srt_rotate', 'srt_translateX', 'srt_translateY']
const FBM = { noiseType: 'value', fractalMode: 'ridged', octaves: 6, lacunarity: 2.5, gain: 0.4, seed: 7, srt_scale: 0.3 }

test('the panel and Cmd+K offer Noise and not FBM; FBM is still registered', () => {
  const offered = nodeRegistry.getOffered().map((d) => d.type)
  assert(offered.includes('noise') && !offered.includes('fbm'), 'offered list is wrong')
  same(nodeRegistry.getByCategory('Noise').map((d) => d.type), ['noise'], 'Noise category')
  assert(nodeRegistry.get('fbm') !== undefined, 'FBM is gone, saved graphs would not load')
})

test('plain Noise has no octave uniforms or knobs, whether Fractal is None or was never saved', () => {
  const old = compile(graph('noise', { noiseType: 'value' }))
  const now = compile(graph('noise', defaultParams(nodeRegistry.get('noise'))))
  for (const c of [old, now]) {
    same(c.ids, [...SRT, 'seed'], 'uniforms')
    assert(!c.texts.some((t) => t.includes('fbm_')), 'the octave loop is in a plain Noise shader')
  }
  same(old.texts, compile(graph('noise', { noiseType: 'value', fractalMode: 'none' })).texts, 'None vs not saved')
})

for (const mode of ['standard', 'turbulence', 'ridged']) {
  test(`Fractal ${mode}: octaves, lacunarity and gain reach both backends and become knobs`, () => {
    const c = compile(graph('noise', { noiseType: 'simplex', fractalMode: mode }))
    same(c.ids, [...SRT, 'octaves', 'lacunarity', 'gain', 'seed'], 'uniforms')
    for (const t of c.texts) {
      assert(t.split(`fbm_${mode}_simplex`).length === 3, 'the loop is not defined once and called once')
      for (const p of ['octaves', 'lacunarity', 'gain']) assert(t.includes(`u_x_${p}`), `${p} is not in the shader`)
    }
    assert(c.keys.includes('noise-octaves'), `knobs: ${c.keys}`)
  })
}

test('an unknown Fractal value from a crafted file is None, not shader text', () => {
  const c = compile(graph('noise', { fractalMode: 'x(){}' }))
  same(c.ids, [...SRT, 'seed'], 'uniforms')
  assert(!c.texts.some((t) => t.includes('x(){}')), 'the value reached the shader')
})

for (const [type, params, wire] of [['fbm', FBM, 'octaves'], ['noise', { ...FBM, fractalMode: 'standard' }, 'octaves']] as const) {
  test(`${type} in a file and in a link: same type, settings, wire and shader`, () => {
    const g = graph(type, params, wire)
    const want = compile(g)
    const file = importFromFile(JSON.parse(JSON.stringify(exportToFile(g.nodes, g.edges))))
    const link = decodeCompactHash(encodeCompactHash(g.nodes, g.edges))
    for (const back of [file, link]) {
      const node = back.nodes.find((x) => x.id === 'x')!
      assert(node.data.type === type, `became ${node.data.type}`)
      for (const [k, v] of Object.entries(params)) same(node.data.params[k], v, k)
      assert(back.edges.some((x) => x.target === 'x' && x.targetHandle === wire), 'the wire into Octaves was dropped')
      same(compile(back).texts, want.texts, 'shader')
    }
  })
}

test('FBM keeps its embed knob keys', () => {
  same(compile(graph('fbm', FBM)).keys,
    ['fbm-scale', 'fbm-rotate', 'fbm-offset-x', 'fbm-offset-y', 'fbm-octaves', 'fbm-lacunarity', 'fbm-gain', 'fbm-seed'], 'keys')
})

void run('noise-node')
