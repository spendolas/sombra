/**
 * Publish a whole shader, made nodes included. They are compiled as the plain
 * nodes they hold, but the host sees them as single nodes: a made node's
 * outside sliders are its knobs, and nothing else inside it is one.
 */
import { flattenDoc, type FlatGraph } from '../made/flatten'
import { madeIdOf, type GraphDoc } from '../made/types'
import { encodeCompactHash } from '../utils/sombra-file'
import { textureUrls } from '../utils/node-textures'
import type { UniformSpec } from '../nodes/types'
import { publishScene, type PublishResult } from './publish'

/** Inner uniforms under the address of the outside setting that drives them, in the order of the node. */
export function outsideUniforms(uniforms: UniformSpec[], doc: GraphDoc, flat: FlatGraph): UniformSpec[] {
  const own = new Set(doc.nodes.map((n) => n.id))
  const mapped = uniforms.flatMap((u): UniformSpec[] => {
    const outside = flat.drivenBy.get(`${u.nodeId}:${u.paramId}`)
    if (outside) return [{ ...u, nodeId: outside.inst, paramId: outside.input }]
    return own.has(u.nodeId) ? [u] : []
  })
  const order = (u: UniformSpec) => {
    const defId = madeIdOf(doc.nodes.find((n) => n.id === u.nodeId)?.data.type ?? '')
    return defId === null ? 0 : doc.made[defId]?.inputs.findIndex((i) => i.id === u.paramId) ?? 0
  }
  const first = new Map<string, number>()
  mapped.forEach((u, i) => { if (!first.has(u.nodeId)) first.set(u.nodeId, i) })
  const made = (u: UniformSpec) => flat.drivenBy.size > 0 && madeIdOf(doc.nodes.find((n) => n.id === u.nodeId)?.data.type ?? '') !== null
  if (!mapped.some(made)) return mapped
  // Plain nodes keep their places; a made node's knobs come together, in its own order.
  const out: UniformSpec[] = []
  mapped.forEach((u, i) => {
    if (!made(u)) out.push(u)
    else if (first.get(u.nodeId) === i) out.push(...mapped.filter((v) => v.nodeId === u.nodeId).sort((a, b) => order(a) - order(b)))
  })
  return out
}

/** Needs the document's made nodes in the node registry, as they are for the open graph. */
export async function publishDocument(doc: GraphDoc): Promise<PublishResult> {
  const flat = flattenDoc(doc, { oneUniformPerInput: true })
  const pictures = await textureUrls(flat.nodes)
  return publishScene(flat.nodes, flat.edges, encodeCompactHash(doc.nodes, doc.edges, doc.made), pictures, {
    nodes: doc.nodes,
    uniforms: (all) => outsideUniforms(all, doc, flat),
  })
}
