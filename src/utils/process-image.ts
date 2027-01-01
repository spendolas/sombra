/**
 * Import-time image processing (Figma-style). A user drops in — or opens a
 * `.sombra` that embeds — a photo that may be tens of MB; we cap its longest
 * edge, downscale with a high-quality resample, and re-encode by content —
 * WebP (lossy ~0.85) for opaque images, PNG only when there's real alpha. The
 * graph then stores just this small data URL (a 67 MB PNG becomes ~tens of KB),
 * so `.sombra` files, share URLs, localStorage, and the GPU upload all shrink.
 */

import type { GraphDoc } from '../made/types'

/**
 * Longest-edge cap on import. Sized to cover Sombra's largest export preset
 * (4K = 3840 px) without softening it — NOT a blind constant. A build without
 * 4K export could safely halve this to 2048.
 */
export const MAX_IMPORT_EDGE = 4096

/** Shared by file inputs and canvas drop classification so support cannot drift. */
export const SUPPORTED_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
] as const

export const SUPPORTED_IMAGE_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
] as const

export const ACCEPTED_IMAGE_TYPES = SUPPORTED_IMAGE_MIME_TYPES.join(',')

/**
 * A data URL below this is left untouched on load — small enough not to matter,
 * and re-encoding would only risk quality for no real size win.
 */
const LARGE_DATA_URL_CHARS = 300_000

export interface ProcessedImage {
  /** Re-encoded, downscaled image as a data URL (webp for opaque, png for alpha). */
  dataUrl: string
  width: number
  height: number
  /** width / height of the DOWNSCALED image (equals the source aspect). */
  aspect: number
}

/** Decode a File and process it (upload path). Throws if it can't be decoded. */
export async function processImageFile(file: File): Promise<ProcessedImage> {
  return processBitmap(await (isSvg(file) ? rasterizeSvg(file) : createImageBitmap(file)))
}

const isSvg = (file: File) => file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)

/** Longest edge an SVG is drawn at. Its own size is often a tiny icon grid. */
export const SVG_RASTER_EDGE = 2048

/**
 * Pixel size to draw an SVG at: its own proportions, longest edge SVG_RASTER_EDGE.
 * The viewBox wins, because width / height may be missing or a percentage.
 */
export function svgRasterSize(
  viewBox: string | null, width: string | null, height: string | null,
): { width: number; height: number } {
  const box = (viewBox ?? '').trim().split(/[\s,]+/).map(Number)
  const abs = (v: string | null) => (v && !v.trim().endsWith('%') ? parseFloat(v) : NaN)
  let [w, h] = box.length === 4 ? [box[2], box[3]] : [abs(width), abs(height)]
  if (!(w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h))) { w = 1; h = 1 }
  const k = SVG_RASTER_EDGE / Math.max(w, h)
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) }
}

/** Read SVG text into a document whose viewBox is set. Throws if it is not an SVG. */
export function openSvg(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml')
  const root = doc.documentElement
  if (root.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
    throw new Error('This is not a readable SVG file.')
  }
  // Without a viewBox the drawing would not scale with the size it is drawn at.
  const w = parseFloat(root.getAttribute('width') ?? ''), h = parseFloat(root.getAttribute('height') ?? '')
  if (!root.getAttribute('viewBox') && w > 0 && h > 0) root.setAttribute('viewBox', `0 0 ${w} ${h}`)
  return doc
}

/**
 * Draw an SVG to pixels, its longer side `edge` long: all of it, or the part `box`
 * (fractions of its frame). It loads through an <img>, where browsers run no scripts
 * and fetch nothing external.
 */
export async function drawSvg(
  doc: Document, edge: number, box = { x: 0, y: 0, w: 1, h: 1 },
): Promise<OffscreenCanvas> {
  const root = doc.documentElement.cloneNode(true) as Element
  const full = svgRasterSize(root.getAttribute('viewBox'), root.getAttribute('width'), root.getAttribute('height'))
  const k = edge / Math.max(full.width * box.w, full.height * box.h)
  const width = Math.max(1, Math.round(full.width * box.w * k)), height = Math.max(1, Math.round(full.height * box.h * k))
  const view = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  if (view.length === 4 && view[2] > 0 && view[3] > 0) {
    const [x, y, w, h] = view
    root.setAttribute('viewBox', [x + box.x * w, y + box.y * h, box.w * w, box.h * h].join(' '))
    if (box.w !== 1 || box.h !== 1) root.setAttribute('preserveAspectRatio', 'none')
  }
  root.setAttribute('width', String(width))
  root.setAttribute('height', String(height))
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' }))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('[image] OffscreenCanvas 2D context unavailable')
    ctx.drawImage(img, 0, 0, width, height)
    return canvas
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Only the pixels of a dropped SVG are kept in an Image node. */
const rasterizeSvg = async (file: File): Promise<ImageBitmap> =>
  (await drawSvg(openSvg(await file.text()), SVG_RASTER_EDGE)).transferToImageBitmap()

/**
 * Process an existing data-URL image (`.sombra` load path) — but only when it's
 * worth it: skip small images, and skip images that are already within the edge
 * cap AND already WebP (re-encoding those would just degrade quality). Returns
 * null when no change is needed.
 */
export async function normalizeImageDataUrl(dataUrl: string): Promise<ProcessedImage | null> {
  if (dataUrl.length <= LARGE_DATA_URL_CHARS) return null
  const alreadyWebp = dataUrl.startsWith('data:image/webp')
  const src = await createImageBitmap(await (await fetch(dataUrl)).blob())
  if (Math.max(src.width, src.height) <= MAX_IMPORT_EDGE && alreadyWebp) {
    src.close()
    return null
  }
  return processBitmap(src)
}

interface ImageParamsNode {
  data?: { params?: Record<string, unknown> }
}

/**
 * Normalise every image node in a loaded graph — downscale/re-encode any large
 * embedded image (e.g. a `.sombra` that carries a 67 MB source), leaving small
 * or already-optimised ones untouched. Returns a new node array; failures leave
 * the offending node unchanged.
 */
export async function normalizeGraphImages<N extends ImageParamsNode>(nodes: N[]): Promise<N[]> {
  return Promise.all(
    nodes.map(async (n): Promise<N> => {
      const imageData = n.data?.params?.imageData
      if (typeof imageData !== 'string' || imageData.length === 0) return n
      try {
        const processed = await normalizeImageDataUrl(imageData)
        if (!processed) return n
        return {
          ...n,
          data: {
            ...n.data,
            params: {
              ...n.data?.params,
              imageData: processed.dataUrl,
              imageWidth: processed.width,
              imageHeight: processed.height,
              imageAspect: processed.aspect,
            },
          },
        } as N
      } catch {
        return n
      }
    }),
  )
}

/**
 * Shared core: cap the longest edge, high-quality resample, and re-encode by
 * content. Closes `src`.
 */
async function processBitmap(src: ImageBitmap): Promise<ProcessedImage> {
  const { width: sw, height: sh } = src

  // Only ever shrink; small images pass through untouched (still re-encoded).
  const scale = Math.min(1, MAX_IMPORT_EDGE / Math.max(sw, sh))
  const width = Math.max(1, Math.round(sw * scale))
  const height = Math.max(1, Math.round(sh * scale))

  // High-quality resample straight from the decoded bitmap (the browser's
  // resizer — a real multi-tap filter, not nearest — avoids downscale aliasing).
  const bmp =
    scale < 1
      ? await createImageBitmap(src, {
          resizeWidth: width,
          resizeHeight: height,
          resizeQuality: 'high',
        })
      : src

  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { alpha: true })
  if (!ctx) throw new Error('[image] OffscreenCanvas 2D context unavailable')
  ctx.drawImage(bmp, 0, 0)

  // Real alpha anywhere → keep PNG (lossless); otherwise WebP is far smaller.
  const pixels = ctx.getImageData(0, 0, width, height).data
  let hasAlpha = false
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] < 255) {
      hasAlpha = true
      break
    }
  }

  // convertToBlob falls back to image/png for any unsupported type, so a browser
  // without WebP encoding still produces a valid (larger) image rather than fail.
  const blob = await canvas.convertToBlob(
    hasAlpha ? { type: 'image/png' } : { type: 'image/webp', quality: 0.85 },
  )
  const dataUrl = await blobToDataUrl(blob)

  src.close()
  if (bmp !== src) bmp.close()

  return { dataUrl, width, height, aspect: width / height }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error('[image] blob read failed'))
    reader.readAsDataURL(blob)
  })
}

/** normalizeGraphImages for a whole shader, made nodes included. */
export async function normalizeDocumentImages(doc: GraphDoc): Promise<GraphDoc> {
  const made = await Promise.all(Object.entries(doc.made).map(async ([id, d]) => [id, { ...d, nodes: await normalizeGraphImages(d.nodes) }] as const))
  return { nodes: await normalizeGraphImages(doc.nodes), edges: doc.edges, made: Object.fromEntries(made) }
}
