/**
 * Decode the pictures of a graph's nodes (utils/node-textures.ts) into GPU-ready
 * ImageBitmaps, keyed by the sampler name the shader samples. Flipped with
 * `imageOrientation: 'flipY'` to match the MAIN renderer's upload (renderer.ts
 * `uploadImageTexture`), so exported frames share its orientation.
 *
 * Device-agnostic: the export renderer turns these bitmaps into textures on its
 * own GPUDevice. Editor-side only (imports node modules) — never the embed
 * player bundle.
 */
import { loadTexture, nodeTextures } from '../utils/node-textures'

/**
 * Returns samplerName → ImageBitmap for every node that brings a picture.
 * An undecodable one is skipped (its sampler falls back to a transparent
 * dummy in the renderer), never throwing the whole export.
 */
export async function decodeGraphImages(nodes: Parameters<typeof nodeTextures>[0]): Promise<Map<string, ImageBitmap>> {
  const out = new Map<string, ImageBitmap>()
  await Promise.all(nodeTextures(nodes).map(async (texture) => {
    try {
      out.set(texture.sampler, await createImageBitmap(await loadTexture(texture), { imageOrientation: 'flipY' }))
    } catch {
      // Undecodable → skip; the sampler binds the dummy fallback instead.
    }
  }))
  return out
}
