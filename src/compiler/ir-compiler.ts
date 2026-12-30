/**
 * IR-based compiler — compiles node graph to a RenderPlan with WGSL output.
 *
 * Mirrors glsl-generator.ts but calls each node's ir() function instead of
 * glsl(). Produces IRNodeOutput objects that are assembled into a complete
 * WGSL program by the wgsl-assembler.
 *
 * Supports both single-pass and multi-pass graphs.
 */

import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData, UniformSpec, PortType, NodeParameter } from '../nodes/types'
import type { IRNodeOutput, IRContext, IRSpatialTransform } from './ir/types'
import { raw, declare, binary, variable, fragCoord, nativeUvToYDown } from './ir/types'
import { emitSRT } from './ir/srt'
import { nodeRegistry } from '../nodes/registry'
import { resolveParams } from '../nodes/resolve-dynamic'
import { topologicalSort, hasCycles } from './topological-sort'
import {
  partitionPasses, findTextureBoundaries, outputTypeToFragColor,
  resolveSourceEdge, groupBoundariesBySourceOutput,
  uniformName, paramGlslType, formatDefaultValue, padColorUniformValue,
} from './glsl-generator'
import type { TextureBoundaryEdge } from './glsl-generator'
import { assembleWGSL } from './ir/wgsl-assembler'
import { expandMultiPassNodes, baseNodeId } from './expand-passes'
import { resolvePassResolution, resolveOutputPassResolution } from './pass-resolution'
import { nodesFeeding } from './reachability'
import { assignTextureSlots, type PassLiveness } from './texture-slots'
import { orderPassesByConsumer } from './pass-order'
import { assertSafeGraphIds } from '../utils/node-id'
import { applyField } from '../nodes/field/field-input'

// ---------------------------------------------------------------------------
// WGSL type coercion (IR-level, parallel to type-coercion.ts GLSL rules)
// ---------------------------------------------------------------------------

/**
 * Apply type coercion for IR compilation.
 *
 * Uses WGSL constructor names (vec2f, vec3f, vec4f) because coerced
 * expressions end up as variable names inside IR nodes, not in raw GLSL
 * blocks that go through mechanical translation.
 */
export function coerceTypeForIR(varName: string, from: PortType, to: PortType): string {
  if (from === to) return varName

  const rules: Record<string, Record<string, (v: string) => string>> = {
    float: {
      vec2: (v) => `vec2f(${v})`,
      vec3: (v) => `vec3f(${v})`,
      // color is RGBA — alpha defaults to 1.0 (matches GLSL `vec4(vec3(v), 1.0)`),
      // unlike the generic float->vec4 splat below.
      color: (v) => `vec4f(vec3f(${v}), 1.0)`,
      vec4: (v) => `vec4f(${v})`,
    },
    vec2: {
      float: (v) => `${v}.x`,
      vec3: (v) => `vec3f(${v}, 0.0)`,
      color: (v) => `vec4f(${v}, 0.0, 1.0)`,
      vec4: (v) => `vec4f(${v}, 0.0, 1.0)`,
    },
    vec3: {
      float: (v) => `${v}.x`,
      vec2: (v) => `${v}.xy`,
      vec4: (v) => `vec4f(${v}, 1.0)`,
      color: (v) => `vec4f(${v}, 1.0)`,
    },
    color: {
      float: (v) => `${v}.x`,
      vec2: (v) => `${v}.xy`,
      vec3: (v) => `${v}.rgb`,
      vec4: (v) => v,
    },
    vec4: {
      float: (v) => `${v}.x`,
      vec2: (v) => `${v}.xy`,
      vec3: (v) => `${v}.rgb`,
      color: (v) => v,
    },
  }

  const fromRules = rules[from]
  if (fromRules && fromRules[to]) return fromRules[to](varName)

  // Fallback — identity (shouldn't happen for valid connections)
  return varName
}

// ---------------------------------------------------------------------------
// Safe float formatting (same as glsl-generator.ts)
// ---------------------------------------------------------------------------

export function formatDefaultValueIR(value: unknown, type: string): string {
  // For IR, we generate GLSL-syntax defaults that the raw() node or
  // the WGSL backend's mechanical translation will handle.
  return formatDefaultValue(value, type)
}

// ---------------------------------------------------------------------------
// Per-node IR generation
// ---------------------------------------------------------------------------

export interface NodeIRResult {
  output: IRNodeOutput | null
  errors: Array<{ message: string; nodeId?: string }>
  /** Preamble IR statements (auto_uv, SRT transforms) injected before node IR. */
  preambleStatements: import('./ir/types').IRStmt[]
}

/**
 * Generate IR for a single node — parallel to generateNodeGlsl().
 * Resolves inputs from edges or defaults, handles connectable params,
 * injects SRT spatial transforms, and calls definition.ir().
 */
export function generateNodeIR(
  nodeId: string,
  nodeMap: Map<string, Node<NodeData>>,
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
  collectedStandardUniforms: Set<string>,
  userUniforms: UniformSpec[],
  imageSamplers: Set<string>,
  textureBoundaries?: TextureBoundaryEdge[],
  isPreview = false,
): NodeIRResult {
  const errors: Array<{ message: string; nodeId?: string }> = []
  const preambleStatements: import('./ir/types').IRStmt[] = []

  const node = nodeMap.get(nodeId)
  if (!node) return { output: null, errors, preambleStatements }

  const definition = nodeRegistry.get(node.data.type)
  if (!definition) {
    errors.push({ message: `Unknown node type: ${node.data.type}`, nodeId: node.id })
    return { output: null, errors, preambleStatements }
  }

  // Must have ir() function
  if (!definition.ir) {
    errors.push({ message: `Node "${definition.label}" has no ir() function`, nodeId: node.id })
    return { output: null, errors, preambleStatements }
  }

  const inputs: Record<string, string> = {}
  const incomingEdges = edgesByTarget.get(nodeId) || []
  const sanitizedNodeId = nodeId.replace(/-/g, '_')
  const textureSamplers: Record<string, string> = {}
  let fieldSource: { name: string; type: PortType } | undefined

  // Texture boundary ports for this node (multi-pass)
  const boundariesForNode = textureBoundaries?.filter(b => b.consumerId === nodeId) || []
  const texturePortIds = new Set(boundariesForNode.map(b => b.consumingPortId))

  // Texture mode: node has at least one wired textureInput
  const isTextureMode = boundariesForNode.length > 0
  let coordsYDown: string | undefined // y-down view of a native-defaulted `coords` (see IRContext.coordsYDown)

  // Resolve inputs
  const resolvedInputs = definition.dynamicInputs
    ? definition.dynamicInputs(node.data.params || {})
    : definition.inputs

  resolvedInputs.forEach((inputPort) => {
    if (inputPort.type === 'curve') return // points, not a shader value (graph-prep.ts)
    // If this port is satisfied by a texture boundary, skip normal resolution
    if (texturePortIds.has(inputPort.id)) {
      const boundary = boundariesForNode.find(b => b.consumingPortId === inputPort.id)
      if (boundary) {
        textureSamplers[inputPort.id] = boundary.samplerName
      }
      return
    }

    const edge = incomingEdges.find((e) => e.targetHandle === inputPort.id)

    if (edge) {
      const sourceNode = nodeMap.get(edge.source)
      const sourceDefinition = sourceNode ? nodeRegistry.get(sourceNode.data.type) : undefined
      const sourcePort = sourceDefinition?.outputs.find(
        (p) => p.id === edge.sourceHandle,
      )
      if (sourcePort) {
        const sourceVarName = `node_${edge.source.replace(/-/g, '_')}_${edge.sourceHandle}`
        if (inputPort.isField) fieldSource = { name: sourceVarName, type: sourcePort.type }
        inputs[inputPort.id] = coerceTypeForIR(sourceVarName, sourcePort.type, inputPort.type)
      } else {
        // Edge references a nonexistent source node/port — without this
        // fallback the IR emits an empty expression (e.g. `vec4f(, 1.0)`)
        // and the compile still reports success.
        resolveInputDefaultIR(inputPort, sanitizedNodeId, preambleStatements, inputs, collectedStandardUniforms)
        errors.push({
          message: `Invalid connection into "${inputPort.label}" on ${definition.label}: source port "${edge.sourceHandle}" not found`,
          nodeId: node.id,
        })
      }
    } else {
      // In texture mode, use gl_FragCoord.xy/viewport (screen space 0-1) instead of auto_uv.
      // Uses FragCoord because on WGSL in.position.y=0 at top matches WebGPU texture convention.
      if (isTextureMode && inputPort.default === 'auto_uv' && inputPort.type === 'vec2') {
        const screenUvVar = `node_${sanitizedNodeId}_screen_uv`
        // fragCoord('native') matches the WebGPU texture convention per backend
        // (was a hand-written two-arg raw()); byte-identical, now single-source.
        preambleStatements.push(
          declare(screenUvVar, 'vec2', binary('/', fragCoord('native'), variable('u_viewport'), 'vec2')),
        )
        collectedStandardUniforms.add('u_viewport')
        inputs[inputPort.id] = screenUvVar
        // A node that exports a vec2 coordinate must export it y-down (native is y-up on
        // GLSL); give it that view of the same spot, and let it keep sampling from native.
        if (inputPort.id === 'coords' && definition.outputs.some((o) => o.type === 'vec2')) {
          coordsYDown = `${screenUvVar}_ydown`
          preambleStatements.push(declare(coordsYDown, 'vec2', nativeUvToYDown(variable(screenUvVar))))
        }
      } else if (!resolveInputDefaultIR(inputPort, sanitizedNodeId, preambleStatements, inputs, collectedStandardUniforms)) {
        errors.push({
          message: `Input "${inputPort.label}" on ${definition.label} has no connection and no default`,
          nodeId: node.id,
        })
      }
    }
  })

  // Resolve connectable params
  for (const param of resolveParams(definition, node.data.params)) {
    if (!param.connectable) continue

    const edge = incomingEdges.find((e) => e.targetHandle === param.id)

    if (edge) {
      const sourceNode = nodeMap.get(edge.source)
      const sourceDefinition = sourceNode ? nodeRegistry.get(sourceNode.data.type) : undefined
      const sourcePort = sourceDefinition?.outputs.find(
        (p) => p.id === edge.sourceHandle,
      )
      if (sourcePort) {
        const sourceVarName = `node_${edge.source.replace(/-/g, '_')}_${edge.sourceHandle}`
        inputs[param.id] = coerceTypeForIR(
          sourceVarName,
          sourcePort.type,
          param.type as PortType,
        )
      } else {
        // Invalid edge (see input resolution above) — fall back and report
        resolveParamFallbackIR(param, node, sanitizedNodeId, inputs, userUniforms)
        errors.push({
          message: `Invalid connection into "${param.label}" on ${definition.label}: source port "${edge.sourceHandle}" not found`,
          nodeId: node.id,
        })
      }
    } else {
      resolveParamFallbackIR(param, node, sanitizedNodeId, inputs, userUniforms)
    }
  }

  // Non-connectable uniform params
  for (const param of resolveParams(definition, node.data.params)) {
    if (param.connectable || param.updateMode !== 'uniform') continue
    const uName = uniformName(sanitizedNodeId, param.id)
    const paramValue = node.data.params?.[param.id] ?? param.default
    userUniforms.push({
      name: uName,
      glslType: paramGlslType(param.type),
      value: padColorUniformValue(param.type, paramValue),
      nodeId: baseNodeId(node.id), // authored id — see resolveParamFallbackIR
      paramId: param.id,
    })
    inputs[param.id] = uName
  }

  const field = fieldSource && applyField(sanitizedNodeId, resolveParams(definition, node.data.params), fieldSource, inputs)
  if (field) preambleStatements.push(...field.statements)

  // Build output variable names
  const outputs: Record<string, string> = {}
  definition.outputs.forEach((outputPort) => {
    outputs[outputPort.id] = `node_${sanitizedNodeId}_${outputPort.id}`
  })

  // Framework SRT injection + the own-content coordinate (ctx.spatialCoords).
  let spatialTransform: IRSpatialTransform | undefined
  let spatialCoords: string | undefined
  if (definition.spatial && inputs.coords) {
    const spatial = definition.spatial
    // Shared SRT uniform wiring (world one-storage; the view is global — ir/srt.ts).
    const srtUniforms = {
      scaleUniform: spatial.transforms.includes('scale') ? inputs.srt_scale : undefined,
      scaleXUniform: spatial.transforms.includes('scaleXY') ? inputs.srt_scaleX : undefined,
      scaleYUniform: spatial.transforms.includes('scaleXY') ? inputs.srt_scaleY : undefined,
      rotateUniform: spatial.transforms.includes('rotate') ? inputs.srt_rotate : undefined,
      translateXUniform: spatial.transforms.includes('translate') ? inputs.srt_translateX : undefined,
      translateYUniform: spatial.transforms.includes('translate') ? inputs.srt_translateY : undefined,
    }
    collectedStandardUniforms.add('u_anchor')
    if (spatial.transforms.includes('translate')) {
      collectedStandardUniforms.add('u_frame_scale')
      collectedStandardUniforms.add('u_ref_size')
    }

    if (isTextureMode) {
      // EFFECT IN PLACE (SRT design spec): the sample base (`coords`, remapped
      // to screen_uv at ~line 188) is NOT transformed — the source is read in
      // its own frame. SRT drives ONLY the own-content coordinate below (the
      // effect's structure, e.g. warp's noise field). Move the source by
      // putting SRT on the SOURCE node, not here. spatialTransform stays
      // undefined so `coords` is left as the raw screen_uv sample base.
      const ownUvVar = `node_${sanitizedNodeId}_own_uv`
      preambleStatements.push(
        declare(ownUvVar, 'vec2', binary('+',
          binary('/',
            binary('-', fragCoord('yDown'), binary('*', variable('u_resolution'), variable('u_anchor'), 'vec2'), 'vec2'),
            binary('*', variable('u_frame_scale'), variable('u_ref_size'), 'float'), 'vec2'),
          variable('u_anchor'), 'vec2')),
      )
      collectedStandardUniforms.add('u_resolution')
      collectedStandardUniforms.add('u_frame_scale')
      collectedStandardUniforms.add('u_ref_size')
      const ownSrt: IRSpatialTransform = { coordsVar: ownUvVar, outputVar: `srtown_${sanitizedNodeId}`, ...srtUniforms }
      // emitSRT text (single source) in preamble; the WGSL assembler rewrites
      // bare uniform names globally, so raw() here is safe.
      preambleStatements.push(raw(emitSRT(ownSrt, 'glsl').join('\n  '), emitSRT(ownSrt, 'wgsl').join('\n  ')))
      spatialCoords = ownSrt.outputVar
    } else {
      // Single-pass: `coords` IS auto_uv → SRT it; that IS the own content.
      const srtVar = `srt_${sanitizedNodeId}`
      spatialTransform = { coordsVar: inputs.coords, outputVar: srtVar, ...srtUniforms }
      inputs.coords = srtVar
      spatialCoords = srtVar
    }
  }

  // Build IR context
  const irContext: IRContext = {
    nodeId: node.id,
    isPreview,
    inputs,
    outputs,
    params: node.data.params || {},
    textureSamplers: Object.keys(textureSamplers).length > 0 ? textureSamplers : undefined,
    // Always pass the set — nodes REGISTER their samplers into it. Gating on
    // `size > 0` made registration impossible (first image node saw undefined).
    imageSamplers,
    spatialCoords,
    coordsYDown,
    fieldStrength: field?.strength,
  }

  // Call ir() function
  try {
    const irOutput = definition.ir(irContext)

    // Merge standard uniforms from the node
    for (const u of irOutput.standardUniforms) {
      collectedStandardUniforms.add(u)
    }

    // Track image samplers
    if (irContext.imageSamplers) {
      for (const name of irContext.imageSamplers) {
        imageSamplers.add(name)
      }
    }

    // Attach spatial transform if present
    const finalOutput: IRNodeOutput = spatialTransform
      ? { ...irOutput, spatialTransform }
      : irOutput

    return { output: finalOutput, errors, preambleStatements }
  } catch (error) {
    errors.push({
      message: `IR generation failed: ${error instanceof Error ? error.message : String(error)}`,
      nodeId: node.id,
    })
    return { output: null, errors, preambleStatements }
  }
}

// ---------------------------------------------------------------------------
// Input resolution helpers (IR-specific)
// ---------------------------------------------------------------------------

/**
 * Resolve an input port default for IR compilation.
 *
 * auto_uv: In WGSL, @builtin(position).y already goes top-to-bottom,
 * so the y-flip used in GLSL (u_resolution.y - gl_FragCoord.y) is NOT needed.
 * We emit raw GLSL that the assembler will mechanically rewrite:
 * - gl_FragCoord → in.position (assembler rewrite)
 * - vec2 → vec2f (WGSL backend mechanical translation)
 * - u_resolution → uniforms.u_resolution (assembler rewrite)
 */
export function resolveInputDefaultIR(
  inputPort: { id: string; type: string; default?: unknown },
  sanitizedNodeId: string,
  preambleStatements: import('./ir/types').IRStmt[],
  inputs: Record<string, string>,
  uniforms: Set<string>,
): boolean {
  if (inputPort.default === 'auto_uv' && inputPort.type === 'vec2') {
    const autoUvVar = `node_${sanitizedNodeId}_auto_uv`
    // fragCoord('yDown') owns the WebGL↔WebGPU Y-origin difference (GLSL flips
    // gl_FragCoord.y, WGSL's in.position is already y-down) — was hand-written
    // per-backend as a two-arg raw(). Structured IR, byte-identical output.
    preambleStatements.push(
      declare(autoUvVar, 'vec2', binary('+',
        binary('/',
          binary('-', fragCoord('yDown'), binary('*', variable('u_resolution'), variable('u_anchor'), 'vec2'), 'vec2'),
          binary('*', variable('u_frame_scale'), variable('u_ref_size'), 'float'), 'vec2'),
        variable('u_anchor'), 'vec2')),
    )
    uniforms.add('u_resolution')
    uniforms.add('u_anchor')
    uniforms.add('u_frame_scale')
    uniforms.add('u_ref_size')
    inputs[inputPort.id] = autoUvVar
    return true
  }
  if (inputPort.default === 'screen_uv' && inputPort.type === 'vec2') {
    inputs[inputPort.id] = 'in.v_uv'
    return true
  }
  if (inputPort.default === 'auto_fragcoord' && inputPort.type === 'vec2') {
    const autoFcVar = `node_${sanitizedNodeId}_auto_fc`
    // fragCoord('native') — byte-identical to the previous two-arg raw() (GLSL
    // gl_FragCoord.xy, WGSL in.position.xy), now single-source.
    preambleStatements.push(
      declare(autoFcVar, 'vec2', binary('-', fragCoord('native'), binary('*', variable('u_resolution'), variable('u_anchor'), 'vec2'), 'vec2')),
    )
    uniforms.add('u_resolution')
    uniforms.add('u_anchor')
    inputs[inputPort.id] = autoFcVar
    return true
  }
  if (inputPort.default !== undefined) {
    inputs[inputPort.id] = formatDefaultValueIR(inputPort.default, inputPort.type)
    return true
  }
  return false
}

/**
 * Resolve a connectable param fallback for IR compilation.
 */
export function resolveParamFallbackIR(
  param: NodeParameter,
  node: Node<NodeData>,
  sanitizedNodeId: string,
  inputs: Record<string, string>,
  userUniforms: UniformSpec[],
) {
  const paramValue = node.data.params?.[param.id] ?? param.default
  if (param.updateMode === 'uniform') {
    const uName = uniformName(sanitizedNodeId, param.id)
    userUniforms.push({
      name: uName,
      glslType: paramGlslType(param.type),
      value: padColorUniformValue(param.type, paramValue),
      // Authored id, not the expanded sub-pass id: the live-drag fast path
      // (collectCurrentUniformValues) looks this up in the authored store, so a
      // sub-pass uniform must resolve to its authored node or it freezes on drag.
      nodeId: baseNodeId(node.id),
      paramId: param.id,
    })
    inputs[param.id] = uName
  } else {
    inputs[param.id] = formatDefaultValueIR(paramValue, param.type)
  }
}

// ---------------------------------------------------------------------------
// Multi-pass WGSL result (per-pass assembler outputs)
// ---------------------------------------------------------------------------

export interface WGSLPassOutput {
  shaderCode: string
  uniformLayout: import('./ir/wgsl-assembler').UniformBufferLayout
  textureBindings: import('./ir/wgsl-assembler').TextureBinding[]
  inputTextures: Array<{ passIndex: number; samplerName: string }>
  isTimeLive: boolean
  textureFilter?: 'linear' | 'nearest'
  /** Mirrors RenderPass.resolution (glsl-generator.ts) — see there. */
  resolution?: number
  /** Mirrors RenderPass.targetSlot (glsl-generator.ts) — see there. */
  targetSlot?: number
}

export interface WGSLMultiPassOutput {
  passes: WGSLPassOutput[]
  /** Mirrors RenderPlan.slotCount (glsl-generator.ts) — see there. */
  slotCount?: number
}

// ---------------------------------------------------------------------------
// Main compile function
// ---------------------------------------------------------------------------

/**
 * Compile a node graph to WGSL via the IR path.
 *
 * Returns a WGSLMultiPassOutput on success (single-pass has 1 pass), or null if:
 * - Any node lacks an ir() function
 * - Compilation fails
 */
export function compileGraphIR(
  nodes: Node<NodeData>[],
  edges: Edge<EdgeData>[],
): WGSLMultiPassOutput | null {
  try {
    assertSafeGraphIds(nodes, edges) // untrusted ids/handles must not reach shader text
    if (hasCycles(nodes, edges)) return null

    // Must mirror compileGraph: expand multi-pass nodes before anything else, or
    // the two backends would disagree on the pass structure.
    ;({ nodes, edges } = expandMultiPassNodes(nodes, edges))

    const executionOrder = topologicalSort(nodes, edges)
    const nodeMap = new Map(nodes.map((n) => [n.id, n]))

    // Build edge lookup
    const edgesByTarget = new Map<string, Edge<EdgeData>[]>()
    edges.forEach((edge) => {
      if (!edgesByTarget.has(edge.target)) edgesByTarget.set(edge.target, [])
      edgesByTarget.get(edge.target)!.push(edge)
    })

    // Check all nodes have ir() functions
    for (const nodeId of executionOrder) {
      const node = nodeMap.get(nodeId)
      if (!node) continue
      const def = nodeRegistry.get(node.data.type)
      if (!def) return null
      if (!def.ir) return null
    }

    const passPartition = partitionPasses(executionOrder, nodeMap, edgesByTarget)

    if (passPartition === null) {
      // Single-pass fast path
      return compileSinglePassIR(executionOrder, nodeMap, edgesByTarget)
    }

    // Multi-pass compilation
    return compileMultiPassIR(passPartition, nodeMap, edgesByTarget)
  } catch (error) {
    console.error('[Sombra] IR compilation failed:', error)
    return null
  }
}

/**
 * Single-pass IR compilation (no texture boundaries).
 */
function compileSinglePassIR(
  executionOrder: string[],
  nodeMap: Map<string, Node<NodeData>>,
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
): WGSLMultiPassOutput | null {
  const standardUniforms = new Set<string>()
  const userUniforms: UniformSpec[] = []
  const allOutputs: IRNodeOutput[] = []
  const imageSamplers = new Set<string>()

  for (const nodeId of executionOrder) {
    const result = generateNodeIR(
      nodeId, nodeMap, edgesByTarget,
      standardUniforms, userUniforms, imageSamplers,
    )

    if (result.errors.length > 0) return null
    if (!result.output) return null

    if (result.preambleStatements.length > 0) {
      allOutputs.push({
        statements: result.preambleStatements,
        uniforms: [],
        standardUniforms: new Set(),
      })
    }

    allOutputs.push(result.output)
  }

  const assembled = assembleWGSL(
    allOutputs,
    standardUniforms,
    userUniforms.map(u => ({ name: u.name, glslType: u.glslType })),
    [...imageSamplers],
  )

  return {
    passes: [{
      shaderCode: assembled.shaderCode,
      uniformLayout: assembled.uniformLayout,
      textureBindings: assembled.textureBindings,
      inputTextures: [],
      isTimeLive: standardUniforms.has('u_time'),
    }],
  }
}

/**
 * Multi-pass IR compilation — mirrors compileMultiPass() in glsl-generator.ts.
 */
function compileMultiPassIR(
  passPartition: string[][],
  nodeMap: Map<string, Node<NodeData>>,
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
): WGSLMultiPassOutput | null {
  const boundaries = findTextureBoundaries(passPartition, nodeMap, edgesByTarget)
  const passes: WGSLPassOutput[] = []
  const samplerCompiledIndex = new Map<string, number>()

  // nodeId → passIndex lookup
  const nodePassIndex = new Map<string, number>()
  for (let i = 0; i < passPartition.length; i++) {
    for (const id of passPartition[i]) nodePassIndex.set(id, i)
  }

  // Build set of texture boundary target handles for re-emission filtering
  const textureBoundaryKeys = new Set(
    boundaries.map(b => `${b.consumerId}:${b.consumingPortId}`)
  )

  for (let passIdx = 0; passIdx < passPartition.length; passIdx++) {
    const passNodeIds = passPartition[passIdx]
    const isLastPass = passIdx === passPartition.length - 1

    // Resolved once per pass: relay passes below share the primary's geometry,
    // because they render the same fragment into a same-sized target.
    const passResolution = resolvePassResolution(passNodeIds, nodeMap)
    // Each intermediate pass (primary or relay) writes ONE output: resolve its
    // scale from the nodes feeding that output, not the whole depth group.
    const outputResolution = (group: TextureBoundaryEdge[] | undefined) =>
      resolveOutputPassResolution(
        group ? resolveSourceEdge(group[0], edgesByTarget)?.source : undefined,
        passNodeIds, nodeMap, edgesByTarget,
      )

    const standardUniforms = new Set<string>()
    const passUserUniforms: UniformSpec[] = []
    const allOutputs: IRNodeOutput[] = []
    const imageSamplers = new Set<string>()

    // Find cross-pass non-texture dependencies that need re-emission
    const reEmitSet = new Set<string>()
    if (passIdx > 0) {
      const queue: string[] = []

      for (const nodeId of passNodeIds) {
        const incoming = edgesByTarget.get(nodeId) || []
        for (const edge of incoming) {
          const sourcePass = nodePassIndex.get(edge.source)
          if (sourcePass !== undefined && sourcePass < passIdx) {
            if (textureBoundaryKeys.has(`${nodeId}:${edge.targetHandle}`)) continue
            if (!reEmitSet.has(edge.source)) {
              reEmitSet.add(edge.source)
              queue.push(edge.source)
            }
          }
        }
      }

      // Transitively include upstream dependencies
      while (queue.length > 0) {
        const id = queue.pop()!
        const incoming = edgesByTarget.get(id) || []
        for (const edge of incoming) {
          const sourcePass = nodePassIndex.get(edge.source)
          if (sourcePass !== undefined && sourcePass < passIdx && !reEmitSet.has(edge.source)) {
            reEmitSet.add(edge.source)
            queue.push(edge.source)
          }
        }
      }
    }

    // Boundaries consumed by nodes in this pass OR by re-emitted nodes.
    // Re-emitted textureInput nodes need their boundaries so they sample
    // the intermediate texture instead of emitting fallback code.
    const passBoundaries = boundaries.filter(b =>
      passNodeIds.includes(b.consumerId) || reEmitSet.has(b.consumerId)
    )

    // Build inputTextures map — use relay compiled index if available
    const inputTextures: Array<{ passIndex: number; samplerName: string }> = []
    const passInputSamplers: string[] = []
    for (const b of passBoundaries) {
      const compiledIdx = samplerCompiledIndex.get(b.samplerName) ?? b.sourcePassIndex
      inputTextures.push({ passIndex: compiledIdx, samplerName: b.samplerName })
      passInputSamplers.push(b.samplerName)
    }

    // Combine re-emitted nodes (in execution order) with pass nodes
    const reEmitNodes = passPartition
      .slice(0, passIdx)
      .flat()
      .filter(id => reEmitSet.has(id))
    const combinedNodeIds = [...reEmitNodes, ...passNodeIds]

    // Generate IR for each node in this pass. `segments` mirrors allOutputs
    // entry-for-entry (one node can push a preamble entry AND a main output
    // entry) so relay passes below can prune by node without drifting from
    // what actually got pushed. Each segment also carries the image samplers
    // that node's own generateNodeIR call added, so relay passes can prune
    // image-sampler declarations the same way.
    const segments: Array<{ nodeId: string; output: IRNodeOutput; imageSamplers: string[] }> = []
    for (const nodeId of combinedNodeIds) {
      const nodeImageSamplers = new Set<string>()
      const result = generateNodeIR(
        nodeId, nodeMap, edgesByTarget,
        standardUniforms, passUserUniforms, nodeImageSamplers,
        passBoundaries,
      )

      if (result.errors.length > 0) return null
      if (!result.output) return null

      for (const name of nodeImageSamplers) imageSamplers.add(name)
      const nodeImageSamplerList = [...nodeImageSamplers]

      if (result.preambleStatements.length > 0) {
        const preambleOutput: IRNodeOutput = {
          statements: result.preambleStatements,
          uniforms: [],
          standardUniforms: new Set(),
        }
        allOutputs.push(preambleOutput)
        segments.push({ nodeId, output: preambleOutput, imageSamplers: nodeImageSamplerList })
      }

      allOutputs.push(result.output)
      segments.push({ nodeId, output: result.output, imageSamplers: nodeImageSamplerList })
    }

    // Intermediate passes: fragColor + relay passes for multi-output conflicts
    if (!isLastPass) {
      const outBounds = boundaries.filter(b => b.sourcePassIndex === passIdx)
      const groups = groupBoundariesBySourceOutput(outBounds, edgesByTarget)

      // Save body BEFORE appending any fragColor
      const bodyOutputs = [...allOutputs]

      const resolveGroup = (group: TextureBoundaryEdge[]) => {
        const edge = resolveSourceEdge(group[0], edgesByTarget)
        if (!edge) return null
        const srcDef = nodeMap.get(edge.source) ? nodeRegistry.get(nodeMap.get(edge.source)!.data.type) : undefined
        const srcPort = srcDef?.outputs.find(p => p.id === edge.sourceHandle)
        if (!srcPort) return null
        const srcVar = `node_${edge.source.replace(/-/g, '_')}_${edge.sourceHandle}`
        return {
          fragOutput: { statements: [raw(outputTypeToFragColor(srcVar, srcPort.type))], uniforms: [], standardUniforms: new Set() } as IRNodeOutput,
          textureFilter: srcDef?.textureFilter as 'linear' | 'nearest' | undefined,
        }
      }

      // Every intermediate pass — primary or relay — computes ONE source
      // output, so it needs only the nodes feeding that output — mirrors the
      // same prune in glsl-generator.ts. Falls back to the full body when the
      // edge can't be resolved or the walk comes back empty, to always fall
      // back toward correctness.
      const pruneTo = (group: TextureBoundaryEdge[] | undefined) => {
        const edge = group ? resolveSourceEdge(group[0], edgesByTarget) : undefined
        const needed = edge
          ? nodesFeeding(edge.source, edgesByTarget, new Set(combinedNodeIds))
          : null
        if (needed === null || needed.size === 0) {
          return {
            body: bodyOutputs, inputSamplers: passInputSamplers, inputTextures,
            imageSamplers: [...imageSamplers],
          }
        }
        // Declarations must track the pruned body: a pass that no longer
        // statically uses a boundary/image sampler must not declare it, or
        // WebGPU's auto bind-group-layout omits the binding while the
        // renderer still tries to fill it — silent black output.
        const kept = passBoundaries.filter((b) => needed.has(b.consumerId))
        return {
          body: segments.filter((s) => needed.has(s.nodeId)).map((s) => s.output),
          inputSamplers: kept.map((b) => b.samplerName),
          inputTextures: kept.map((b) => ({
            passIndex: samplerCompiledIndex.get(b.samplerName) ?? b.sourcePassIndex,
            samplerName: b.samplerName,
          })),
          imageSamplers: [...new Set(segments.filter((s) => needed.has(s.nodeId)).flatMap((s) => s.imageSamplers))],
        }
      }

      // --- Primary pass (first group), then relay passes (remaining groups) ---
      for (let g = 0; g < Math.max(groups.length, 1); g++) {
        const group = groups[g] as TextureBoundaryEdge[] | undefined
        const resolved = group ? resolveGroup(group) : null
        if (g > 0 && !resolved) continue
        const out = pruneTo(group)
        const outputs = resolved ? [...out.body, resolved.fragOutput] : out.body
        const assembled = assembleWGSL(
          outputs, standardUniforms,
          passUserUniforms.map(u => ({ name: u.name, glslType: u.glslType })),
          out.imageSamplers, out.inputSamplers,
        )
        const idx = passes.length
        if (group) for (const b of group) samplerCompiledIndex.set(b.samplerName, idx)
        passes.push({
          shaderCode: assembled.shaderCode, uniformLayout: assembled.uniformLayout,
          textureBindings: assembled.textureBindings, inputTextures: out.inputTextures,
          isTimeLive: standardUniforms.has('u_time'), textureFilter: resolved?.textureFilter,
          resolution: outputResolution(group),
        })
      }
    } else {
      // Last pass: no relay needed
      const assembled = assembleWGSL(
        allOutputs, standardUniforms,
        passUserUniforms.map(u => ({ name: u.name, glslType: u.glslType })),
        [...imageSamplers], passInputSamplers,
      )
      passes.push({
        shaderCode: assembled.shaderCode, uniformLayout: assembled.uniformLayout,
        textureBindings: assembled.textureBindings, inputTextures,
        isTimeLive: standardUniforms.has('u_time'),
        resolution: passResolution,
      })
    }
  }

  // Same permutation as glsl-generator.ts, on the finished array (relays
  // included), before slot assignment — the two must order identically.
  const ordered = orderPassesByConsumer(
    passes,
    (p) => p.inputTextures.map((t) => t.passIndex),
    (p, oldToNew) => ({
      ...p,
      inputTextures: p.inputTextures.map((t) => ({ ...t, passIndex: oldToNew[t.passIndex] })),
    }),
  )

  const liveness: PassLiveness[] = ordered.map((p, index) => ({
    index,
    readsPassIndices: p.inputTextures.map((t) => t.passIndex),
    sizeKey: `${p.resolution ?? 1}`,
  }))
  const { slotOfPass, slotCount } = assignTextureSlots(liveness)
  ordered.forEach((p, index) => { p.targetSlot = slotOfPass[index] })

  return { passes: ordered, slotCount }
}

/**
 * The `plan.wgsl` half of a RenderPlan, built from an IR compile result.
 *
 * Every caller that wants WebGPU has to graft the IR output onto the GLSL
 * `RenderPlan` by hand — `compileGraph()` never populates `plan.wgsl`. Written
 * out inline, that is `{ passes: ir.passes }`, which silently drops
 * `slotCount`: the WebGPU renderer then allocates one texture per pass and
 * counts passes against its cap, while rendering stays correct because each
 * pass's own `targetSlot` rides inside the pass object. An optimisation that is
 * simply OFF everywhere, with nothing red. That drop happened at three separate
 * boundaries on one branch, so the shape is built in one place now.
 *
 * `slotCount` falls back to the highest `targetSlot` in the set plus one. Slots
 * are numbered from 0 with no gaps, so that equals the real count; it lets a
 * caller holding passes from the SUBGRAPH compiler (which assigns per-pass
 * slots but reports no total) pass a true count rather than nothing. Undefined
 * when no pass carries a slot at all, which leaves the renderer's own
 * one-per-pass fallback in charge rather than claiming zero.
 */
export function toPlanWgsl(
  ir: { passes: WGSLPassOutput[]; slotCount?: number },
): { passes: WGSLPassOutput[]; slotCount?: number } {
  if (ir.slotCount !== undefined) return { passes: ir.passes, slotCount: ir.slotCount }
  let maxSlot = -1
  for (const p of ir.passes) {
    if (p.targetSlot !== undefined && p.targetSlot > maxSlot) maxSlot = p.targetSlot
  }
  return maxSlot < 0 ? { passes: ir.passes } : { passes: ir.passes, slotCount: maxSlot + 1 }
}
