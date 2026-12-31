/** Any colour CSS knows ("tomato", "hsl(20 90% 50% / .5)", "oklch(…)") as RGBA, or null. */
let probe: CanvasRenderingContext2D | null = null

export function cssColor(text: string): [number, number, number, number] | null {
  const t = text.trim()
  // These follow the page, so they are not colours of their own.
  if (!CSS.supports('color', t) || /^(inherit|initial|unset|revert|revert-layer|currentcolor)$|var\(/i.test(t)) return null
  probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (!probe) return null
  probe.fillStyle = t
  const name = probe.fillStyle
  if (name.startsWith('#')) return [1, 3, 5].map((i) => parseInt(name.slice(i, i + 2), 16) / 255).concat(1) as [number, number, number, number]
  const rgba = name.match(/^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/)
  if (rgba) return [Number(rgba[1]) / 255, Number(rgba[2]) / 255, Number(rgba[3]) / 255, Number(rgba[4])]
  // Wide colour spaces keep their own notation: take the pixel they paint.
  probe.clearRect(0, 0, 1, 1)
  probe.fillRect(0, 0, 1, 1)
  return Array.from(probe.getImageData(0, 0, 1, 1).data, (v) => v / 255) as [number, number, number, number]
}
