/**
 * The pictures a graph's nodes bring to the shader: an Image node's upload, and the
 * distance picture of a Shape node's own drawing. The editor, the viewer, export and
 * embeds all ask here, so a node type that brings a picture is added in one place.
 */
import { shapeSvg } from '../nodes/pattern/shape'
import { imageSamplerName } from '../nodes/input/image'
import { shapeDrawing } from './shape-field'

interface TextureNode {
  id: string
  data?: { type?: string; params?: Record<string, unknown> }
}

export interface NodeTexture {
  nodeId: string
  /** The sampler name the shader reads it by. */
  sampler: string
  /** Changes when the picture does. */
  key: string
  /** The picture as a data URL. */
  url: () => Promise<string>
}

export function nodeTexture(node: TextureNode): NodeTexture | null {
  const params = node.data?.params ?? {}
  const at = { nodeId: node.id, sampler: imageSamplerName(node.id) }
  if (node.data?.type === 'image') {
    const data = params.imageData
    if (typeof data !== 'string' || !data) return null
    return { ...at, key: data, url: async () => data }
  }
  if (node.data?.type === 'shape') {
    const svg = shapeSvg(params)
    if (!svg) return null
    return { ...at, key: `svg:${svg}`, url: async () => (await shapeDrawing(svg)).url }
  }
  return null
}

export const nodeTextures = (nodes: readonly TextureNode[]): NodeTexture[] =>
  nodes.map(nodeTexture).filter((t): t is NodeTexture => t !== null)

/** Every picture of a graph as sampler name → data URL, for an embed. */
export async function textureUrls(nodes: readonly TextureNode[]): Promise<Map<string, string>> {
  return new Map(await Promise.all(nodeTextures(nodes).map(async (t) => [t.sampler, await t.url()] as const)))
}

/** The picture, decoded. Rejects if it cannot be read. */
export async function loadTexture(texture: NodeTexture): Promise<HTMLImageElement> {
  const img = new Image()
  img.src = await texture.url()
  await img.decode()
  return img
}
