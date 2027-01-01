/**
 * Dev bridge — exposes Sombra internals on window.__sombra
 * so the Claude Chrome extension (or any browser console) can
 * programmatically create, wire, and manipulate nodes.
 *
 * Loaded once in main.tsx after the node library initialises.
 */

import { graphDocument, useGraphStore } from './stores/graphStore'
import { currentFlatGraph } from './stores/flat-graph'
import { useCompilerStore } from './stores/compilerStore'
import { useSettingsStore } from './stores/settingsStore'
import { nodeRegistry } from './nodes/registry'
import { userInputs } from './nodes/resolve-dynamic'
import { isConnectionValid } from './nodes/connection-validity'
import { defaultParams } from './nodes/default-params'
import { resolveParams } from './nodes/resolve-dynamic'
import { compileGraph } from './compiler/glsl-generator'
import { compileGraphIR } from './compiler/ir-compiler'
import { compileNodePreviewIR } from './compiler/ir-subgraph-compiler'
import type { NodeData, EdgeData, PortType } from './nodes/types'
import type { Node, Edge } from '@xyflow/react'
import { exportToFile, importFromFile, encodeCompactHash } from './utils/sombra-file'
import { requestDeviceWithLimits } from './renderer/request-device'

let captureThumbnailImpl: (() => Promise<string | null>) | null = null

export function setCaptureThumbnailImpl(
  impl: (() => Promise<string | null>) | null,
): void {
  captureThumbnailImpl = impl
}

/* ------------------------------------------------------------------ */
/*  Helper: unique ID generator                                       */
/* ------------------------------------------------------------------ */

let _counter = 0
function uid(prefix = 'n'): string {
  return `${prefix}_${Date.now().toString(36)}_${(++_counter).toString(36)}`
}

/* ------------------------------------------------------------------ */
/*  High-level helpers that wrap the raw store calls                   */
/* ------------------------------------------------------------------ */

/**
 * Create a node and add it to the graph.
 * Returns the new node's ID.
 *
 * @example
 *   sombra.createNode('noise', { x: 200, y: 100 }, { scale: 8 })
 */
function createNode(
  type: string,
  position: { x: number; y: number } = { x: 0, y: 0 },
  paramOverrides: Record<string, unknown> = {},
): string {
  const def = nodeRegistry.get(type)
  if (!def) throw new Error(`Unknown node type: "${type}". Use sombra.listNodeTypes() to see available types.`)

  // Build default params from definition
  const params = defaultParams(def)
  Object.assign(params, paramOverrides)

  const id = uid('n')
  const pos = position && typeof position === 'object'
    ? { x: position.x ?? 0, y: position.y ?? 0 }
    : { x: 0, y: 0 }
  const node: Node<NodeData> = {
    id,
    type: 'shaderNode',
    position: pos,
    data: { type, params },
  }
  useGraphStore.getState().addNode(node)
  return id
}

/**
 * Connect two nodes.
 * Returns the new edge ID.
 *
 * sourcePort / targetPort default to the first output / first input
 * of the respective node definitions when omitted.
 *
 * @example
 *   sombra.connect(noiseId, outputId)                     // first output → first input
 *   sombra.connect(noiseId, mixId, 'value', 'a')          // explicit ports
 */
function connect(
  sourceId: string,
  targetId: string,
  sourcePort?: string,
  targetPort?: string,
): string {
  const graph = useGraphStore.getState()
  const sourceNode = graph.getNode(sourceId)
  const targetNode = graph.getNode(targetId)
  if (!sourceNode) throw new Error(`Source node "${sourceId}" not found`)
  if (!targetNode) throw new Error(`Target node "${targetId}" not found`)

  const srcDef = nodeRegistry.get(sourceNode.data.type as string)
  const tgtDef = nodeRegistry.get(targetNode.data.type as string)
  if (!srcDef) throw new Error(`No definition for source type "${sourceNode.data.type}"`)
  if (!tgtDef) throw new Error(`No definition for target type "${targetNode.data.type}"`)

  // Resolve ports — the default target is the first port a USER may wire,
  // never an internal one (Stack's `backdrop`).
  const srcPort = sourcePort ?? srcDef.outputs[0]?.id
  const tgtPort = targetPort ?? userInputs(tgtDef, targetNode.data.params as Record<string, unknown>)[0]?.id

  if (!srcPort) throw new Error(`Source node "${srcDef.type}" has no outputs`)
  if (!tgtPort) throw new Error(`Target node "${tgtDef.type}" has no inputs`)

  // The same rule the canvas applies to a drag: an internal port, a missing
  // port, a type that cannot coerce, or a loop is refused — loudly.
  if (!isConnectionValid(
    { source: sourceId, target: targetId, sourceHandle: srcPort, targetHandle: tgtPort },
    graph.nodes, graph.edges, (t) => nodeRegistry.get(t),
  )) {
    throw new Error(`Connection ${srcDef.type}.${srcPort} → ${tgtDef.type}.${tgtPort} is not allowed (no such port, an internal port, incompatible types, or a loop)`)
  }

  // Look up source port type for edge coloring
  const srcPortDef = srcDef.outputs.find(p => p.id === srcPort)
  const srcPortType: PortType = (srcPortDef?.type ?? 'float') as PortType

  const same = graph.edges.find((e) => e.source === sourceId && e.sourceHandle === srcPort &&
    e.target === targetId && e.targetHandle === tgtPort)
  if (same) return same.id

  const id = uid('e')
  const edge: Edge<EdgeData> = {
    id,
    source: sourceId,
    target: targetId,
    sourceHandle: srcPort,
    targetHandle: tgtPort,
    type: 'typed',
    data: {
      sourcePort: srcPort,
      targetPort: tgtPort,
      sourcePortType: srcPortType,
    },
  }
  // Also drops any wire already in this input (single-wire-per-input), in one undo step.
  graph.replaceEdge(null, edge)
  return id
}

/** Sanitize a param value: coerce non-finite numbers to 0, recurse into arrays */
function sanitizeParamValue(value: unknown): unknown {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeParamValue)
  }
  return value // strings (enums), booleans, objects (color stops) pass through
}

/**
 * Update params on an existing node.
 *
 * @example
 *   sombra.setParams(noiseId, { scale: 12, noiseType: 'worley' })
 */
function setParams(nodeId: string, params: Record<string, unknown>): void {
  const node = useGraphStore.getState().getNode(nodeId)
  if (!node) throw new Error(`Node "${nodeId}" not found`)
  const sanitized: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(params)) {
    sanitized[k] = sanitizeParamValue(v)
  }
  useGraphStore.getState().updateNodeData(nodeId, {
    params: { ...(node.data.params as Record<string, unknown>), ...sanitized },
  })
}

/**
 * Give a node a custom label (or clear it with '' / undefined). The label is
 * the name an embed host binds knob keys to: a Number node labelled
 * `site.balance` publishes `site-balance-value`. Trimmed (silently capped at
 * 120 chars); one undo step; never triggers a recompile. Returns the stored label.
 *
 * @example
 *   sombra.renameNode(id, 'site.palette')
 */
function renameNode(nodeId: string, label?: string): string | undefined {
  if (!useGraphStore.getState().getNode(nodeId)) throw new Error(`Node "${nodeId}" not found`)
  useGraphStore.getState().renameNode(nodeId, label)
  return useGraphStore.getState().getNode(nodeId)?.data.label
}

/**
 * Move a node to a new position.
 */
function moveNode(nodeId: string, x: number, y: number): void {
  useGraphStore.getState().onNodesChange([{ id: nodeId, type: 'position', position: { x, y } }])
}

/**
 * Remove a node and all its edges.
 */
function removeNode(nodeId: string): void {
  useGraphStore.getState().removeNode(nodeId)
}

/**
 * Remove an edge by ID.
 */
function removeEdge(edgeId: string): void {
  useGraphStore.getState().removeEdge(edgeId)
}

/**
 * Clear the entire graph.
 */
function clearGraph(): void {
  useGraphStore.getState().clear()
}

/**
 * Manually trigger shader compilation and push results to the compiler store.
 * Returns the CompilationResult.
 */
function compile(): ReturnType<typeof compileGraph> {
  const { nodes, edges } = currentFlatGraph()
  const result = compileGraph(nodes, edges)
  const cs = useCompilerStore.getState()
  if (result.success) {
    const wgslPasses = result.wgsl?.passes
    cs.setShaders(result.vertexShader, result.fragmentShader, wgslPasses?.[wgslPasses.length - 1]?.shaderCode)
    cs.markCompileSuccess()
  } else {
    cs.setErrors(result.errors.map(e => ({
      message: e.message,
      nodeId: e.nodeId,
      severity: 'error' as const,
    })))
  }
  return result
}

/**
 * Snapshot current graph as the versioned payload object stored in a .sombra package.
 * Returns { sombra: 4, nodes: [...], edges: [...], appBuildId: string }
 */
function exportGraph() {
  const { nodes, edges, made } = graphDocument()
  return exportToFile(nodes, edges, undefined, made)
}

/**
 * Load a graph from a snapshot or .sombra file (replaces current graph).
 * Accepts both versioned { sombra: 4, nodes, edges } and bare { nodes, edges }.
 */
function importGraph(graph: unknown): void {
  const { nodes, edges, made } = importFromFile(graph)
  useGraphStore.getState().loadGraph(nodes, edges, made)
}

/**
 * Generate a shareable viewer URL for the current graph.
 * The URL opens a lightweight preview page (no editor UI).
 */
function shareGraph(): string {
  const { nodes, edges, made } = graphDocument()
  const hash = encodeCompactHash(nodes, edges, made)
  return `${location.origin}${import.meta.env.BASE_URL}viewer.html#g=${hash}`
}

/**
 * List the node type IDs a new graph can use (retired ones left out), with labels and categories.
 */
function listNodeTypes(): Array<{ type: string; label: string; category: string }> {
  return nodeRegistry.getOffered().map(d => ({
    type: d.type,
    label: d.label,
    category: d.category,
  }))
}

/**
 * Get full definition of a node type (inputs, outputs, params).
 */
function describeNode(type: string) {
  const def = nodeRegistry.get(type)
  if (!def) throw new Error(`Unknown node type: "${type}"`)
  // As a fresh instance has them: the static list plus any visible per-instance
  // ones (Math's A and B). Hidden dynamic params (ramp stops) are internal.
  const params = resolveParams(def, defaultParams(def))
    .filter(p => !p.hidden || def.params?.some(s => s.id === p.id))
  return {
    type: def.type,
    label: def.label,
    category: def.category,
    description: def.description,
    inputs: def.inputs.map(p => ({ id: p.id, label: p.label, type: p.type, default: p.default })),
    outputs: def.outputs.map(p => ({ id: p.id, label: p.label, type: p.type })),
    params: params.map(p => ({
      id: p.id,
      label: p.label,
      type: p.type,
      default: p.default,
      min: p.min,
      max: p.max,
      step: p.step,
      options: p.options,
      connectable: p.connectable,
      showWhen: p.showWhen,
    })),
    hasDynamicInputs: !!def.dynamicInputs || params.some(p => p.id === 'inputCount'),
  }
}

/**
 * Describe the current graph: nodes with their types/params, edges with ports.
 */
function describeGraph() {
  const { nodes, edges } = useGraphStore.getState()
  return {
    nodes: nodes.map(n => ({
      id: n.id,
      type: (n.data as NodeData).type,
      ...((n.data as NodeData).label ? { label: (n.data as NodeData).label } : {}),
      position: n.position,
      params: (n.data as NodeData).params,
    })),
    edges: edges.map(e => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle,
      targetHandle: e.targetHandle,
    })),
  }
}

/**
 * Get the compiled fragment shader source (or null if not compiled yet).
 */
function getFragmentShader(): string | null {
  return useCompilerStore.getState().fragmentShader
}

/**
 * Returns a structured description of the entire API surface.
 * Also prints a formatted summary to the console.
 */
function help() {
  const methods = {
    createNode: {
      signature: 'createNode(type, position?, paramOverrides?) → nodeId',
      description: 'Create a node and add it to the graph',
    },
    connect: {
      signature: 'connect(sourceId, targetId, sourcePort?, targetPort?) → edgeId',
      description: 'Connect an output port to an input port (defaults to first output/input)',
    },
    setParams: {
      signature: 'setParams(nodeId, params)',
      description: 'Merge new param values into an existing node',
    },
    renameNode: {
      signature: 'renameNode(nodeId, label?) → stored label',
      description: "Set a node's custom label (embed knob keys derive from it); '' or undefined clears it. No recompile",
    },
    moveNode: {
      signature: 'moveNode(nodeId, x, y)',
      description: 'Reposition a node on the canvas',
    },
    removeNode: {
      signature: 'removeNode(nodeId)',
      description: 'Delete a node and all its edges',
    },
    removeEdge: {
      signature: 'removeEdge(edgeId)',
      description: 'Delete a single edge',
    },
    clearGraph: {
      signature: 'clearGraph()',
      description: 'Remove all nodes and edges',
    },
    compile: {
      signature: 'compile() → CompilationResult',
      description: 'Manually trigger shader compilation',
    },
    exportGraph: {
      signature: 'exportGraph() → { sombra, nodes, edges }',
      description: 'Snapshot the current graph as a versioned .sombra payload object',
    },
    importGraph: {
      signature: 'importGraph({ sombra?, nodes, edges })',
      description: 'Replace current graph from a .sombra file or bare snapshot',
    },
    shareGraph: {
      signature: 'shareGraph() → string',
      description: 'Generate a shareable viewer URL for the current graph',
    },
    listNodeTypes: {
      signature: 'listNodeTypes() → [{ type, label, category }]',
      description: 'List all available node type IDs',
    },
    describeNode: {
      signature: 'describeNode(type) → { inputs, outputs, params, ... }',
      description: 'Get full definition of a node type',
    },
    describeGraph: {
      signature: 'describeGraph() → { nodes, edges }',
      description: 'Describe the current graph with types, params, and connections',
    },
    getFragmentShader: {
      signature: 'getFragmentShader() → string | null',
      description: 'Get the compiled fragment shader source',
    },
    help: {
      signature: 'help() → API description object',
      description: 'Print this help information',
    },
  }

  const nodeTypes = listNodeTypes()
  const portTypes = ['float', 'vec2', 'vec3', 'vec4', 'color', 'sampler2D']

  // Console-friendly output
  console.log(
    '%c[Sombra API]%c Available methods:\n' +
    Object.entries(methods).map(([, m]) => `  ${m.signature}`).join('\n') +
    '\n\nNode types: ' + nodeTypes.map(n => n.type).join(', ') +
    '\nPort types: ' + portTypes.join(', ') +
    '\n\nRaw stores: __sombra.stores.{graph, compiler, settings}' +
    '\nNode registry: __sombra.registry' +
    '\nFull docs: BROWSER-AUTOMATION.md',
    'color: #6366f1; font-weight: bold',
    'color: inherit',
  )

  return {
    description: 'Sombra shader graph automation API',
    docs: 'See BROWSER-AUTOMATION.md in the repo root for full reference with examples',
    methods,
    nodeTypes,
    portTypes,
    stores: 'Access via __sombra.stores.{graph, compiler, settings}',
    registry: 'Access via __sombra.registry',
  }
}

/* ------------------------------------------------------------------ */
/*  WGSL GPU compilation validation                                   */
/* ------------------------------------------------------------------ */

let _validationDevice: GPUDevice | null = null

async function getValidationDevice(): Promise<GPUDevice> {
  if (_validationDevice) return _validationDevice
  if (!navigator.gpu) throw new Error('WebGPU not available in this browser')
  const adapter = await navigator.gpu.requestAdapter()
  if (!adapter) throw new Error('No GPU adapter available')
  _validationDevice = await requestDeviceWithLimits(adapter)
  return _validationDevice
}

/**
 * Validate a single WGSL shader via device.createShaderModule().
 * Returns compilation errors from the GPU driver.
 */
async function validateWGSL(shaderCode: string): Promise<{ success: boolean; errors: string[] }> {
  const device = await getValidationDevice()
  const module = device.createShaderModule({ code: shaderCode })
  const info = await module.getCompilationInfo()
  const errors = info.messages
    .filter(m => m.type === 'error')
    .map(m => `Line ${m.lineNum}: ${m.message}`)
  return { success: errors.length === 0, errors }
}

interface WGSLValidationResult {
  name: string
  passCount: number
  glslOk: boolean
  wgslOk: boolean
  gpuOk: boolean
  errors: string[]
}

/**
 * Build every valid multi-pass graph combination, compile to WGSL,
 * and validate via device.createShaderModule(). Returns full results.
 *
 * Usage: `await __sombra.validateAllWGSL()`
 */
async function validateAllWGSL(): Promise<{
  total: number; passed: number; failed: number
  results: WGSLValidationResult[]
}> {
  const device = await getValidationDevice()

  let nodeCounter = 0
  const id = () => `vt_${++nodeCounter}`

  function makeNode(nid: string, type: string, params: Record<string, unknown> = {}): Node<NodeData> {
    return { id: nid, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type, params } }
  }
  function makeEdge(src: string, tgt: string, srcH: string, tgtH: string): Edge<EdgeData> {
    return { id: `${src}-${srcH}-${tgt}-${tgtH}`, source: src, target: tgt,
      sourceHandle: srcH, targetHandle: tgtH, type: 'typed',
      data: { sourcePort: srcH, targetPort: tgtH, sourcePortType: 'float' as PortType } }
  }

  async function runTest(
    name: string,
    nodes: Node<NodeData>[],
    edges: Edge<EdgeData>[],
  ): Promise<WGSLValidationResult> {
    const result: WGSLValidationResult = {
      name, passCount: 0, glslOk: false, wgslOk: false, gpuOk: false, errors: [],
    }

    const glsl = compileGraph(nodes, edges)
    if (!glsl.success) {
      result.errors.push(`GLSL: ${glsl.errors.map(e => e.message).join('; ')}`)
      return result
    }
    result.glslOk = true

    const wgsl = compileGraphIR(nodes, edges)
    if (!wgsl) {
      result.errors.push('IR compilation returned null')
      return result
    }
    result.wgslOk = true
    result.passCount = wgsl.passes.length

    // GPU-compile each pass
    for (let i = 0; i < wgsl.passes.length; i++) {
      const module = device.createShaderModule({ code: wgsl.passes[i].shaderCode })
      const info = await module.getCompilationInfo()
      for (const msg of info.messages) {
        if (msg.type === 'error') {
          result.errors.push(`Pass ${i} line ${msg.lineNum}: ${msg.message}`)
        }
      }
    }
    result.gpuOk = result.errors.length === 0
    return result
  }

  // --- Test matrix ---
  const NOISE_TYPES = ['simplex', 'value', 'worley', 'worley_fast', 'worley2d', 'box']
  const TEXTURE_NODES: Array<{ type: string; params?: Record<string, unknown>; label: string }> = [
    { type: 'warp', params: { edge: 'clamp' }, label: 'Warp(clamp)' },
    { type: 'warp', params: { edge: 'repeat' }, label: 'Warp(repeat)' },
    { type: 'warp', params: { edge: 'mirror' }, label: 'Warp(mirror)' },
    { type: 'pixelate', label: 'Pixelate' },
    { type: 'tile', params: { mirror: 'none' }, label: 'Tile(none)' },
    { type: 'tile', params: { mirror: 'x' }, label: 'Tile(mirrorX)' },
    { type: 'tile', params: { mirror: 'y' }, label: 'Tile(mirrorY)' },
    { type: 'tile', params: { mirror: 'xy' }, label: 'Tile(mirrorXY)' },
    { type: 'polar_coords', params: { mode: 'inverse' }, label: 'Polar(inv)' },
    { type: 'polar_coords', params: { mode: 'forward' }, label: 'Polar(fwd)' },
    { type: 'reeded_glass', params: { frost: 0.0 }, label: 'ReededGlass' },
    { type: 'reeded_glass', params: { frost: 0.5 }, label: 'ReededGlass(frost)' },
  ]

  const results: WGSLValidationResult[] = []

  // Single-pass: every noise + FBM
  for (const noiseType of NOISE_TYPES) {
    const nId = id(), oId = id()
    results.push(await runTest(`Noise(${noiseType})`, [makeNode(nId, 'noise', { noiseType }), makeNode(oId, 'fragment_output')], [makeEdge(nId, oId, 'value', 'color')]))
  }
  for (const noiseType of NOISE_TYPES) {
    const fId = id(), oId = id()
    results.push(await runTest(`FBM(${noiseType})`, [makeNode(fId, 'fbm', { noiseType, octaves: 4 }), makeNode(oId, 'fragment_output')], [makeEdge(fId, oId, 'value', 'color')]))
  }

  // Multi-pass: noise × texture nodes
  for (const tex of TEXTURE_NODES) {
    for (const noiseType of NOISE_TYPES) {
      const sId = id(), rId = id(), tId = id(), oId = id()
      results.push(await runTest(`Noise(${noiseType})→${tex.label}`,
        [makeNode(sId, 'noise', { noiseType }), makeNode(rId, 'color_ramp'), makeNode(tId, tex.type, tex.params), makeNode(oId, 'fragment_output')],
        [makeEdge(sId, rId, 'value', 'value'), makeEdge(rId, tId, 'color', 'source'), makeEdge(tId, oId, 'color', 'color')],
      ))
    }
  }

  // Multi-pass: FBM × texture nodes
  for (const tex of TEXTURE_NODES) {
    for (const noiseType of NOISE_TYPES) {
      const fId = id(), rId = id(), tId = id(), oId = id()
      results.push(await runTest(`FBM(${noiseType})→${tex.label}`,
        [makeNode(fId, 'fbm', { noiseType, octaves: 4 }), makeNode(rId, 'color_ramp'), makeNode(tId, tex.type, tex.params), makeNode(oId, 'fragment_output')],
        [makeEdge(fId, rId, 'value', 'value'), makeEdge(rId, tId, 'color', 'source'), makeEdge(tId, oId, 'color', 'color')],
      ))
    }
  }

  // Special: Image, Pixel Grid, Checkerboard
  {
    const iId = id(), oId = id()
    results.push(await runTest('Image', [makeNode(iId, 'image', { imageData: '', fitMode: 'cover' }), makeNode(oId, 'fragment_output')], [makeEdge(iId, oId, 'color', 'color')]))
  }
  {
    const nId = id(), rId = id(), gId = id(), oId = id()
    results.push(await runTest('PixelGrid',
      [makeNode(nId, 'noise', { noiseType: 'simplex' }), makeNode(rId, 'color_ramp'), makeNode(gId, 'dither', { shape: 'circle' }), makeNode(oId, 'fragment_output')],
      [makeEdge(nId, rId, 'value', 'value'), makeEdge(rId, gId, 'color', 'color'), makeEdge(gId, oId, 'result', 'color')],
    ))
  }
  {
    const cId = id(), oId = id()
    results.push(await runTest('Checkerboard', [makeNode(cId, 'checkerboard'), makeNode(oId, 'fragment_output')], [makeEdge(cId, oId, 'value', 'color')]))
  }

  // --- Semantic tests (catch re-emission, uniform routing, animation bugs) ---

  // Helper: compile graph and inspect WGSL semantics
  function semanticTest(
    name: string,
    nodes: Node<NodeData>[],
    edges: Edge<EdgeData>[],
    check: (wgsl: { passes: Array<{ shaderCode: string; uniformLayout: { offsets: Map<string, number> }; inputTextures: Array<{ passIndex: number; samplerName: string }> }> }) => string | null,
  ): WGSLValidationResult {
    const r: WGSLValidationResult = { name, passCount: 0, glslOk: true, wgslOk: false, gpuOk: false, errors: [] }
    const wgsl = compileGraphIR(nodes, edges)
    if (!wgsl) { r.errors.push('IR compile returned null'); return r }
    r.wgslOk = true
    r.passCount = wgsl.passes.length
    const err = check(wgsl)
    if (err) { r.errors.push(err); return r }
    r.gpuOk = true
    return r
  }

  // Test: Re-emitted textureInput node samples texture, not fallback
  // Graph: Noise → Ridged → Pixelate(textureInput) → Dither → Mix.A
  //         FBM → Warp(textureInput) → Pixelate2(textureInput) → Dither2 → Mix.B → Output
  // Pixelate is in pass 1, re-emitted in pass 2 for the Dither→Mix chain.
  // Verify pass 2 has textureSample for the re-emitted Pixelate (not mix(0.15, 0.3,...) fallback).
  {
    const tId = id(), nId = id(), ridId = id(), pxId = id(), dtId = id()
    const fId = id(), wId = id(), px2Id = id(), dt2Id = id()
    const smId = id(), mixId = id(), ramp1Id = id(), ramp2Id = id(), oId = id()
    const ns = [
      makeNode(tId, 'time', { speed: 1.0 }),
      makeNode(nId, 'noise', { noiseType: 'simplex' }),
      makeNode(ridId, 'ridged'),
      makeNode(pxId, 'pixelate', { pixelSize: 12 }),
      makeNode(dtId, 'dither', { pixelSize: 12 }),
      makeNode(fId, 'fbm', { noiseType: 'value', octaves: 2 }),
      makeNode(wId, 'warp', { edge: 'clamp' }),
      makeNode(px2Id, 'pixelate', { pixelSize: 55 }),
      makeNode(dt2Id, 'dither', { pixelSize: 8 }),
      makeNode(smId, 'smoothstep', { min: 0.44, max: 0.68 }),
      makeNode(ramp1Id, 'color_ramp'),
      makeNode(ramp2Id, 'color_ramp'),
      makeNode(mixId, 'mix'),
      makeNode(oId, 'fragment_output'),
    ]
    const es = [
      makeEdge(tId, nId, 'time', 'phase'),
      makeEdge(tId, fId, 'time', 'phase'),
      makeEdge(nId, ridId, 'value', 'value'),
      makeEdge(ridId, pxId, 'value', 'source'),
      makeEdge(pxId, dtId, 'color', 'color'),
      makeEdge(pxId, dtId, 'color', 'threshold'),
      makeEdge(dtId, smId, 'result', 'x'),
      makeEdge(smId, ramp1Id, 'result', 'value'),
      makeEdge(fId, wId, 'value', 'source'),
      makeEdge(wId, px2Id, 'color', 'source'),
      makeEdge(px2Id, dt2Id, 'color', 'color'),
      makeEdge(px2Id, dt2Id, 'color', 'threshold'),
      makeEdge(dt2Id, ramp2Id, 'result', 'value'),
      makeEdge(dt2Id, mixId, 'result', 'factor'),
      makeEdge(ramp1Id, mixId, 'color', 'a'),
      makeEdge(ramp2Id, mixId, 'color', 'b'),
      makeEdge(mixId, oId, 'result', 'color'),
    ]

    // Test 1: No fallback checkerboard in any pass
    results.push(semanticTest('ReEmit: no fallback checkerboard', ns, es, (wgsl) => {
      for (let i = 0; i < wgsl.passes.length; i++) {
        if (wgsl.passes[i].shaderCode.includes("mix(vec3f(0.15)")) {
          return `Pass ${i} contains Pixelate fallback checkerboard — re-emitted textureInput lost its boundary`
        }
      }
      return null
    }))

    // Test 2: Re-emitted Pixelate in final pass has textureSample
    results.push(semanticTest('ReEmit: final pass has texture samples', ns, es, (wgsl) => {
      const lastPass = wgsl.passes[wgsl.passes.length - 1]
      const texSamples = (lastPass.shaderCode.match(/textureSample\(/g) || []).length
      if (texSamples < 1) {
        return `Final pass has ${texSamples} textureSample calls — re-emitted textureInput nodes should sample intermediate textures`
      }
      return null
    }))

    // Test 3: Final pass has input textures from earlier passes
    results.push(semanticTest('ReEmit: final pass references earlier passes', ns, es, (wgsl) => {
      const lastPass = wgsl.passes[wgsl.passes.length - 1]
      if (lastPass.inputTextures.length < 1) {
        return `Final pass has 0 inputTextures — should reference intermediate pass output`
      }
      return null
    }))

    // Test 4: u_time is in all time-live passes
    results.push(semanticTest('Animation: u_time in all time-live passes', ns, es, (wgsl) => {
      for (let i = 0; i < wgsl.passes.length; i++) {
        const code = wgsl.passes[i].shaderCode
        const hasTimeUsage = code.includes('uniforms.u_time')
        const hasTimeInLayout = wgsl.passes[i].uniformLayout.offsets.has('u_time')
        if (hasTimeUsage && !hasTimeInLayout) {
          return `Pass ${i} uses uniforms.u_time but u_time is not in its uniform layout`
        }
      }
      return null
    }))

    // Test 5: Shared uniforms exist in ALL passes that use them
    results.push(semanticTest('Animation: speed uniform in all re-emitted passes', ns, es, (wgsl) => {
      // Find passes that reference the time speed uniform
      const speedUniform = 'u_' + tId.replace(/-/g, '_') + '_speed'
      const passesWithSpeed: number[] = []
      for (let i = 0; i < wgsl.passes.length; i++) {
        if (wgsl.passes[i].shaderCode.includes(speedUniform)) {
          passesWithSpeed.push(i)
        }
      }
      for (const pi of passesWithSpeed) {
        if (!wgsl.passes[pi].uniformLayout.offsets.has(speedUniform)) {
          return `Pass ${pi} references ${speedUniform} in code but it's not in the uniform layout`
        }
      }
      if (passesWithSpeed.length < 2) {
        // Time is re-emitted, so speed should be in 2+ passes
        return `${speedUniform} only in ${passesWithSpeed.length} pass(es) — should be in multiple passes due to re-emission`
      }
      return null
    }))

    // Test 6: 3+ pass graph compiles and all passes GPU-validate
    results.push(await runTest('3-pass complex graph (GPU)', ns, es))
  }

  // Test: Chained texture boundaries (Source → Warp → Pixelate, 3 passes)
  {
    const nId = id(), rId = id(), wId = id(), pId = id(), oId = id()
    results.push(await runTest('Chain: Noise→Ramp→Warp→Pixelate→Out',
      [makeNode(nId, 'noise', { noiseType: 'simplex' }), makeNode(rId, 'color_ramp'),
       makeNode(wId, 'warp', { edge: 'clamp' }), makeNode(pId, 'pixelate'),
       makeNode(oId, 'fragment_output')],
      [makeEdge(nId, rId, 'value', 'value'), makeEdge(rId, wId, 'color', 'source'),
       makeEdge(wId, pId, 'color', 'source'), makeEdge(pId, oId, 'color', 'color')],
    ))
  }

  // Test: Gradient node with atan2 in multi-pass
  {
    const gId = id(), rId = id(), tId = id(), oId = id()
    results.push(await runTest('Gradient(radial)→Tile (atan2)',
      [makeNode(gId, 'gradient', { mode: 'radial' }), makeNode(rId, 'color_ramp'),
       makeNode(tId, 'tile', { mirror: 'none' }), makeNode(oId, 'fragment_output')],
      [makeEdge(gId, rId, 'value', 'value'), makeEdge(rId, tId, 'color', 'source'),
       makeEdge(tId, oId, 'color', 'color')],
    ))
  }

  // Summary
  const passed = results.filter(r => r.gpuOk).length
  const failed = results.filter(r => !r.gpuOk).length
  const total = results.length

  // Console output
  console.log(`%c[Sombra WGSL Validator] ${passed}/${total} passed, ${failed} failed`, failed > 0 ? 'color: red; font-weight: bold' : 'color: green; font-weight: bold')
  for (const r of results) {
    if (!r.gpuOk) {
      console.log(`  ✗ ${r.name}`)
      for (const e of r.errors) console.log(`    ${e}`)
    }
  }

  return { total, passed, failed, results }
}

/**
 * Validate IR subgraph (preview) WGSL compilation for all node types.
 * Tests that compileNodePreviewIR produces valid WGSL for every registered node.
 *
 * Usage: `await __sombra.validateAllSubgraphWGSL()`
 */
async function validateAllSubgraphWGSL(): Promise<{
  total: number; passed: number; failed: number
  results: Array<{ name: string; ok: boolean; passCount: number; errors: string[] }>
}> {
  const device = await getValidationDevice()

  let counter = 0
  const nid = () => `sg_${++counter}`

  function makeNode(id: string, type: string, params: Record<string, unknown> = {}): Node<NodeData> {
    return { id, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type, params } }
  }
  function makeEdge(src: string, tgt: string, srcH: string, tgtH: string): Edge<EdgeData> {
    return { id: `${src}-${srcH}-${tgt}-${tgtH}`, source: src, target: tgt,
      sourceHandle: srcH, targetHandle: tgtH, type: 'typed',
      data: { sourcePort: srcH, targetPort: tgtH, sourcePortType: 'float' as PortType } }
  }

  const results: Array<{ name: string; ok: boolean; passCount: number; errors: string[] }> = []

  // Test every node type that has an ir() function
  for (const def of nodeRegistry.getAll()) {
    const typeName = def.type
    if (!def.ir || typeName === 'fragment_output') continue
    if (def.outputs.length === 0) continue

    const errors: string[] = []
    const targetId = nid()
    const nodes: Node<NodeData>[] = [makeNode(targetId, typeName)]
    const edges: Edge<EdgeData>[] = []

    // For texture input nodes (warp, pixelate, etc.), wire a noise source
    const hasTextureInput = def.inputs.some(i => i.textureInput)
    if (hasTextureInput) {
      const noiseId = nid()
      const rampId = nid()
      nodes.push(makeNode(noiseId, 'noise', { noiseType: 'simplex' }))
      nodes.push(makeNode(rampId, 'color_ramp'))
      edges.push(makeEdge(noiseId, rampId, 'value', 'value'))
      edges.push(makeEdge(rampId, targetId, 'color', 'source'))
    }

    const result = compileNodePreviewIR(nodes, edges, targetId)
    if (!result.success) {
      errors.push(`Compile failed: ${result.errors.map(e => e.message).join('; ')}`)
    } else if (result.depthExceeded) {
      errors.push('Depth exceeded')
    } else {
      // GPU-validate each pass
      for (let i = 0; i < result.wgslPasses.length; i++) {
        const module = device.createShaderModule({ code: result.wgslPasses[i].shaderCode })
        const info = await module.getCompilationInfo()
        for (const msg of info.messages) {
          if (msg.type === 'error') {
            errors.push(`Pass ${i} line ${msg.lineNum}: ${msg.message}`)
          }
        }
      }
    }

    results.push({
      name: `Subgraph(${typeName})${hasTextureInput ? ' [multi-pass]' : ''}`,
      ok: errors.length === 0,
      passCount: result.wgslPasses.length,
      errors,
    })
  }

  const total = results.length
  const passed = results.filter(r => r.ok).length
  const failed = total - passed

  console.log(`%c[Sombra Subgraph WGSL Validator] ${passed}/${total} passed, ${failed} failed`,
    failed > 0 ? 'color: red; font-weight: bold' : 'color: green; font-weight: bold')
  for (const r of results) {
    if (!r.ok) {
      console.log(`  ✗ ${r.name}`)
      for (const e of r.errors) console.log(`    ${e}`)
    }
  }

  return { total, passed, failed, results }
}

/* ------------------------------------------------------------------ */
/*  Mount on window                                                   */
/* ------------------------------------------------------------------ */

export function installDevBridge(): void {
  const api = {
    // High-level helpers
    createNode,
    connect,
    setParams,
    renameNode,
    moveNode,
    removeNode,
    removeEdge,
    clearGraph,
    compile,
    exportGraph,
    importGraph,
    shareGraph,
    listNodeTypes,
    describeNode,
    describeGraph,
    getFragmentShader,
    captureThumbnail: async () => captureThumbnailImpl?.() ?? null,
    help,

    // Raw store access (for advanced use)
    stores: {
      graph: useGraphStore,
      compiler: useCompilerStore,
      settings: useSettingsStore,
    },

    // Registry
    registry: nodeRegistry,

    // Low-level compiler
    compileGraph,
    compileGraphIR,

    // WGSL validation (browser-only, uses GPU)
    validateWGSL,
    validateAllWGSL,
    validateAllSubgraphWGSL,

    // Subgraph compiler (for preview debugging)
    compileNodePreviewIR,
  }

  ;(window as unknown as Record<string, unknown>).__sombra = api
  console.log('[Sombra] Dev bridge installed → window.__sombra  (call __sombra.help() for API docs)')
}
