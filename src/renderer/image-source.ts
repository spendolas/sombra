import type { ImageSource } from './types'

/** Pixel size of anything a texture can be made from ([0, 0] while a video has no frame yet). */
export function imageSourceSize(src: ImageSource): [number, number] {
  if (typeof HTMLVideoElement !== 'undefined' && src instanceof HTMLVideoElement) return [src.videoWidth, src.videoHeight]
  if (typeof HTMLImageElement !== 'undefined' && src instanceof HTMLImageElement) {
    return [src.naturalWidth || src.width, src.naturalHeight || src.height]
  }
  return [src.width, src.height]
}
