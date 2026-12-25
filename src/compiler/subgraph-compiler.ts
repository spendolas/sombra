/**
 * Subgraph compiler — compiles a partial graph ending at any node,
 * wrapping its output into fragColor for preview rendering.
 *
 * Phase 6: Supports multi-pass previews via shared generateNodeGlsl().
 * [P8] Depth limit: >3 passes returns a placeholder flag.
 */

import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData, UniformSpec } from '../nodes/types'
import { nodeRegistry } from '../nodes/registry'
import { topologicalSort, hasCycles } from './topological-sort'
import {
  assembleFragmentShader,
  generateNodeGlsl,
  partitionPasses,
  findTextureBoundaries,
  outputTypeToFragColor,
  resolveSourceEdge,
  groupBoundariesBySourceOutput,
} from './glsl-generator'
import type { TextureBoundaryEdge } from './glsl-generator'
import { expandMultiPassNodes } from './expand-passes'
import { resolvePassResolution, resolveOutputPassResolution } from './pass-resolution'
import { assertSafeGraphIds } from '../utils/node-id'

/**
 * Maximum passes for a preview; beyond this the node shows no picture. A guard
 * against runaway chains, not a budget: passes are thumbnail-sized, and one
 * Pyramid Blur alone takes up to 8.
 */
export const MAX_PREVIEW_PASSES = 32

export interface PreviewPass {
  fragmentShader: string
  userUniforms: UniformSpec[]
  inputTextures: Record<string, number>
  /** Mirrors RenderPass.resolution — see glsl-generator.ts. */
  resolution?: number
}

export interface PreviewCompilationResult {
  success: boolean
  fragmentShader: string
  errors: Array<{ message: string; nodeId?: string }>
  isTimeLive: boolean
  userUniforms: UniformSpec[]
  outputType: string
  /** Multi-pass preview data. Empty for single-pass. */
  passes: PreviewPass[]
  /** True when depth exceeds MAX_PREVIEW_PASSES — show placeholder instead. */
  depthExceeded: boolean
}

/**
 * Compile a subgraph ending at targetNodeId, wrapping its first output
 * into fragColor for preview rendering. Supports multi-pass via textureInput.
 */
export function compileNodePreview(
  nodes: Node<NodeData>[],
  edges: Edge<EdgeData>[],
  targetNodeId: string,
): PreviewCompilationResult {
  try {
    assertSafeGraphIds(nodes, edges) // untrusted ids/handles must not reach shader text
    // A multi-pass node (separable blur) must be expanded here too, and the
    // preview must target the LAST sub-pass — targeting the authored id would
    // render only the first, so a blur would appear filtered on one axis.
    {
      const expanded = expandMultiPassNodes(nodes, edges)
      nodes = expanded.nodes
      edges = expanded.edges
      targetNodeId = expanded.lastOf.get(targetNodeId) ?? targetNodeId
    }
    const targetNode = nodes.find(n => n.id === targetNodeId)
    if (!targetNode) return fail([{ message: `Target node "${targetNodeId}" not found` }])

    const targetDef = nodeRegistry.get(targetNode.data.type)
    if (!targetDef) return fail([{ message: `Unknown node type: ${targetNode.data.type}`, nodeId: targetNodeId }])

    if (targetDef.outputs.length === 0) {
      return fail([{ message: `Node "${targetDef.label}" has no outputs to preview`, nodeId: targetNodeId }])
    }

    if (hasCycles(nodes, edges)) return fail([{ message: 'Graph contains cycles' }])

    const executionOrder = topologicalSort(nodes, edges, targetNodeId)
    const nodeMap = new Map(nodes.map(n => [n.id, n]))

    // Build edge lookup
    const edgesByTarget = new Map<string, Edge<EdgeData>[]>()
    edges.forEach(edge => {
      if (!edgesByTarget.has(edge.target)) edgesByTarget.set(edge.target, [])
      edgesByTarget.get(edge.target)!.push(edge)
    })

    // Check for multi-pass
    const passPartition = partitionPasses(executionOrder, nodeMap, edgesByTarget)

    if (!passPartition) {
      // Single-pass preview
      return compileSinglePassPreview(executionOrder, nodeMap, edgesByTarget, targetNodeId, targetDef)
    }

    // [P8] Depth limit
    if (passPartition.length > MAX_PREVIEW_PASSES) {
      return {
        success: true,
        fragmentShader: '',
        errors: [],
        isTimeLive: false,
        userUniforms: [],
        outputType: targetDef.outputs[0].type,
        passes: [],
        depthExceeded: true,
      }
    }

    // Multi-pass preview
    return compileMultiPassPreview(passPartition, nodeMap, edgesByTarget, targetNodeId, targetDef)
  } catch (error) {
    return fail([{
      message: `Preview compilation failed: ${error instanceof Error ? error.message : String(error)}`,
    }])
  }
}

function compileSinglePassPreview(
  executionOrder: string[],
  nodeMap: Map<string, Node<NodeData>>,
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
  targetNodeId: string,
  targetDef: import('../nodes/types').NodeDefinition,
): PreviewCompilationResult {
  const errors: Array<{ message: string; nodeId?: string }> = []
  const uniforms = new Set<string>()
  const functions: string[] = []
  const functionRegistry = new Map<string, string>()
  const userUniforms: UniformSpec[] = []
  const glslLines: string[] = []
  const imageSamplers = new Set<string>()

  for (const nodeId of executionOrder) {
    const result = generateNodeGlsl(
      nodeId, nodeMap, edgesByTarget,
      uniforms, functions, functionRegistry, userUniforms,
      undefined, imageSamplers, true, // isPreview → canonical node thumbnail
    )
    glslLines.push(...result.glslLines)
    errors.push(...result.errors)
  }

  if (errors.length > 0) return fail(errors)

  // Append fragColor from target's first output
  const targetOutput = targetDef.outputs[0]
  const targetVar = `node_${targetNodeId.replace(/-/g, '_')}_${targetOutput.id}`
  glslLines.push(outputTypeToFragColor(targetVar, targetOutput.type))

  const fragmentShader = assembleFragmentShader(
    uniforms, functions, functionRegistry, glslLines, userUniforms,
    undefined, imageSamplers,
  )

  return {
    success: true,
    fragmentShader,
    errors: [],
    isTimeLive: uniforms.has('u_time'),
    userUniforms,
    outputType: targetOutput.type,
    passes: [],
    depthExceeded: false,
  }
}

function compileMultiPassPreview(
  passPartition: string[][],
  nodeMap: Map<string, Node<NodeData>>,
  edgesByTarget: Map<string, Edge<EdgeData>[]>,
  targetNodeId: string,
  targetDef: import('../nodes/types').NodeDefinition,
): PreviewCompilationResult {
  const boundaries = findTextureBoundaries(passPartition, nodeMap, edgesByTarget)
  const passes: PreviewPass[] = []
  const allUserUniforms: UniformSpec[] = []
  let globalTimeLive = false
  const samplerCompiledIndex = new Map<string, number>()
  // Image-node samplers accumulate across passes (shared with every assemble)
  const imageSamplers = new Set<string>()

  // nodeId → passIndex lookup (for cross-pass re-emission)
  const nodePassIndex = new Map<string, number>()
  for (let i = 0; i < passPartition.length; i++) {
    for (const id of passPartition[i]) nodePassIndex.set(id, i)
  }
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

    const uniforms = new Set<string>()
    const functions: string[] = []
    const functionRegistry = new Map<string, string>()
    const passUserUniforms: UniformSpec[] = []
    const glslLines: string[] = []

    // Re-emit nodes from earlier passes that are referenced via non-texture edges
    // (computed BEFORE passBoundaries — the boundary filter needs it)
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
    const reEmitNodes = passPartition.slice(0, passIdx).flat().filter(id => reEmitSet.has(id))

    // Boundaries consumed by nodes in this pass OR by re-emitted nodes.
    // Re-emitted textureInput nodes need their boundaries so they sample
    // the intermediate texture instead of emitting fallback code.
    // (Mirrors glsl-generator.ts and ir-subgraph-compiler.ts.)
    const passBoundaries = boundaries.filter(b =>
      passNodeIds.includes(b.consumerId) || reEmitSet.has(b.consumerId)
    )
    const samplerNames = passBoundaries.map(b => b.samplerName)

    const inputTextures: Record<string, number> = {}
    for (const b of passBoundaries) {
      inputTextures[b.samplerName] = samplerCompiledIndex.get(b.samplerName) ?? b.sourcePassIndex
    }
    const combinedNodeIds = [...reEmitNodes, ...passNodeIds]

    const allErrors: Array<{ message: string; nodeId?: string }> = []
    for (const nodeId of combinedNodeIds) {
      const result = generateNodeGlsl(
        nodeId, nodeMap, edgesByTarget,
        uniforms, functions, functionRegistry, passUserUniforms,
        passBoundaries, imageSamplers, true, // isPreview → canonical node thumbnail
      )
      glslLines.push(...result.glslLines)
      allErrors.push(...result.errors)
    }

    if (allErrors.length > 0) return fail(allErrors)

    // Intermediate passes: write fragColor + handle multi-output conflicts via relay passes
    if (!isLastPass) {
      const outBounds = boundaries.filter(b => b.sourcePassIndex === passIdx)
      const groups = groupBoundariesBySourceOutput(outBounds, edgesByTarget)

      // Save body BEFORE appending any fragColor
      const bodyLines = [...glslLines]

      // Helper: resolve fragColor line for a boundary group
      const resolveGroup = (group: TextureBoundaryEdge[]) => {
        const edge = resolveSourceEdge(group[0], edgesByTarget)
        if (!edge) return null
        const srcDef = nodeMap.get(edge.source)
          ? nodeRegistry.get(nodeMap.get(edge.source)!.data.type)
          : undefined
        const srcPort = srcDef?.outputs.find(p => p.id === edge.sourceHandle)
        if (!srcPort) return null
        const srcVar = `node_${edge.source.replace(/-/g, '_')}_${edge.sourceHandle}`
        return { fragLine: outputTypeToFragColor(srcVar, srcPort.type) }
      }

      // --- Primary pass (first group) ---
      const primaryResolved = groups.length > 0 ? resolveGroup(groups[0]) : null
      if (primaryResolved) glslLines.push(primaryResolved.fragLine)

      const fragmentShader = assembleFragmentShader(
        uniforms, functions, functionRegistry, glslLines, passUserUniforms, samplerNames, imageSamplers,
      )

      if (uniforms.has('u_time')) globalTimeLive = true

      const primaryIdx = passes.length
      if (groups.length > 0) {
        for (const b of groups[0]) samplerCompiledIndex.set(b.samplerName, primaryIdx)
      }

      passes.push({ fragmentShader, userUniforms: passUserUniforms, inputTextures, resolution: outputResolution(groups[0]) })

      // --- Relay passes (remaining groups) ---
      for (let g = 1; g < groups.length; g++) {
        const resolved = resolveGroup(groups[g])
        if (!resolved) continue
        const relayLines = [...bodyLines, resolved.fragLine]
        const relayShader = assembleFragmentShader(
          uniforms, functions, functionRegistry, relayLines, passUserUniforms, samplerNames, imageSamplers,
        )
        const relayIdx = passes.length
        for (const b of groups[g]) samplerCompiledIndex.set(b.samplerName, relayIdx)
        passes.push({ fragmentShader: relayShader, userUniforms: passUserUniforms, inputTextures, resolution: outputResolution(groups[g]) })
      }
    } else {
      // Last pass: output target node's value
      const targetOutput = targetDef.outputs[0]
      const targetVar = `node_${targetNodeId.replace(/-/g, '_')}_${targetOutput.id}`
      glslLines.push(outputTypeToFragColor(targetVar, targetOutput.type))

      const fragmentShader = assembleFragmentShader(
        uniforms, functions, functionRegistry, glslLines, passUserUniforms, samplerNames, imageSamplers,
      )

      if (uniforms.has('u_time')) globalTimeLive = true

      passes.push({ fragmentShader, userUniforms: passUserUniforms, inputTextures, resolution: passResolution })
    }

    allUserUniforms.push(...passUserUniforms)
  }

  const lastPass = passes[passes.length - 1]

  return {
    success: true,
    fragmentShader: lastPass.fragmentShader,
    errors: [],
    isTimeLive: globalTimeLive,
    userUniforms: allUserUniforms,
    outputType: targetDef.outputs[0].type,
    passes,
    depthExceeded: false,
  }
}

function fail(errors: Array<{ message: string; nodeId?: string }>): PreviewCompilationResult {
  return {
    success: false, fragmentShader: '', errors, isTimeLive: false,
    userUniforms: [], outputType: '', passes: [], depthExceeded: false,
  }
}
