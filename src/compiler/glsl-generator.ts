/**
 * GLSL code generator - compiles node graph to shader code
 *
 * Phase 6: Produces a RenderPlan (array of render passes) instead of a
 * single shader. Single-pass graphs compile to a plan with one pass
 * (zero overhead — [P1]). Multi-pass graphs are created when textureInput
 * ports are wired, auto-inserting pass boundaries.
 */

import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData, GLSLContext, PortType, UniformSpec } from '../nodes/types'
import { nodeRegistry } from '../nodes/registry'
import { resolveParams } from '../nodes/resolve-dynamic'
import { topologicalSort, hasCycles } from './topological-sort'
import { coerceType } from '../nodes/type-coercion'
import { applyField } from '../nodes/field/field-input'
import { expandMultiPassNodes, baseNodeId } from './expand-passes'
import { resolvePassResolution, resolveOutputPassResolution } from './pass-resolution'
import { emitSRT } from './ir/srt'
import { lowerStmtToGLSL } from './ir/glsl-backend'
import type { IRSpatialTransform } from './ir/types'
import { nodesFeeding } from './reachability'
import { assignTextureSlots, type PassLiveness } from './texture-slots'
import { orderPassesByConsumer } from './pass-order'
import { assertSafeGraphIds } from '../utils/node-id'

export function uniformName(sanitizedNodeId: string, paramId: string): string {
  return `u_${sanitizedNodeId}_${paramId}`
}

export function paramGlslType(paramType: string): 'float' | 'vec2' | 'vec3' | 'vec4' {
  if (paramType === 'vec2') return 'vec2'
  if (paramType === 'vec3') return 'vec3'
  if (paramType === 'color' || paramType === 'vec4') return 'vec4'
  return 'float'
}

/**
 * `color` params upload as a vec4 uniform ([P: paramGlslType]). Legacy saved
 * values (and defaults) may still be 3-tuples — pad to 4 with a=1.0 so we
 * never upload a truncated/garbage 4th component.
 */
export function padColorUniformValue(paramType: string, value: unknown): number | number[] {
  if (paramType === 'color' && Array.isArray(value)) {
    // Always emit exactly 4 components. Legacy saves are 3-tuples; a value
    // shorter than 4 (e.g. a 2-tuple from an earlier corruption) would upload
    // a truncated/garbage vec4 uniform and break the render — pad defensively.
    const v = value as number[]
    return [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 1]
  }
  return value as number | number[]
}

// ---------------------------------------------------------------------------
// Multi-pass types
// ---------------------------------------------------------------------------

/**
 * A single render pass in a multi-pass pipeline.
 */
export interface RenderPass {
  index: number
  fragmentShader: string
  vertexShader: string
  userUniforms: UniformSpec[]
  /** samplerName → source pass index. Empty for the first pass. */
  inputTextures: Record<string, number>
  isTimeLive: boolean
  /** Texture filtering hint for this pass's output FBO. */
  textureFilter?: 'linear' | 'nearest'
  /**
   * Target size for this pass's render target, as a fraction of canvas size.
   * Absent means 1.0. Above 1.0 supersamples. Honoured by all four renderers via
   * `passTargetSize()` in src/renderer/pass-size.ts, which also scales `u_dpr` —
   * that is what keeps `auto_uv` and anchor pinning invariant.
   */
  resolution?: number
  /**
   * Physical intermediate this pass renders into, or -1 for the final pass,
   * which targets the canvas. Renderers must index buffers by THIS, not by
   * pass index — see src/compiler/texture-slots.ts.
   */
  targetSlot?: number
}

/**
 * Complete render plan produced by the compiler.
 * Single-pass graphs have exactly one pass. Multi-pass graphs have 2+.
 */
export interface RenderPlan {
  success: boolean
  passes: RenderPass[]
  errors: Array<{ message: string; nodeId?: string }>
  isTimeLiveAtOutput: boolean
  qualityTier: string
  /** Count of physical intermediate textures needed — see RenderPass.targetSlot. */
  slotCount?: number
  // Backward compat — final pass's shaders:
  vertexShader: string
  fragmentShader: string
  userUniforms: UniformSpec[]
  // WebGPU/WGSL data (optional — present when IR path is active)
  /** Set when the IR/WGSL path was requested but failed while GLSL succeeded. */
  wgslError?: string
  wgsl?: {
    /** Mirrors RenderPlan.slotCount above, computed from the WGSL pass set
     *  (which can differ in structure from the GLSL passes above) — see
     *  RenderPass.targetSlot. */
    slotCount?: number
    passes: Array<{
      shaderCode: string
      uniformLayout: import('./ir/wgsl-assembler').UniformBufferLayout
      textureBindings: import('./ir/wgsl-assembler').TextureBinding[]
      /** Which previous pass textures this pass samples. */
      inputTextures: Array<{ passIndex: number; samplerName: string }>
      isTimeLive: boolean
      textureFilter?: 'linear' | 'nearest'
      /** Mirrors RenderPass.resolution — see there. */
      resolution?: number
      /** Mirrors RenderPass.targetSlot — see there. */
      targetSlot?: number
    }>
  }
}

/** @deprecated Use RenderPlan instead */
export type CompilationResult = RenderPlan

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Standard vertex shader (passthrough with UV)
 */
export const VERTEX_SHADER = `#version 300 es
precision highp float;

in vec2 a_position;
out vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`

// ---------------------------------------------------------------------------
// Pass partitioning
// ---------------------------------------------------------------------------

/**
 * Compute per-node pass depth based on textureInput boundaries.
 * Returns null if the graph is single-pass (no wired textureInputs).
 *
 * Algorithm: each node's depth = max over all inputs of:
 *   - textureInput wired → sourceDepth + 1
 *   - normal input wired → sourceDepth
 *
 * [P1] Returns null (single-pass fast path) when no textureInput is wired.
 * [P11] Only textureInput ports trigger boundaries — consecutive non-spatial
 * nodes naturally merge into one pass.
 */
export function partitionPasses(
  executionOrder: string[],
  nodeMap: Map<string, Node<NodeData>>,
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
): string[][] | null {
  // Quick check: any wired textureInput?
  let hasTextureBoundary = false
  for (const nodeId of executionOrder) {
    const node = nodeMap.get(nodeId)
    if (!node) continue
    const def = nodeRegistry.get(node.data.type)
    if (!def) continue
    const incoming = edgesByTarget.get(nodeId) || []
    // Dynamic ports count: a node whose texture inputs come from dynamicInputs
    // must still trip the multi-pass path. The depth loop below already resolves
    // them; this check has to agree or the graph collapses to a single pass.
    const quickInputs = def.dynamicInputs
      ? def.dynamicInputs(node.data.params || {})
      : def.inputs
    for (const input of quickInputs) {
      if (input.textureInput && incoming.some(e => e.targetHandle === input.id)) {
        hasTextureBoundary = true
        break
      }
    }
    if (hasTextureBoundary) break
  }

  if (!hasTextureBoundary) return null

  // Compute depth per node
  const depth = new Map<string, number>()
  for (const id of executionOrder) depth.set(id, 0)

  for (const nodeId of executionOrder) {
    const node = nodeMap.get(nodeId)
    if (!node) continue
    const def = nodeRegistry.get(node.data.type)
    if (!def) continue
    const incoming = edgesByTarget.get(nodeId) || []

    let maxDepth = 0

    const resolvedInputs = def.dynamicInputs
      ? def.dynamicInputs(node.data.params || {})
      : def.inputs

    for (const input of resolvedInputs) {
      const edge = incoming.find(e => e.targetHandle === input.id)
      if (!edge) continue
      const sourceDepth = depth.get(edge.source) ?? 0
      if (input.textureInput) {
        maxDepth = Math.max(maxDepth, sourceDepth + 1)
      } else {
        maxDepth = Math.max(maxDepth, sourceDepth)
      }
    }

    // Connectable params are same-pass (not texture inputs)
    // Dynamic params can be connectable too, and a connectable param feeding
    // this node contributes to its pass depth. Missing them here schedules the
    // node into the wrong pass.
    for (const param of resolveParams(def, node.data.params)) {
      if (!param.connectable) continue
      const edge = incoming.find(e => e.targetHandle === param.id)
      if (!edge) continue
      maxDepth = Math.max(maxDepth, depth.get(edge.source) ?? 0)
    }

    depth.set(nodeId, maxDepth)
  }

  // Group by depth, preserving execution order within each group
  const maxDepth = Math.max(...depth.values())
  const passes: string[][] = []
  for (let d = 0; d <= maxDepth; d++) {
    const passNodes = executionOrder.filter(id => depth.get(id) === d)
    if (passNodes.length > 0) passes.push(passNodes)
  }

  return passes
}

// ---------------------------------------------------------------------------
// Texture boundary info (used by multi-pass codegen)
// ---------------------------------------------------------------------------

export interface TextureBoundaryEdge {
  consumerId: string
  consumingPortId: string
  sourcePassIndex: number
  samplerName: string
}

/**
 * Find all texture boundary edges in a partitioned graph.
 */
export function findTextureBoundaries(
  passes: string[][],
  nodeMap: Map<string, Node<NodeData>>,
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
): TextureBoundaryEdge[] {
  const boundaries: TextureBoundaryEdge[] = []

  // nodeId → passIndex lookup
  const nodePassIndex = new Map<string, number>()
  for (let i = 0; i < passes.length; i++) {
    for (const nodeId of passes[i]) nodePassIndex.set(nodeId, i)
  }

  let samplerCounter = 0
  for (let passIdx = 1; passIdx < passes.length; passIdx++) {
    for (const nodeId of passes[passIdx]) {
      const node = nodeMap.get(nodeId)
      if (!node) continue
      const def = nodeRegistry.get(node.data.type)
      if (!def) continue
      const incoming = edgesByTarget.get(nodeId) || []

      // Same resolution as partitionPasses: a dynamically-declared texture port
      // needs its own boundary and sampler, or it silently falls back to the
      // port default while its upstream branch still renders to nothing.
      const boundaryInputs = def.dynamicInputs
        ? def.dynamicInputs(node.data.params || {})
        : def.inputs

      for (const input of boundaryInputs) {
        if (!input.textureInput) continue
        const edge = incoming.find(e => e.targetHandle === input.id)
        if (!edge) continue
        const sourcePass = nodePassIndex.get(edge.source)
        if (sourcePass === undefined || sourcePass >= passIdx) continue

        boundaries.push({
          consumerId: nodeId,
          consumingPortId: input.id,
          sourcePassIndex: sourcePass,
          samplerName: `u_pass${samplerCounter}_tex`,
        })
        samplerCounter++
      }
    }
  }

  return boundaries
}

/** Resolve the actual source edge feeding a texture boundary. */
export function resolveSourceEdge(
  boundary: TextureBoundaryEdge,
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
): Edge<EdgeData> | undefined {
  const incoming = edgesByTarget.get(boundary.consumerId) || []
  return incoming.find(e => e.targetHandle === boundary.consumingPortId)
}

/** Group boundaries by their source output (nodeId:handleId). */
export function groupBoundariesBySourceOutput(
  bounds: TextureBoundaryEdge[],
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
): TextureBoundaryEdge[][] {
  const groups = new Map<string, TextureBoundaryEdge[]>()
  for (const b of bounds) {
    const edge = resolveSourceEdge(b, edgesByTarget)
    const key = edge ? `${edge.source}:${edge.sourceHandle}` : b.samplerName
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(b)
  }
  return [...groups.values()]
}

// ---------------------------------------------------------------------------
// Error plan helper
// ---------------------------------------------------------------------------

function errorPlan(errors: Array<{ message: string; nodeId?: string }>): RenderPlan {
  return {
    success: false,
    passes: [],
    errors,
    isTimeLiveAtOutput: false,
    qualityTier: 'adaptive',
    vertexShader: '',
    fragmentShader: '',
    userUniforms: [],
  }
}

// ---------------------------------------------------------------------------
// Input resolution helpers
// ---------------------------------------------------------------------------

/**
 * Resolve an input port to its default value (auto_uv, auto_fragcoord, or literal).
 * Returns true if a default was found, false if the port has no default.
 */
function resolveInputDefault(
  inputPort: { id: string; type: string; default?: unknown },
  sanitizedNodeId: string,
  preambleLines: string[],
  inputs: Record<string, string>,
  uniforms: Set<string>,
): boolean {
  if (inputPort.default === 'auto_uv' && inputPort.type === 'vec2') {
    const autoUvVar = `node_${sanitizedNodeId}_auto_uv`
    preambleLines.push(`vec2 ${autoUvVar} = (vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y) - u_resolution * u_anchor) / (u_frame_scale * u_ref_size) + u_anchor;`)
    uniforms.add('u_resolution')
    uniforms.add('u_anchor')
    uniforms.add('u_frame_scale')
    uniforms.add('u_ref_size')
    inputs[inputPort.id] = autoUvVar
    return true
  }
  if (inputPort.default === 'screen_uv' && inputPort.type === 'vec2') {
    inputs[inputPort.id] = 'v_uv'
    return true
  }
  if (inputPort.default === 'auto_fragcoord' && inputPort.type === 'vec2') {
    const autoFcVar = `node_${sanitizedNodeId}_auto_fc`
    preambleLines.push(`vec2 ${autoFcVar} = gl_FragCoord.xy - u_resolution * u_anchor;`)
    uniforms.add('u_resolution')
    uniforms.add('u_anchor')
    inputs[inputPort.id] = autoFcVar
    return true
  }
  if (inputPort.default !== undefined) {
    inputs[inputPort.id] = formatDefaultValue(inputPort.default, inputPort.type)
    return true
  }
  return false
}

/**
 * Resolve a connectable param that isn't wired — use param value or uniform.
 */
function resolveParamFallback(
  param: import('../nodes/types').NodeParameter,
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
      // Authored id, not the expanded sub-pass id — the live-drag fast path
      // resolves uniform values through the authored store (see ir-compiler).
      nodeId: baseNodeId(node.id),
      paramId: param.id,
    })
    inputs[param.id] = uName
  } else {
    inputs[param.id] = formatDefaultValue(paramValue, param.type)
  }
}

// ---------------------------------------------------------------------------
// Per-node codegen
// ---------------------------------------------------------------------------

interface NodeCodegenResult {
  glslLines: string[]
  errors: Array<{ message: string; nodeId?: string }>
}

/**
 * Generate GLSL for a single node, resolving inputs from edges or defaults.
 * Shared between single-pass and multi-pass compilation.
 */
export function generateNodeGlsl(
  nodeId: string,
  nodeMap: Map<string, Node<NodeData>>,
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
  uniforms: Set<string>,
  functions: string[],
  functionRegistry: Map<string, string>,
  userUniforms: UniformSpec[],
  textureBoundaries?: TextureBoundaryEdge[],
  imageSamplers?: Set<string>,
  isPreview = false,
): NodeCodegenResult {
  const errors: Array<{ message: string; nodeId?: string }> = []
  const glslLines: string[] = []

  const node = nodeMap.get(nodeId)
  if (!node) return { glslLines, errors }

  const definition = nodeRegistry.get(node.data.type)
  if (!definition) {
    errors.push({ message: `Unknown node type: ${node.data.type}`, nodeId: node.id })
    return { glslLines, errors }
  }

  const inputs: Record<string, string> = {}
  const incomingEdges = edgesByTarget.get(nodeId) || []
  const sanitizedNodeId = nodeId.replace(/-/g, '_')
  const preambleLines: string[] = []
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
        (p) => p.id === edge.sourceHandle
      )
      if (sourcePort) {
        const sourceVarName = `node_${edge.source.replace(/-/g, '_')}_${edge.sourceHandle}`
        if (inputPort.isField) fieldSource = { name: sourceVarName, type: sourcePort.type }
        if (sourcePort.type !== inputPort.type) {
          inputs[inputPort.id] = coerceType(sourceVarName, sourcePort.type, inputPort.type)
        } else {
          inputs[inputPort.id] = sourceVarName
        }
      } else {
        // Edge references a nonexistent source node/port (stale or
        // programmatically-created handle) — without this fallback the node's
        // template stringifies `undefined` into the shader and the compile
        // still reports success.
        resolveInputDefault(inputPort, sanitizedNodeId, preambleLines, inputs, uniforms)
        errors.push({
          message: `Invalid connection into "${inputPort.label}" on ${definition.label}: source port "${edge.sourceHandle}" not found`,
          nodeId: node.id,
        })
      }
    } else {
      // In texture mode, use gl_FragCoord.xy/viewport (screen space 0-1) instead of auto_uv
      // so texture sampling stays within FBO bounds — no wrapping, no seam.
      // Uses FragCoord not v_uv because on WGSL in.position.y=0 at top matches
      // WebGPU texture convention, while v_uv.y=0 at bottom does not.
      if (isTextureMode && inputPort.default === 'auto_uv' && inputPort.type === 'vec2') {
        const screenUvVar = `node_${sanitizedNodeId}_screen_uv`
        uniforms.add('u_viewport')
        preambleLines.push(`vec2 ${screenUvVar} = gl_FragCoord.xy / u_viewport;`)
        inputs[inputPort.id] = screenUvVar
        // Same as ir-compiler: the y-down view of the native screen UV, for exported coordinates.
        if (inputPort.id === 'coords' && definition.outputs.some((o) => o.type === 'vec2')) {
          coordsYDown = `${screenUvVar}_ydown`
          preambleLines.push(`vec2 ${coordsYDown} = vec2(${screenUvVar}.x, 1.0 - ${screenUvVar}.y);`)
        }
      } else if (!resolveInputDefault(inputPort, sanitizedNodeId, preambleLines, inputs, uniforms)) {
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
        (p) => p.id === edge.sourceHandle
      )
      if (sourcePort) {
        const sourceVarName = `node_${edge.source.replace(/-/g, '_')}_${edge.sourceHandle}`
        if (sourcePort.type !== param.type) {
          inputs[param.id] = coerceType(
            sourceVarName,
            sourcePort.type,
            param.type as import('../nodes/types').PortType
          )
        } else {
          inputs[param.id] = sourceVarName
        }
      } else {
        // Invalid edge (see input resolution above) — fall back and report
        resolveParamFallback(param, node, sanitizedNodeId, inputs, userUniforms)
        errors.push({
          message: `Invalid connection into "${param.label}" on ${definition.label}: source port "${edge.sourceHandle}" not found`,
          nodeId: node.id,
        })
      }
    } else {
      resolveParamFallback(param, node, sanitizedNodeId, inputs, userUniforms)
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
      nodeId: baseNodeId(node.id), // authored id — see resolveParamFallback
      paramId: param.id,
    })
    inputs[param.id] = uName
  }

  const field = fieldSource && applyField(sanitizedNodeId, resolveParams(definition, node.data.params), fieldSource, inputs)
  if (field) preambleLines.push(...field.statements.map((s) => lowerStmtToGLSL(s, '')))

  // Framework SRT injection + own-content coordinate (see ir-compiler for the
  // full rationale — the two paths mirror each other).
  let spatialCoords: string | undefined
  if (definition.spatial && inputs.coords) {
    const spatial = definition.spatial
    const hasScaleXY = spatial.transforms.includes('scaleXY')
    const hasTranslate = spatial.transforms.includes('translate')

    uniforms.add('u_anchor')
    if (hasTranslate) { uniforms.add('u_frame_scale'); uniforms.add('u_ref_size') }

    // Shared SRT uniform wiring. Single source: op order lives in ir/srt.ts.
    const srtUniforms = {
      scaleUniform: spatial.transforms.includes('scale') ? inputs.srt_scale : undefined,
      scaleXUniform: hasScaleXY ? inputs.srt_scaleX : undefined,
      scaleYUniform: hasScaleXY ? inputs.srt_scaleY : undefined,
      rotateUniform: spatial.transforms.includes('rotate') ? inputs.srt_rotate : undefined,
      translateXUniform: hasTranslate ? inputs.srt_translateX : undefined,
      translateYUniform: hasTranslate ? inputs.srt_translateY : undefined,
    }

    if (isTextureMode) {
      // EFFECT IN PLACE: the sample base (`coords` = screen_uv) is NOT SRT'd —
      // the source is read in its own frame; SRT drives only the own-content
      // coordinate (the effect's structure). See ir-compiler + SRT spec.
      const ownUvVar = `node_${sanitizedNodeId}_own_uv`
      uniforms.add('u_resolution'); uniforms.add('u_frame_scale'); uniforms.add('u_ref_size')
      preambleLines.push(`vec2 ${ownUvVar} = (vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y) - u_resolution * u_anchor) / (u_frame_scale * u_ref_size) + u_anchor;`)
      const ownSrt: IRSpatialTransform = { coordsVar: ownUvVar, outputVar: `srtown_${sanitizedNodeId}`, ...srtUniforms }
      preambleLines.push(...emitSRT(ownSrt, 'glsl'))
      spatialCoords = ownSrt.outputVar
    } else {
      // Single-pass: `coords` IS auto_uv → SRT it; that IS the own content.
      const srtVar = `srt_${sanitizedNodeId}`
      const srt: IRSpatialTransform = { coordsVar: inputs.coords, outputVar: srtVar, ...srtUniforms }
      preambleLines.push(...emitSRT(srt, 'glsl'))
      inputs.coords = srtVar
      spatialCoords = srtVar
    }
  }

  // Build output variable names
  const outputs: Record<string, string> = {}
  definition.outputs.forEach((outputPort) => {
    outputs[outputPort.id] = `node_${sanitizedNodeId}_${outputPort.id}`
  })

  // Generate GLSL
  const context: GLSLContext = {
    nodeId: node.id,
    inputs,
    outputs,
    params: node.data.params || {},
    uniforms,
    functions,
    functionRegistry,
    textureSamplers: Object.keys(textureSamplers).length > 0 ? textureSamplers : undefined,
    imageSamplers,
    spatialCoords,
    coordsYDown,
    fieldStrength: field?.strength,
    isPreview,
  }

  try {
    const glsl = definition.glsl(context)
    glslLines.push(`  // ${definition.label} (${node.id})`)
    for (const line of preambleLines) {
      glslLines.push(`  ${line}`)
    }
    glslLines.push(`  ${glsl}`)
  } catch (error) {
    errors.push({
      message: `GLSL generation failed: ${error instanceof Error ? error.message : String(error)}`,
      nodeId: node.id,
    })
  }

  return { glslLines, errors }
}

// ---------------------------------------------------------------------------
// Main compile function
// ---------------------------------------------------------------------------

/**
 * Compile node graph to a RenderPlan (array of render passes).
 * Single-pass graphs produce a plan with one pass ([P1] zero overhead).
 */
export function compileGraph(
  nodes: Node<NodeData>[],
  edges: Edge<EdgeData>[]
): RenderPlan {
  try {
    assertSafeGraphIds(nodes, edges) // untrusted ids/handles must not reach shader text
    if (hasCycles(nodes, edges)) {
      return errorPlan([{ message: 'Graph contains cycles. Remove circular dependencies.' }])
    }

    // Effects needing more than one pass (separable blur) are expanded into a
    // chain of virtual nodes first, so everything below sees an ordinary graph.
    ;({ nodes, edges } = expandMultiPassNodes(nodes, edges))

    const executionOrder = topologicalSort(nodes, edges)
    const nodeMap = new Map(nodes.map((n) => [n.id, n]))

    // Build edge lookup
    const edgesByTarget = new Map<string, Edge<EdgeData>[]>()
    edges.forEach((edge) => {
      if (!edgesByTarget.has(edge.target)) edgesByTarget.set(edge.target, [])
      edgesByTarget.get(edge.target)!.push(edge)
    })

    // [P1] Try to partition into passes — returns null for single-pass graphs
    const passPartition = partitionPasses(executionOrder, nodeMap, edgesByTarget)

    if (!passPartition) {
      return compileSinglePass(executionOrder, nodeMap, edgesByTarget, nodes)
    }

    return compileMultiPass(passPartition, nodeMap, edgesByTarget, nodes)
  } catch (error) {
    return errorPlan([{
      message: `Compilation failed: ${error instanceof Error ? error.message : String(error)}`,
    }])
  }
}

// ---------------------------------------------------------------------------
// Single-pass compilation — [P1] zero overhead for non-multi-pass graphs
// ---------------------------------------------------------------------------

function compileSinglePass(
  executionOrder: string[],
  nodeMap: Map<string, Node<NodeData>>,
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
  nodes: Node<NodeData>[],
): RenderPlan {
  const errors: Array<{ message: string; nodeId?: string }> = []
  const uniforms = new Set<string>()
  const functions: string[] = []
  const functionRegistry = new Map<string, string>()
  const userUniforms: UniformSpec[] = []
  const allGlslLines: string[] = []
  const imageSamplers = new Set<string>()

  for (const nodeId of executionOrder) {
    const result = generateNodeGlsl(
      nodeId, nodeMap, edgesByTarget,
      uniforms, functions, functionRegistry, userUniforms,
      undefined, imageSamplers,
    )
    allGlslLines.push(...result.glslLines)
    errors.push(...result.errors)
  }

  if (errors.length > 0) return errorPlan(errors)

  const fragmentShader = assembleFragmentShader(
    uniforms, functions, functionRegistry, allGlslLines, userUniforms,
    undefined, imageSamplers,
  )

  const outputNode = nodes.find((n) => n.data.type === 'fragment_output')
  const qualityTier = (outputNode?.data.params?.quality as string) ?? 'adaptive'
  const isTimeLive = uniforms.has('u_time')

  const pass: RenderPass = {
    index: 0,
    fragmentShader,
    vertexShader: VERTEX_SHADER,
    userUniforms,
    inputTextures: {},
    isTimeLive,
  }

  return {
    success: true,
    passes: [pass],
    errors: [],
    isTimeLiveAtOutput: isTimeLive,
    qualityTier,
    vertexShader: VERTEX_SHADER,
    fragmentShader,
    userUniforms,
  }
}

// ---------------------------------------------------------------------------
// Multi-pass compilation
// ---------------------------------------------------------------------------

function compileMultiPass(
  passPartition: string[][],
  nodeMap: Map<string, Node<NodeData>>,
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
  nodes: Node<NodeData>[],
): RenderPlan {
  const boundaries = findTextureBoundaries(passPartition, nodeMap, edgesByTarget)
  const passes: RenderPass[] = []
  const allUserUniforms: UniformSpec[] = []

  // nodeId → passIndex lookup
  const nodePassIndex = new Map<string, number>()
  for (let i = 0; i < passPartition.length; i++) {
    for (const id of passPartition[i]) nodePassIndex.set(id, i)
  }

  // Build set of texture boundary target handles so we can skip them
  const textureBoundaryKeys = new Set(
    boundaries.map(b => `${b.consumerId}:${b.consumingPortId}`)
  )

  // Track samplerName → compiled pass array index for relay resolution
  const samplerCompiledIndex = new Map<string, number>()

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

    const uniforms = new Set<string>()
    const functions: string[] = []
    const functionRegistry = new Map<string, string>()
    const passUserUniforms: UniformSpec[] = []
    const glslLines: string[] = []
    // Mirrors allOutputs/imageSamplers entry-for-entry so relay passes below
    // can prune image samplers by node without drifting from what actually
    // got emitted for that node.
    const segments: Array<{ nodeId: string; lines: string[]; imageSamplers: string[] }> = []
    const passImageSamplers = new Set<string>()

    // Find cross-pass non-texture dependencies: nodes from earlier passes
    // that are referenced by nodes in this pass via non-texture edges.
    // These must be re-emitted in this pass's shader.
    const reEmitSet = new Set<string>()
    if (passIdx > 0) {
      const queue: string[] = []

      // Seed: find all non-texture edges from this pass to earlier passes
      for (const nodeId of passNodeIds) {
        const incoming = edgesByTarget.get(nodeId) || []
        for (const edge of incoming) {
          const sourcePass = nodePassIndex.get(edge.source)
          if (sourcePass !== undefined && sourcePass < passIdx) {
            // Skip texture boundary edges — those are handled via FBO sampling
            if (textureBoundaryKeys.has(`${nodeId}:${edge.targetHandle}`)) continue
            if (!reEmitSet.has(edge.source)) {
              reEmitSet.add(edge.source)
              queue.push(edge.source)
            }
          }
        }
      }

      // Transitively include all upstream dependencies of re-emitted nodes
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
    const samplerNames = passBoundaries.map(b => b.samplerName)

    // Build inputTextures map — use relay compiled index if available
    const inputTextures: Record<string, number> = {}
    for (const b of passBoundaries) {
      inputTextures[b.samplerName] = samplerCompiledIndex.get(b.samplerName) ?? b.sourcePassIndex
    }

    // Combine re-emitted nodes (in original execution order) with pass nodes
    const reEmitNodes = passPartition
      .slice(0, passIdx)
      .flat()
      .filter(id => reEmitSet.has(id))
    const combinedNodeIds = [...reEmitNodes, ...passNodeIds]

    // Generate GLSL for each node in this pass
    const allErrors: Array<{ message: string; nodeId?: string }> = []
    for (const nodeId of combinedNodeIds) {
      const nodeImageSamplers = new Set<string>()
      const result = generateNodeGlsl(
        nodeId, nodeMap, edgesByTarget,
        uniforms, functions, functionRegistry, passUserUniforms,
        passBoundaries, nodeImageSamplers,
      )
      glslLines.push(...result.glslLines)
      for (const name of nodeImageSamplers) passImageSamplers.add(name)
      segments.push({ nodeId, lines: result.glslLines, imageSamplers: [...nodeImageSamplers] })
      allErrors.push(...result.errors)
    }

    if (allErrors.length > 0) return errorPlan(allErrors)

    // Intermediate passes: write fragColor + handle multi-output conflicts via relay passes
    if (!isLastPass) {
      const outBounds = boundaries.filter(b => b.sourcePassIndex === passIdx)
      const groups = groupBoundariesBySourceOutput(outBounds, edgesByTarget)

      // Save body BEFORE appending any fragColor
      const bodyLines = [...glslLines]

      // Helper: resolve fragColor line + textureFilter for a boundary group
      const resolveGroup = (group: TextureBoundaryEdge[]) => {
        const edge = resolveSourceEdge(group[0], edgesByTarget)
        if (!edge) return null
        const srcNode = nodeMap.get(edge.source)
        const srcDef = srcNode ? nodeRegistry.get(srcNode.data.type) : undefined
        const srcPort = srcDef?.outputs.find(p => p.id === edge.sourceHandle)
        if (!srcPort) return null
        const srcVar = `node_${edge.source.replace(/-/g, '_')}_${edge.sourceHandle}`
        return {
          fragLine: outputTypeToFragColor(srcVar, srcPort.type),
          textureFilter: srcDef?.textureFilter as 'linear' | 'nearest' | undefined,
        }
      }

      // Every intermediate pass — primary or relay — computes ONE source
      // output, so it needs only the nodes feeding that output. Re-emitting
      // the whole depth group is what made relays grow quadratically and made
      // primaries run (then discard) their neighbours' code. Falls back to the
      // full body when the edge can't be resolved or the walk comes back empty.
      const pruneTo = (group: TextureBoundaryEdge[] | undefined) => {
        const edge = group ? resolveSourceEdge(group[0], edgesByTarget) : undefined
        const needed = edge
          ? nodesFeeding(edge.source, edgesByTarget, new Set(combinedNodeIds))
          : null
        if (needed === null || needed.size === 0) {
          return {
            body: bodyLines, samplerNames, inputTextures: { ...inputTextures },
            imageSamplers: passImageSamplers,
          }
        }
        // Declarations must track the pruned body: a pass that no longer
        // statically uses a boundary/image sampler must not declare it, or
        // WebGPU's auto bind-group-layout omits the binding while the
        // renderer still tries to fill it — silent black output.
        const kept = passBoundaries.filter((b) => needed.has(b.consumerId))
        return {
          body: segments.filter((s) => needed.has(s.nodeId)).flatMap((s) => s.lines),
          samplerNames: kept.map((b) => b.samplerName),
          inputTextures: Object.fromEntries(
            kept.map((b) => [b.samplerName, samplerCompiledIndex.get(b.samplerName) ?? b.sourcePassIndex]),
          ) as Record<string, number>,
          imageSamplers: new Set(segments.filter((s) => needed.has(s.nodeId)).flatMap((s) => s.imageSamplers)),
        }
      }

      // --- Primary pass (first group), then relay passes (remaining groups) ---
      for (let g = 0; g < Math.max(groups.length, 1); g++) {
        const group = groups[g] as TextureBoundaryEdge[] | undefined
        const resolved = group ? resolveGroup(group) : null
        if (g > 0 && !resolved) continue
        const out = pruneTo(group)
        const lines = resolved ? [...out.body, resolved.fragLine] : out.body
        const fragmentShader = assembleFragmentShader(
          uniforms, functions, functionRegistry, lines, passUserUniforms, out.samplerNames,
          out.imageSamplers,
        )
        const idx = passes.length
        if (group) for (const b of group) samplerCompiledIndex.set(b.samplerName, idx)
        passes.push({
          index: idx,
          fragmentShader,
          vertexShader: VERTEX_SHADER,
          userUniforms: passUserUniforms,
          inputTextures: out.inputTextures,
          isTimeLive: uniforms.has('u_time'),
          textureFilter: resolved?.textureFilter,
          resolution: outputResolution(group),
        })
      }
    } else {
      // Last pass: no relay needed
      const fragmentShader = assembleFragmentShader(
        uniforms, functions, functionRegistry, glslLines, passUserUniforms, samplerNames,
        passImageSamplers,
      )
      passes.push({
        index: passes.length,
        fragmentShader,
        vertexShader: VERTEX_SHADER,
        userUniforms: passUserUniforms,
        inputTextures,
        isTimeLive: uniforms.has('u_time'),
        resolution: passResolution,
      })
    }

    allUserUniforms.push(...passUserUniforms)
  }

  // Every pass exists now, relays included — reorder the FINISHED array so
  // each source sits next to its consumer, then assign slots on that order.
  // Must match ir-compiler.ts exactly, or the backends render different plans.
  const ordered = orderPassesByConsumer(
    passes,
    (p) => Object.values(p.inputTextures),
    (p, oldToNew) => ({
      ...p,
      index: oldToNew[p.index],
      inputTextures: Object.fromEntries(
        Object.entries(p.inputTextures).map(([sampler, src]) => [sampler, oldToNew[src]]),
      ),
    }),
  )

  const lastPass = ordered[ordered.length - 1]
  const outputNode = nodes.find((n) => n.data.type === 'fragment_output')
  const qualityTier = (outputNode?.data.params?.quality as string) ?? 'adaptive'

  const liveness: PassLiveness[] = ordered.map((p) => ({
    index: p.index,
    readsPassIndices: Object.values(p.inputTextures),
    sizeKey: `${p.resolution ?? 1}`,
  }))
  const { slotOfPass, slotCount } = assignTextureSlots(liveness)
  for (const p of ordered) p.targetSlot = slotOfPass[p.index]

  return {
    success: true,
    passes: ordered,
    errors: [],
    isTimeLiveAtOutput: ordered.some(p => p.isTimeLive),
    qualityTier,
    slotCount,
    vertexShader: VERTEX_SHADER,
    fragmentShader: lastPass.fragmentShader,
    userUniforms: allUserUniforms,
  }
}

/** Convert an output variable to a fragColor assignment based on port type. */
export function outputTypeToFragColor(varName: string, type: string): string {
  switch (type) {
    case 'float':
      return `  fragColor = vec4(vec3(${varName}), 1.0);`
    case 'vec2':
      return `  fragColor = vec4(${varName}, 0.0, 1.0);`
    case 'vec3':
      return `  fragColor = vec4(${varName}, 1.0);`
    case 'color':
    case 'vec4':
      return `  fragColor = ${varName};`
    default:
      return `  fragColor = vec4(vec3(${varName}), 1.0);`
  }
}

// ---------------------------------------------------------------------------
// Utility functions
// ---------------------------------------------------------------------------

/** Coerce unknown value to a safe GLSL float literal (NaN/Infinity → 0.0) */
function safeFloat(v: unknown): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '0.0'
  return Number.isInteger(n) ? `${n}.0` : `${n}`
}

/**
 * Format a default value as GLSL
 */
export function formatDefaultValue(value: unknown, type: string): string {
  if (type === 'float') return safeFloat(value)
  if (type === 'vec2' && Array.isArray(value)) {
    return `vec2(${safeFloat(value[0])}, ${safeFloat(value[1])})`
  }
  if (type === 'vec3' && Array.isArray(value)) {
    return `vec3(${safeFloat(value[0])}, ${safeFloat(value[1])}, ${safeFloat(value[2])})`
  }
  if (type === 'vec4' && Array.isArray(value)) {
    return `vec4(${safeFloat(value[0])}, ${safeFloat(value[1])}, ${safeFloat(value[2])}, ${safeFloat(value[3])})`
  }
  if (type === 'color' && Array.isArray(value)) {
    const a = value.length > 3 ? safeFloat(value[3]) : '1.0'
    return `vec4(${safeFloat(value[0])}, ${safeFloat(value[1])}, ${safeFloat(value[2])}, ${a})`
  }
  return '0.0'
}

/**
 * Assemble the complete fragment shader
 */
export function assembleFragmentShader(
  uniforms: Set<string>,
  functions: string[],
  functionRegistry: Map<string, string>,
  glslLines: string[],
  userUniforms: UniformSpec[],
  /** sampler2D uniform names for multi-pass texture inputs */
  samplers?: string[],
  /** sampler2D uniform names for image node textures */
  imageSamplers?: Set<string>,
): string {
  const uniformDeclarations: string[] = []

  // Standard uniforms
  if (uniforms.has('u_time')) {
    uniformDeclarations.push('uniform float u_time;')
  }
  if (uniforms.has('u_resolution')) {
    uniformDeclarations.push('uniform vec2 u_resolution;')
  }
  if (uniforms.has('u_mouse')) {
    uniformDeclarations.push('uniform vec2 u_mouse;')
  }
  if (uniforms.has('u_mouse_vel')) {
    uniformDeclarations.push('uniform vec2 u_mouse_vel;')
  }
  if (uniforms.has('u_mouse_active')) {
    uniformDeclarations.push('uniform float u_mouse_active;')
  }
  if (uniforms.has('u_mouse_pressure')) {
    uniformDeclarations.push('uniform float u_mouse_pressure;')
  }
  if (uniforms.has('u_ref_size')) {
    uniformDeclarations.push('uniform float u_ref_size;')
  }
  if (uniforms.has('u_dpr')) {
    uniformDeclarations.push('uniform float u_dpr;')
  }
  if (uniforms.has('u_frame_scale')) {
    uniformDeclarations.push('uniform float u_frame_scale;')
  }
  if (uniforms.has('u_viewport')) {
    uniformDeclarations.push('uniform vec2 u_viewport;')
  }
  if (uniforms.has('u_anchor')) {
    uniformDeclarations.push('uniform vec2 u_anchor;')
  }

  // User-defined uniforms from uniform-mode params
  for (const spec of userUniforms) {
    uniformDeclarations.push(`uniform ${spec.glslType} ${spec.name};`)
  }

  // Texture sampler uniforms (multi-pass)
  if (samplers) {
    for (const name of samplers) {
      uniformDeclarations.push(`uniform sampler2D ${name};`)
    }
  }

  // Image sampler uniforms (image nodes)
  if (imageSamplers) {
    for (const name of imageSamplers) {
      uniformDeclarations.push(`uniform sampler2D ${name};`)
    }
  }

  return `#version 300 es
precision highp float;
precision highp int;

in vec2 v_uv;
out vec4 fragColor;

${uniformDeclarations.join('\n')}

${[...functionRegistry.values(), ...functions].join('\n\n')}

void main() {
${glslLines.join('\n')}
}
`
}
