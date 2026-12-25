/**
 * Upload an image texture and call `onReady` once it can actually be sampled.
 *
 * WebGL2 uploads synchronously. WebGPU decodes first and registers the texture
 * later, so a thumbnail re-rendered right after the call would find no texture
 * and stay blank. This waits here, in the editor, because the renderer is also
 * compiled into the released embed player, whose bytes must never change.
 */

import type { ShaderRenderer } from './types'

type TextureSource = { getImageTexture?: (samplerName: string) => unknown }

/** An upload that never lands (failed decode) must not poll forever. ~10s at 60fps. */
const MAX_WAIT_FRAMES = 600

export function uploadImageWhenReady(
  renderer: ShaderRenderer,
  samplerName: string,
  image: HTMLImageElement,
  onReady: () => void,
): void {
  const source = renderer as ShaderRenderer & TextureSource
  // Compared by identity: when an image is replaced, the old entry stays
  // registered until the new one takes its place.
  const before = source.getImageTexture?.(samplerName) ?? null
  renderer.uploadImageTexture(samplerName, image)
  if (!source.getImageTexture) {
    onReady()
    return
  }

  let frames = 0
  const poll = () => {
    const now = source.getImageTexture?.(samplerName) ?? null
    if (now && now !== before) onReady()
    else if (++frames < MAX_WAIT_FRAMES) requestAnimationFrame(poll)
  }
  poll()
}
