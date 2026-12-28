/**
 * A drawing (SVG) turned into a picture of distances: every pixel holds how far it
 * is from the edge of the drawing, negative inside. The Shape node reads its Custom
 * shape from this, so the drawing gets a crisp mask at any size, a soft edge,
 * outlines and glows like the built-in shapes.
 *
 * The graph stores only the SVG text. The picture is made again whenever it is
 * needed, and only its opacity counts, so colours in the drawing do not matter.
 */
import { drawSvg, openSvg } from './process-image'

/**
 * The picture holds two square maps, one below the other. NEAR is sharp and covers the
 * drawing with a small margin. FAR is coarse and covers a wide area around it, for
 * glows. `size` is pixels per side; `ink` is the drawing's longer side as a fraction.
 */
export const NEAR = { size: 1024, ink: 0.75 }
export const FAR = { size: 256, ink: 0.125 }
/** Larger files are refused: the text is kept in the graph, its links and the autosave. */
export const MAX_SVG_CHARS = 300_000

const HUGE = 1e20

/** Exact squared distance to the nearest zero, along one line (Felzenszwalb & Huttenlocher). */
function edt1d(grid: Float64Array, offset: number, stride: number, length: number, f: Float64Array, v: Uint16Array, z: Float64Array) {
  v[0] = 0
  z[0] = -HUGE
  z[1] = HUGE
  f[0] = grid[offset]
  for (let q = 1, k = 0, s = 0; q < length; q++) {
    f[q] = grid[offset + q * stride]
    const q2 = q * q
    do {
      const r = v[k]
      s = (f[q] - f[r] + q2 - r * r) / (q - r) / 2
    } while (s <= z[k] && --k > -1)
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = HUGE
  }
  for (let q = 0, k = 0; q < length; q++) {
    while (z[k + 1] < q) k++
    const r = v[k]
    grid[offset + q * stride] = f[r] + (q - r) * (q - r)
  }
}

/** Signed distance in pixels to the edge of what is opaque: positive outside, negative inside. */
export function distanceField(alpha: ArrayLike<number>, size: number): Float32Array {
  const outer = new Float64Array(size * size), inner = new Float64Array(size * size)
  for (let i = 0; i < outer.length; i++) {
    const a = alpha[i] / 255
    // A partly covered pixel says how far the edge is from its middle.
    const d = 0.5 - a
    outer[i] = a >= 1 ? 0 : a <= 0 ? HUGE : d > 0 ? d * d : 0
    inner[i] = a >= 1 ? HUGE : a <= 0 ? 0 : d < 0 ? d * d : 0
  }
  const f = new Float64Array(size), z = new Float64Array(size + 1), v = new Uint16Array(size)
  for (const grid of [outer, inner]) {
    for (let x = 0; x < size; x++) edt1d(grid, x, size, size, f, v, z)
    for (let y = 0; y < size; y++) edt1d(grid, y * size, 1, size, f, v, z)
  }
  return Float32Array.from(outer, (o, i) => Math.sqrt(o) - Math.sqrt(inner[i]))
}

/** Distances as 16-bit numbers in red (high) and green (low): 0..1 stands for -size..size pixels. */
export function encodeField(field: Float32Array, size: number, coarse = false): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(field.length * 4)
  for (let i = 0; i < field.length; i++) {
    let v = Math.round(Math.min(1, Math.max(0, field[i] / size / 2 + 0.5)) * 65535)
    // Away from the edge an eighth of a pixel is plenty, and the file is a third smaller.
    if (coarse && Math.abs(field[i]) > 8) v &= ~3
    out[i * 4] = v >> 8
    out[i * 4 + 1] = v & 255
    out[i * 4 + 3] = 255
  }
  return out
}

export interface ShapeDrawing {
  /** The distance picture, as a PNG data URL. */
  url: string
  /** Width / height of what is drawn. */
  aspect: number
}

/** The part of a canvas something is drawn in, as fractions, to a fraction of a pixel. */
function inkBox(canvas: OffscreenCanvas): { x: number; y: number; w: number; h: number } | null {
  const { width, height } = canvas
  const data = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
  // The most opaque pixel of every column and row.
  const cols = new Uint8Array(width), rows = new Uint8Array(height)
  for (let y = 0, i = 3; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    if (data[i] > cols[x]) cols[x] = data[i]
    if (data[i] > rows[y]) rows[y] = data[i]
  }
  // A partly covered outermost pixel counts for the part that is covered.
  const span = (line: Uint8Array): [number, number] | null => {
    const from = line.findIndex((v) => v >= SEEN)
    if (from < 0) return null
    let to = line.length - 1
    while (line[to] < SEEN) to--
    const part = (i: number, next: number) => Math.min(1, line[i] / Math.max(line[next] ?? 0, line[i]))
    return [from + 1 - part(from, from + 1), to + part(to, to - 1)]
  }
  const x = span(cols), y = span(rows)
  if (!x || !y) return null
  return { x: x[0] / width, y: y[0] / height, w: Math.max(1, x[1] - x[0]) / width, h: Math.max(1, y[1] - y[0]) / height }
}

/** Opacity from which a pixel counts as drawn (0..255). */
const SEEN = 8

/** Opacity with see-through parts made solid. Only a pixel next to an empty one is an edge, and stays partly covered. */
export function solidAlpha(alpha: Uint8Array, size: number): Uint8Array {
  const out = alpha.slice()
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, a = alpha[i]
    if (a === 0 || a === 255) continue
    let most = a, empty = false
    for (let v = Math.max(0, y - 1); v <= Math.min(size - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(size - 1, x + 1); u++) {
      const b = alpha[v * size + u]
      if (b > most) most = b
      if (b < SEEN) empty = true
    }
    out[i] = a < SEEN ? 0 : empty ? Math.round((a / most) * 255) : 255
  }
  return out
}

/** Distances around a drawing whose longer side is `ink` of a `size` wide square. */
function fieldOf(ink: OffscreenCanvas, aspect: number, size: number, fraction: number): Float32Array {
  const canvas = new OffscreenCanvas(size, size)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  const w = size * fraction * Math.min(1, aspect), h = size * fraction * Math.min(1, 1 / aspect)
  ctx.drawImage(ink, (size - w) / 2, (size - h) / 2, w, h)
  const drawn = ctx.getImageData(0, 0, size, size).data
  const alpha = new Uint8Array(size * size)
  for (let i = 0; i < alpha.length; i++) alpha[i] = drawn[i * 4 + 3]
  return distanceField(solidAlpha(alpha, size), size)
}

async function drawField(svg: string): Promise<ShapeDrawing> {
  const doc = openSvg(svg)
  // A file that gives no size at all is drawn in the browser's standard frame.
  if (!doc.documentElement.getAttribute('viewBox')) doc.documentElement.setAttribute('viewBox', '0 0 300 150')
  // Find where in its frame something is drawn, then look again from close up.
  const frame = await drawSvg(doc, NEAR.size)
  const rough = inkBox(frame)
  if (!rough) throw new Error('This SVG draws nothing visible.')
  const px = 2 / frame.width, py = 2 / frame.height
  const wide = { x: rough.x - px, y: rough.y - py, w: rough.w + 2 * px, h: rough.h + 2 * py }
  const fine = inkBox(await drawSvg(doc, NEAR.size, wide)) ?? { x: 0, y: 0, w: 1, h: 1 }
  const box = { x: wide.x + fine.x * wide.w, y: wide.y + fine.y * wide.h, w: fine.w * wide.w, h: fine.h * wide.h }
  const aspect = (box.w * frame.width) / (box.h * frame.height)
  const ink = await drawSvg(doc, Math.round(NEAR.size * NEAR.ink), box)

  const canvas = new OffscreenCanvas(NEAR.size, NEAR.size + FAR.size)
  const ctx = canvas.getContext('2d')!
  // Fully opaque everywhere, so no browser touches the colours.
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const near = encodeField(fieldOf(ink, aspect, NEAR.size, NEAR.ink), NEAR.size, true)
  ctx.putImageData(new ImageData(near, NEAR.size, NEAR.size), 0, 0)
  // FAR is measured on a grid four times finer than it is stored, then thinned out.
  const step = 4, fineSize = FAR.size * step
  const wideField = fieldOf(ink, aspect, fineSize, FAR.ink)
  const thin = new Float32Array(FAR.size * FAR.size)
  for (let y = 0; y < FAR.size; y++) for (let x = 0; x < FAR.size; x++) {
    // The stored pixel's middle falls between four fine ones.
    const i = (y * step + step / 2) * fineSize + x * step + step / 2
    thin[y * FAR.size + x] = (wideField[i] + wideField[i - 1] + wideField[i - fineSize] + wideField[i - fineSize - 1]) / 4 / step
  }
  ctx.putImageData(new ImageData(encodeField(thin, FAR.size), FAR.size, FAR.size), 0, NEAR.size)

  const blob = await canvas.convertToBlob({ type: 'image/png' })
  const url = await new Promise<string>((done, fail) => {
    const reader = new FileReader()
    reader.onload = () => done(reader.result as string)
    reader.onerror = () => fail(reader.error)
    reader.readAsDataURL(blob)
  })
  return { url, aspect }
}

const drawings = new Map<string, Promise<ShapeDrawing>>()
const KEEP = 24

/** The distance picture of an SVG. Made once per drawing; rejects if it cannot be read. */
export function shapeDrawing(svg: string): Promise<ShapeDrawing> {
  let drawing = drawings.get(svg)
  if (!drawing) {
    drawing = drawField(svg)
    drawings.set(svg, drawing)
    drawing.catch(() => drawings.delete(svg))
    const oldest = drawings.keys().next().value
    if (drawings.size > KEEP && oldest !== undefined) drawings.delete(oldest)
  }
  return drawing
}
