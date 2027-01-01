/**
 * Made nodes (src/made), offline: folding, opening and everything inside them,
 * through the real store.
 *
 * The heart of it: whatever is folded, and however deep, the graph that reaches
 * the compilers is the loose graph again — same nodes, settings and wires, and
 * the same shader text on both backends.
 *
 * The mouse half and the pixels are verify:made-nodes-ui.
 * Run: npm run verify:made-nodes
 */
// First: the store must see a working localStorage when it is created.
import './lib/memory-local-storage'
import type { Node, Edge } from '@xyflow/react'
import { useGraphStore, graphDocument } from '../src/stores/graphStore'
import { currentFlatGraph } from '../src/stores/flat-graph'
import { initializeNodeLibrary } from '../src/nodes'
import { nodeRegistry } from '../src/nodes/registry'
import { resolveParams, userInputs } from '../src/nodes/resolve-dynamic'
import { defaultParams } from '../src/nodes/default-params'
import type { NodeData, EdgeData } from '../src/nodes/types'
import { compileGraph } from '../src/compiler/glsl-generator'
import { compileGraphIR } from '../src/compiler/ir-compiler'
import { flatId, flattenDoc } from '../src/made/flatten'
import { canFold, outsideValue, wireAllowed } from '../src/made/edit'
import { openDefId } from '../src/made/level'
import { IN_TYPE, madeIdOf, NEW_HANDLE, OUT_TYPE, type GraphDoc } from '../src/made/types'
import { randomValue } from '../src/utils/wired-source'
import { clonePart, COPY_OFFSET, parsePart, partOrigin, selectedPart, serializePart } from '../src/utils/graph-clipboard'
import { decodeCompactHash, encodeCompactHash, exportToFile, importFromFile } from '../src/utils/sombra-file'
import { publishDocument } from '../src/embed/publish-document'
import * as TG from '../src/utils/test-graph'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

initializeNodeLibrary()
const S = () => useGraphStore.getState()
type G = { nodes: Node<NodeData>[]; edges: Edge<EdgeData>[] }

const load = (g: G) => {
  useGraphStore.setState({ made: {}, path: [], root: null, nodes: structuredClone(g.nodes), edges: structuredClone(g.edges), _past: [], _future: [], _lastActionKey: null, canUndo: false, canRedo: false })
}
/** `a.out>b.in` wires; node ids map to types, or to a type and its settings. */
function graph(types: Record<string, string | [string, Record<string, unknown>]>, wires: string[]): G {
  const nodes = Object.entries(types).map(([id, t], i): Node<NodeData> => {
    const [type, params] = typeof t === 'string' ? [t, {}] : t
    return { id, type: 'shaderNode', position: { x: i * 260, y: 0 }, data: { type, params: { ...defaultParams(nodeRegistry.get(type)), ...params } } }
  })
  const edges = wires.map((w): Edge<EdgeData> => {
    const [source, sourceHandle, target, targetHandle] = w.split(/[.>]/)
    const node = nodes.find((n) => n.id === target)!
    const def = nodeRegistry.get(node.data.type)!
    const out = nodeRegistry.get(nodes.find((n) => n.id === source)!.data.type)!.outputs.find((p) => p.id === sourceHandle)
    if (!out || ![...userInputs(def, node.data.params), ...resolveParams(def, node.data.params)].some((p) => p.id === targetHandle)) throw new Error(`fixture: no such ports in ${w}`)
    return { id: w, type: 'typed', source, sourceHandle, target, targetHandle, data: { sourcePort: sourceHandle, targetPort: targetHandle, sourcePortType: out.type } }
  })
  return { nodes, edges }
}
const wiresOf = (edges: Edge[]) => edges.map((e) => `${e.source}.${e.sourceHandle}>${e.target}.${e.targetHandle}`).sort()
const settings = (nodes: Node<NodeData>[]) => nodes.map((n) => `${n.id} ${n.data.type} ${JSON.stringify(Object.entries(n.data.params ?? {}).sort())}`).sort()

/** The flat graph under the ids the loose one had, in its order. */
function asLoose(doc: GraphDoc, loose: G): G {
  const flat = flattenDoc(doc)
  const back = new Map<string, string>()
  const visit = (nodes: Node<NodeData>[], path: string[]) => {
    for (const n of nodes) {
      const id = madeIdOf(n.data.type)
      if (id !== null) visit(doc.made[id].nodes, [...path, n.id])
      else back.set(flatId(path, n.id), n.id)
    }
  }
  visit(doc.nodes, [])
  const at = new Map(loose.nodes.map((n, i) => [n.id, i])), wireAt = new Map(loose.edges.map((e, i) => [`${e.target}.${e.targetHandle}`, i]))
  const nodes = flat.nodes.map((n) => ({ ...n, id: back.get(n.id) ?? n.id })).sort((a, b) => at.get(a.id)! - at.get(b.id)!)
  const edges = flat.edges.map((e) => ({ ...e, source: back.get(e.source) ?? e.source, target: back.get(e.target) ?? e.target }))
    .sort((a, b) => wireAt.get(`${a.target}.${a.targetHandle}`)! - wireAt.get(`${b.target}.${b.targetHandle}`)!)
  return { nodes, edges }
}
const shader = (g: G): string => {
  const glsl = compileGraph(g.nodes, g.edges)
  const wgsl = compileGraphIR(g.nodes, g.edges)
  if (!glsl.success || !wgsl) throw new Error(`does not compile: ${glsl.errors.map((e) => e.message).join()}`)
  return JSON.stringify([glsl.passes, wgsl.passes])
}
function expectSame(loose: G, what: string, text = true) {
  const now = asLoose(graphDocument(), loose)
  assert(wiresOf(now.edges).join('\n') === wiresOf(loose.edges).join('\n'), `${what}: wires are\n${wiresOf(now.edges).join('\n')}\nexpected\n${wiresOf(loose.edges).join('\n')}`)
  const random = loose.nodes.some((n) => n.data.type === 'random')
  if (!random) assert(settings(now.nodes).join('\n') === settings(loose.nodes).join('\n'), `${what}: settings differ`)
  if (text && !random) assert(shader(now) === shader(loose), `${what}: the shader differs`)
}
const openId = () => openDefId(S())!
const openDef = () => S().made[openId()]
const only = () => Object.values(graphDocument().made)[0]

const GRAPHS = Object.entries(TG).flatMap(([name, make]) => {
  if (typeof make !== 'function') return []
  const g = (make as () => G)()
  return Array.isArray(g?.nodes) && g.nodes.some((n) => n.data.type === 'fragment_output') ? [[name, g] as const] : []
})

test('folding any nodes of any sample graph, twice over, gives the loose graph back', () => {
  assert(GRAPHS.length > 5, `only ${GRAPHS.length} sample graphs`)
  let folds = 0, nested = 0, widened = 0
  for (const [name, g] of GRAPHS) {
    const inner = g.nodes.filter(canFold).map((n) => n.id)
    const sets = [inner, ...inner.map((id) => [id]), ...inner.map((_, i) => inner.filter((_x, k) => (k + i) % 3 !== 0)), ...inner.map((_, i) => inner.filter((_x, k) => k % (i + 2) === 0))]
    for (const ids of sets) {
      if (ids.length === 0) continue
      load(g)
      const made = S().makeNode(ids)
      assert(made !== null, `${name}: nothing was made of ${ids}`)
      const inside = only().nodes.length - 2
      if (inside > ids.length) widened++
      expectSame(g, `${name} [${ids}]`)
      folds++
      // Fold again around it, then again inside it.
      const around = S().nodes.filter((n) => n.id !== made && canFold(n))[0]
      const outer = S().makeNode([made!, ...(around ? [around.id] : [])])
      assert(outer !== null && Object.keys(graphDocument().made).length === 2, `${name}: no nesting`)
      S().openNode(outer!)
      S().openNode(made!)
      const some = S().nodes.filter(canFold).slice(0, 2).map((n) => n.id)
      if (some.length) { S().makeNode(some); nested++ }
      S().closeTo(0)
      expectSame(g, `${name} [${ids}] nested`)
      // And all the way back out.
      for (let i = 0; i < 5 && S().nodes.some((n) => madeIdOf(n.data.type)); i++) S().unpackNode(S().nodes.find((n) => madeIdOf(n.data.type))!.id)
      assert(Object.keys(S().made).length === 0, `${name}: made nodes are left after unpacking`)
      expectSame(g, `${name} [${ids}] unpacked`)
      for (let i = 0; i < 20 && S().canUndo; i++) S().undo()
      assert(wiresOf(S().edges).join() === wiresOf(g.edges).join(), `${name}: undo does not reach the start`)
    }
  }
  console.log(`      ${folds} folds of ${GRAPHS.length} graphs, ${nested} three deep, ${widened} took in a node between`)
  assert(nested > 20, 'hardly anything was nested')
})

const CHAIN = () => graph({
  t: 'time', n: ['noise', { srt_scale: 2 }], r: 'color_ramp', w: ['warp', { strength: 0.4 }], out: 'fragment_output',
}, ['t.time>n.phase', 'n.value>r.t', 'w.warped>n.coords', 'r.color>out.color'])

test('a wire that crosses the edge becomes an input; each wired port an output', () => {
  const g = CHAIN()
  load(g)
  const id = S().makeNode(['n', 'r'])!
  const def = only()
  assert(def.name === 'My node' && S().nodes.find((n) => n.id === id)?.selected === true, 'not named or selected')
  assert(def.inputs.map((i) => i.label).join() === 'Phase,Coords' && def.outputs.map((o) => o.label).join() === 'Color', `ends are ${def.inputs.map((i) => i.label)} / ${def.outputs.map((o) => o.label)}`)
  assert(S()._past.length === 1, `${S()._past.length} undo steps`)
  assert(nodeRegistry.get(S().nodes.find((n) => n.id === id)!.data.type)?.inputs.length === 2, 'the registry does not know it')
  expectSame(g, 'chain')
})

test('a node between two chosen ones comes along, so no loop appears', () => {
  const g = CHAIN()
  load(g)
  S().makeNode(['w', 'r'])
  assert(only().nodes.some((n) => n.id === 'n') && !only().nodes.some((n) => n.id === 't'), 'the node between is not inside')
  expectSame(g, 'between')
})

test('pins: a slider, a menu and a checkbox show outside and drive the inside', () => {
  load(CHAIN())
  const id = S().makeNode(['n', 'r'])!
  S().openNode(id)
  const before = shader(currentFlatGraph())
  S().togglePin('n', 'srt_scale')
  S().togglePin('n', 'fractalMode')
  const [scale, mode] = openDef().inputs.slice(-2)
  assert(scale.param?.connectable === true && scale.param.default === 2, 'the slider does not start at the value it had')
  assert(mode.param?.type === 'enum' && mode.links?.length === 1 && !!mode.param.options?.length, 'the menu lost its choices')
  assert(shader(currentFlatGraph()) === before, 'pinning changed the shader')
  S().closeTo(0)
  const inst = () => S().nodes.find((n) => n.id === id)!
  S().updateNodeData(id, { params: { ...inst().data.params, [scale.id]: 7, [mode.id]: 'ridged' } })
  const n = flattenDoc(graphDocument()).nodes.find((x) => x.data.type === 'noise')!
  assert(n.data.params.srt_scale === 7 && n.data.params.fractalMode === 'ridged', `inside: ${n.data.params.srt_scale} ${n.data.params.fractalMode}`)
  assert(flattenDoc(graphDocument()).drivenBy.get(`${n.id}:srt_scale`)?.inst === id, 'the slider is not traced to the copy')
  // Taking a pin out keeps the value it had, in one step.
  S().openNode(id)
  const steps = S()._past.length
  S().togglePin('n', 'srt_scale')
  S().togglePin('n', 'fractalMode')
  assert(S()._past.length === steps + 2, 'an unpin is not one step')
  const own = S().nodes.find((x) => x.id === 'n')!.data.params
  assert(own.srt_scale === 7 && own.fractalMode === 'ridged' && openDef().inputs.length === 2, 'unpinning lost the value')
})

test('one outside slider can drive several settings; removing it frees them all', () => {
  load(graph({ n: 'noise', m: 'noise', s: 'stack', out: 'fragment_output' }, []))
  const id = S().makeNode(['n', 'm'])!
  S().openNode(id)
  S().togglePin('n', 'srt_scale')
  const input = openDef().inputs[0]
  const inId = S().nodes.find((n) => n.data.type === IN_TYPE)!.id
  S().replaceEdge(null, { id: 'x', source: inId, sourceHandle: input.id, target: 'm', targetHandle: 'srt_scale', type: 'typed' })
  S().setOutsideValue(input.id, 3)
  const scales = () => currentFlatGraph().nodes.filter((n) => n.data.type === 'noise').map((n) => n.data.params.srt_scale)
  assert(scales().join() === '3,3', `scales are ${scales()}`)
  S().removeEnd(input.id)
  assert(scales().join() === '3,3' && openDef().inputs.length === 0 && S().edges.every((e) => e.source !== inId), 'removing it changed the picture or left a wire')
  S().undo()
  assert(openDef().inputs.length === 1 && S().path.length === 1, 'undo did not bring the slider back where it was')
})

test('deleting the wire of an outside slider takes the slider away, in the same step', () => {
  load(CHAIN())
  const id = S().makeNode(['n', 'r'])!
  S().openNode(id)
  S().togglePin('n', 'srt_scale')
  const input = openDef().inputs.at(-1)!
  const steps = S()._past.length
  S().removeElements([], [S().edges.find((e) => e.sourceHandle === input.id)!.id])
  assert(!openDef().inputs.some((i) => i.id === input.id) && S()._past.length === steps + 1, 'a dead slider is left')
  // Deleting a node that a menu was pinned on does the same.
  S().togglePin('r', 'interpolation')
  assert(openDef().inputs.some((i) => i.links), 'the menu was not pinned')
  S().removeElements(['r'], [])
  assert(!openDef().inputs.some((i) => i.links), 'a dead menu is left')
})

test('Inputs and Output cannot be deleted or copied, and a second picture cannot go in', () => {
  load(CHAIN())
  S().openNode(S().makeNode(['n', 'r'])!)
  const ends = S().nodes.filter((n) => n.data.type === IN_TYPE || n.data.type === OUT_TYPE).map((n) => n.id)
  S().removeElements(ends, [])
  S().removeNode(ends[0])
  assert(S().nodes.filter((n) => ends.includes(n.id)).length === 2, 'an end is gone')
  useGraphStore.setState({ nodes: S().nodes.map((n) => ({ ...n, selected: true })) })
  assert(!selectedPart(S().nodes, S().edges).nodes.some((n) => ends.includes(n.id)), 'an end is copied')
  const count = S().nodes.length
  S().addNode({ id: 'o2', type: 'shaderNode', position: { x: 0, y: 0 }, data: { type: 'fragment_output', params: {} } })
  assert(S().nodes.length === count, 'a second Output went in')
})

test('copies share the inside and keep their own sliders; Make separate ends that', () => {
  load(CHAIN())
  const id = S().makeNode(['n', 'r'])!
  S().openNode(id)
  S().togglePin('n', 'srt_scale')
  const input = openDef().inputs.at(-1)!
  S().closeTo(0)
  const part = selectedPart(S().nodes.map((n) => ({ ...n, selected: n.id === id })), S().edges)
  const o = partOrigin(part)
  S().insertPart(clonePart(part, S().nodes, { x: o.x + COPY_OFFSET, y: o.y }))
  const copy = S().nodes.at(-1)!
  assert(copy.id !== id && copy.data.type === S().nodes.find((n) => n.id === id)!.data.type, 'the copy is not of the same node')
  S().updateNodeData(copy.id, { params: { ...copy.data.params, [input.id]: 9 } })
  const noise = (inst: string) => currentFlatGraph().nodes.find((n) => n.id === flatId([inst], 'n'))!.data.params
  assert(noise(id).srt_scale === 2 && noise(copy.id).srt_scale === 9, 'the copies share a slider value')
  S().openNode(id)
  S().updateNodeData('n', { params: { ...S().getNode('n')!.data.params, octaves: 7 } })
  S().closeTo(0)
  assert(noise(copy.id).octaves === 7, 'an edit inside did not reach the other copy')
  S().makeSeparate(copy.id)
  S().openNode(id)
  S().updateNodeData('n', { params: { ...S().getNode('n')!.data.params, octaves: 2 } })
  S().closeTo(0)
  assert(noise(copy.id).octaves === 7 && noise(id).octaves === 2 && Object.keys(S().made).length === 2, 'the copy is not separate')
  // The name belongs to what it is made from.
  S().renameNode(id, 'Clouds')
  assert(nodeRegistry.get(S().getNode(id)!.data.type)?.label === 'Clouds' && S().getNode(id)!.data.label === undefined, 'renaming did not rename the node')
})

test('a made node cannot go inside itself, however deep', () => {
  load(CHAIN())
  const a = S().makeNode(['n'])!
  const aDef = madeIdOf(S().getNode(a)!.data.type)!
  const b = S().makeNode([a, 'r'])!
  const bDef = madeIdOf(S().getNode(b)!.data.type)!
  S().openNode(b)
  const all = graphDocument().made
  assert(S().addMade({ top: bDef, made: all }, { x: 0, y: 0 }) === null, 'b went into b')
  assert(S().addMade({ top: aDef, made: all }, { x: 0, y: 0 }) !== null, 'a second a was refused in b')
  S().openNode(a)
  assert(S().addMade({ top: bDef, made: all }, { x: 0, y: 0 }) === null, 'b went into a, which is in b')
})

test('the circle that adds an input or output: what may be dropped on it', () => {
  load(CHAIN())
  S().openNode(S().makeNode(['n', 'r'])!)
  const inId = S().nodes.find((n) => n.data.type === IN_TYPE)!.id, outId = S().nodes.find((n) => n.data.type === OUT_TYPE)!.id
  const c = (source: string, sourceHandle: string, target: string, targetHandle: string) => ({ source, sourceHandle, target, targetHandle })
  assert(wireAllowed(S(), c(inId, NEW_HANDLE, 'n', 'srt_rotate')) && wireAllowed(S(), c('n', 'value', outId, NEW_HANDLE)), 'refused')
  assert(!wireAllowed(S(), c(inId, NEW_HANDLE, outId, NEW_HANDLE)) && !wireAllowed(S(), c('n', 'value', 'r', NEW_HANDLE)), 'nonsense was allowed')
  S().connectNewEnd(c(inId, NEW_HANDLE, 'n', 'srt_rotate'))
  S().connectNewEnd(c('n', 'value', outId, NEW_HANDLE))
  assert(openDef().inputs.at(-1)!.label === 'Rotate' && openDef().outputs.length === 2, 'the ends were not added')
  S().renameEnd(openDef().inputs.at(-1)!.id, 'Turn')
  S().moveEndUp(openDef().inputs.at(-1)!.id)
  assert(openDef().inputs.at(-2)!.label === 'Turn', 'not renamed or moved')
})

test('a slider pinned through two levels is set from either one, and by a wire', () => {
  load(CHAIN())
  const a = S().makeNode(['n'])!
  const b = S().makeNode([a, 'r'])!
  S().openNode(b); S().openNode(a)
  S().togglePin('n', 'srt_scale')
  S().togglePin('n', 'fractalMode')
  const [aScale, aMode] = openDef().inputs.slice(-2)
  S().closeTo(1)
  S().togglePin(a, aScale.id)
  S().togglePin(a, aMode.id)
  const [bScale, bMode] = openDef().inputs.slice(-2)
  S().openNode(a)
  S().setOutsideValue(aScale.id, 5)
  S().setOutsideValue(aMode.id, 'ridged')
  assert(outsideValue(S(), aScale.id).value === 5, 'the inner face does not show the value')
  S().closeTo(0)
  const own = S().getNode(b)!.data.params
  assert(own[bScale.id] === 5 && own[bMode.id] === 'ridged', 'the value is not kept on the outermost copy')
  const noise = () => flattenDoc(graphDocument()).nodes.find((n) => n.data.type === 'noise')!.data.params
  assert(noise().srt_scale === 5 && noise().fractalMode === 'ridged', 'the value does not reach the noise')
  S().replaceEdge(null, { id: 'tt', source: 't', sourceHandle: 'time', target: b, targetHandle: bScale.id, type: 'typed' })
  assert(wiresOf(flattenDoc(graphDocument()).edges).some((w) => w.startsWith('t.time>in-') && w.endsWith('.srt_scale')), 'a wire does not reach through two levels')
  S().openNode(b); S().openNode(a)
  const past = S()._past.length
  S().setOutsideValue(aScale.id, 1)
  assert(outsideValue(S(), aScale.id).by === 'Time' && S()._past.length === past, 'a wired slider can still be set')
  // Unpacking the outer one leaves the inner one set the same.
  S().closeTo(0)
  S().unpackNode(b)
  assert(noise().fractalMode === 'ridged' && wiresOf(currentFlatGraph().edges).some((w) => w.startsWith('t.time>in-') && w.endsWith('.srt_scale')), 'unpacking lost the menu or the wire')
})

test('a Random node keeps its number when folded, copied out and unpacked', () => {
  load(graph({ q: ['random', { seed: 0.3 }], n: 'noise', out: 'fragment_output' }, ['q.value>n.srt_scale', 'n.value>out.color']))
  const value = () => { const n = currentFlatGraph().nodes.find((x) => x.data.type === 'random')!; return randomValue(n.id, n.data.params) }
  const was = value()
  const id = S().makeNode(['q', 'n'])!
  assert(Math.abs(value() - was) < 1e-5, `folded: ${value()} was ${was}`)
  S().unpackNode(id)
  assert(Math.abs(value() - was) < 1e-5, `unpacked: ${value()} was ${was}`)
})

test('undo steps back into the made node an edit was made in', () => {
  load(CHAIN())
  const id = S().makeNode(['n', 'r'])!
  S().openNode(id)
  S().updateNodeData('n', { params: { ...S().getNode('n')!.data.params, octaves: 7 } })
  S().closeTo(0)
  S().undo()
  assert(S().path.join() === id && S().getNode('n')!.data.params.octaves !== 7, 'undo did not show the change it undid')
  S().redo()
  const n = currentFlatGraph().nodes.find((x) => x.data.type === 'noise')!
  assert(n.data.params.octaves === 7, 'redo lost the edit')
  S().undo(); S().undo()
  assert(S().path.length === 0 && Object.keys(S().made).length === 0 && !S().canUndo, 'the fold itself does not undo')
})

test('moving a node inside keeps the settings objects its thumbnail is compared by', () => {
  load(CHAIN())
  S().openNode(S().makeNode(['n', 'r'])!)
  const params = () => new Map(currentFlatGraph().nodes.map((n) => [n.id, n.data.params]))
  const before = params()
  S().onNodesChange([{ id: 'n', type: 'position', position: { x: 5, y: 5 } }])
  assert([...params()].every(([id, p]) => before.get(id) === p), 'a drag redraws thumbnails')
})

// ── Files, links, the clipboard ──────────────────────────────────────────────

/** Two deep, with sliders, a menu, a field of its own and a copy. */
function rich(): string {
  load(CHAIN())
  const a = S().makeNode(['n'])!
  S().openNode(a)
  S().togglePin('n', 'srt_scale'); S().togglePin('n', 'fractalMode')
  const [scale, mode] = openDef().inputs.slice(-2)
  S().closeTo(0)
  S().updateNodeData(a, { params: { ...S().getNode(a)!.data.params, [scale.id]: 4, [mode.id]: 'ridged' } })
  return S().makeNode([a, 'r'])!
}
const text = (d: GraphDoc) => shader(flattenDoc(d))

test('a file, a link and a reload bring the same shader back', () => {
  rich()
  const doc = graphDocument()
  const was = text(doc)
  assert(was.includes('ridged') || Object.keys(doc.made).length === 2, 'fixture')
  const file = importFromFile(JSON.parse(JSON.stringify(exportToFile(doc.nodes, doc.edges, undefined, doc.made))))
  assert(text(file) === was, 'the file changes the shader')
  const link = decodeCompactHash(encodeCompactHash(doc.nodes, doc.edges, doc.made))
  assert(text(link) === was, 'the link changes the shader')
  S().loadGraph(file.nodes, file.edges, file.made)
  assert(text(graphDocument()) === was && Object.keys(S().made).length === 2, 'opening the file changes the shader')
  S().openNode(S().nodes.find((n) => madeIdOf(n.data.type))!.id)
  const saved = JSON.parse(localStorage.getItem('sombra-graph')!).state
  assert(Object.keys(saved.made).length === 2 && saved.path === undefined && saved.nodes.some((n: Node<NodeData>) => n.data.type === 'fragment_output'), 'what is saved while inside is not the whole shader')
  // A graph without any is written as before.
  load(CHAIN())
  assert(!('made' in exportToFile(S().nodes, S().edges, undefined, S().made)), 'an empty list is written')
})

test('a broken or hostile file is refused, and leaves the open shader alone', () => {
  rich()
  const doc = graphDocument()
  const types = nodeRegistry.getMade().map((d) => d.type).join()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bend = (change: (f: any) => void) => { const f = JSON.parse(JSON.stringify(exportToFile(doc.nodes, doc.edges, undefined, doc.made))); change(f); return f }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const refused = (what: string, change: (f: any) => void) => {
    let said = ''
    try { importFromFile(bend(change)) } catch (e) { said = (e as Error).message }
    assert(said !== '', `${what} was accepted`)
  }
  const inner = madeIdOf(doc.made[madeIdOf(doc.nodes.find((n) => madeIdOf(n.data.type))!.data.type)!].nodes.find((n) => madeIdOf(n.data.type))!.data.type)!
  refused('a made node inside itself', (f) => { const d = f.made.find((x: { id: string }) => x.id === inner); d.nodes.push({ id: 'loop', position: { x: 0, y: 0 }, data: { type: `made:${inner}`, params: {} } }) })
  refused('a missing inside', (f) => { f.made = f.made.slice(1) })
  refused('code in an inner id', (f) => { f.made[0].nodes[1].id = 'a;discard' })
  refused('code in an input id', (f) => { f.made[0].inputs[0].id = 'a;b' })
  refused('an inside without Inputs', (f) => { f.made[0].nodes = f.made[0].nodes.filter((n: Node<NodeData>) => n.data.type !== IN_TYPE) })
  refused('a slider without a number', (f) => { for (const d of f.made) for (const i of d.inputs) if (i.param?.type === 'float') i.param.default = 'x' })
  refused('Inputs on the main canvas', (f) => { f.nodes.push({ id: 'i', position: { x: 0, y: 0 }, data: { type: IN_TYPE, params: {} } }) })
  const odd = importFromFile(bend((f) => { f.made[0].__proto__x = 1; f.made[0].inputs[0].onclick = 'x' }))
  assert(!JSON.stringify(odd).includes('onclick'), 'an unknown field came through')
  assert(nodeRegistry.getMade().map((d) => d.type).join() === types, 'reading a file changed what the open shader knows')
})

test('copy and paste carry a made node to another shader, and never a second version of it', () => {
  const id = rich()
  const doc = graphDocument()
  const part = { ...selectedPart(S().nodes.map((n) => ({ ...n, selected: n.id === id })), []), made: doc.made }
  const clip = serializePart(part)
  load(graph({ out: 'fragment_output' }, []))
  const pasted = parsePart(clip, S().nodes)!
  S().insertPart({ ...clonePart(pasted, S().nodes, { x: 0, y: 0 }), made: pasted.made })
  assert(Object.keys(S().made).length === 2 && S().nodes.some((n) => madeIdOf(n.data.type)), 'the insides did not come along')
  const again = parsePart(clip, S().nodes, graphDocument().made)!
  S().insertPart({ ...clonePart(again, S().nodes, { x: 0, y: 0 }), made: again.made })
  assert(Object.keys(S().made).length === 2 && S().nodes.filter((n) => madeIdOf(n.data.type)).length === 2, 'a second paste is not a copy of the same node')
})

test('saving and updating never move a copy whose slider nobody touched', () => {
  load(CHAIN())
  const id = S().makeNode(['n', 'w', 'r'])!
  S().openNode(id)
  S().togglePin('w', 'strength')
  S().closeTo(0)
  const defId = madeIdOf(S().getNode(id)!.data.type)!
  const input = S().made[defId].inputs.find((i) => i.param?.type === 'float')!
  const bare = (nodeId: string) => S().getNode(nodeId)!.data.params[input.id]
  const was = input.param!.default as number
  const copy = S().addMade({ top: defId, made: S().made }, { x: 0, y: 0 })!
  // A copy that stores no value of its own follows the starting one.
  S().setNodes(S().nodes.map((n) => (n.id === copy ? { ...n, data: { ...n.data, params: {} } } : n)))
  const louder = S().made[defId].inputs.map((i) => (i.id === input.id ? { ...i, param: { ...i.param!, default: was + 1 } } : i))
  S().setMadeSaved(defId, 2, louder)
  assert(S().made[defId].inputs.find((i) => i.id === input.id)!.param!.default === was + 1, 'new copies do not start with the saved value')
  assert(bare(copy) === was, `saving moved it to ${bare(copy)}`)
  S().setNodes(S().nodes.map((n) => (n.id === copy ? { ...n, data: { ...n.data, params: {} } } : n)))
  S().updateMade({ top: defId, made: { ...S().made, [defId]: { ...S().made[defId], rev: 3, inputs: louder.map((i) => (i.id === input.id ? { ...i, param: { ...i.param!, default: was + 2 } } : i)) } } })
  assert(S().made[defId].rev === 3 && bare(copy) === was + 1, `updating moved it to ${bare(copy)}`)
})

// ── Embed ────────────────────────────────────────────────────────────────────

test('embed: the outside sliders are the knobs, in their order, and nothing else inside', async () => {
  load(CHAIN())
  const id = S().makeNode(['n', 'w', 'r'])!
  S().openNode(id)
  S().togglePin('w', 'strength')
  S().togglePin('n', 'srt_scale')
  const scale = openDef().inputs.find((i) => i.label === 'Scale')!
  const inId = S().nodes.find((n) => n.data.type === IN_TYPE)!.id
  S().replaceEdge(null, { id: 'x', source: inId, sourceHandle: scale.id, target: 'w', targetHandle: 'srt_scale', type: 'typed' })
  S().moveEndUp(scale.id)
  S().closeTo(0)
  S().renameNode(id, 'Clouds')
  const made = await publishDocument(graphDocument())
  const keys = made.manifest.filter((k) => k.nodeId === id).map((k) => k.key)
  assert(keys.join() === 'clouds-scale,clouds-strength', `knobs are ${made.manifest.map((k) => k.key)}`)
  assert(made.manifest.every((k) => S().getNode(k.nodeId)), 'a knob of an inner node is published')
  // One knob, one uniform, though it drives two settings.
  const flat = flattenDoc(graphDocument(), { oneUniformPerInput: true })
  const plan = compileGraph(flat.nodes, flat.edges)
  const scaleUniform = made.manifest.find((k) => k.key === 'clouds-scale')!.uniform
  assert(new Set(plan.userUniforms.filter((u) => flat.drivenBy.get(`${u.nodeId}:${u.paramId}`)?.input === scale.id).map((u) => u.name)).size === 1, 'one slider became several uniforms')
  assert(plan.passes.some((p) => p.fragmentShader.includes(scaleUniform)), 'the knob turns nothing')
  S().setKnobOverride(id, scale.id, { name: 'Size' })
  assert((await publishDocument(graphDocument())).manifest.some((k) => k.key === 'clouds-size'), 'a knob cannot be renamed')
})

run('made nodes')
