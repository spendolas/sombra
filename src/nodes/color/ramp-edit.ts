/**
 * What the gradient editor does to a list of stops. Lists are always in ascending order, so
 * equal places stay in the order they were put, which is the order of the two sides of an edge.
 */
import { MID_RANGE, rampColor, type Interpolation, type RampStop } from './ramp-stops'
import { MAX_STOPS, makeStops } from './ramp-text'

export const roundPlace = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000

/** The stop put at a place. At the same place as another it lands on the side it came `from`. */
export function moveStop(stops: readonly RampStop[], id: string, position: number, from = position): RampStop[] {
  const own = stops.find((s) => s.id === id)
  if (!own) return [...stops]
  const p = roundPlace(position), rest = stops.filter((s) => s !== own)
  const at = rest.findIndex((s) => (from >= p ? s.position > p : s.position >= p))
  rest.splice(at < 0 ? rest.length : at, 0, { ...own, position: p })
  return rest
}

/** One more stop, in the colour the gradient has there. Null when there is no room for more. */
export function addStop(stops: readonly RampStop[], mode: Interpolation, position: number): { stops: RampStop[]; id: string } | null {
  if (stops.length >= MAX_STOPS) return null
  const p = roundPlace(position), i = stops.filter((s) => s.position <= p).length - 1
  const a = stops[i], b = stops[i + 1]
  const [added] = makeStops([{ position: p, color: rampColor(stops, mode, p) }], stops)
  if (a?.mid !== undefined && b && p > a.position && p < b.position) {
    // Both halves keep the curve of the shifted midpoint: the left one by keeping the midpoint, the
    // right one by putting its own where the curve is halfway from here to the next colour.
    const power = Math.log(0.5) / Math.log(a.mid), here = (p - a.position) / (b.position - a.position)
    const half = ((1 + here ** power) / 2) ** (1 / power)
    added.mid = clampMid((half - here) / (1 - here))
  }
  return { stops: [...stops.slice(0, i + 1), added, ...stops.slice(i + 1)], id: added.id }
}

export const removeStop = (stops: readonly RampStop[], id: string) =>
  stops.length > 2 ? stops.filter((s) => s.id !== id) : [...stops]

/** A twin left in a stop's place while the stop itself is dragged away. */
export function leaveCopy(stops: readonly RampStop[], id: string): RampStop[] {
  const i = stops.findIndex((s) => s.id === id)
  if (i < 0 || stops.length >= MAX_STOPS) return [...stops]
  const { position, color, mid } = stops[i]
  const [copy] = makeStops([{ position, color: [...color], ...(mid !== undefined && { mid }) }], stops)
  return [...stops.slice(0, i), copy, ...stops.slice(i)]
}

const clampMid = (mid: number) => Math.round(Math.min(MID_RANGE[1], Math.max(MID_RANGE[0], mid)) * 1000) / 1000

/** The stop with its midpoint moved; one in the middle is not stored. */
export function withMid(stop: RampStop, mid: number): RampStop {
  const { id, position, color } = stop, m = clampMid(mid)
  return m === 0.5 ? { id, position, color } : { id, position, color, mid: m }
}

/** Back to front. In Constant a stop starts a band, so the bands are mirrored. */
export function reverseStops(stops: readonly RampStop[], mode: Interpolation): RampStop[] {
  return stops.map((s, i) => withMid(
    { ...s, position: roundPlace(1 - (mode === 'constant' ? stops[i + 1]?.position ?? 1 : s.position)) },
    1 - (stops[i - 1]?.mid ?? 0.5),
  )).reverse()
}

/** Equal steps from edge to edge, midpoints centred. In Constant every colour gets an equal band. */
export function spaceEvenly(stops: readonly RampStop[], mode: Interpolation): RampStop[] {
  const steps = mode === 'constant' ? stops.length : stops.length - 1
  return stops.map((s, i) => withMid({ ...s, position: roundPlace(i / steps) }, 0.5))
}

/**
 * Where the pins stand, in px. Pins closer than `gap` stand side by side; the held one stays
 * under the pointer and pushes the others.
 */
export function pinPlaces(stops: readonly RampStop[], width: number, gap: number, overhang: number, held = -1): number[] {
  const x = stops.map((s) => s.position * width), last = x.length - 1
  for (let round = 0; round < 60; round++) {
    let moved = false
    for (let i = 1; i <= last; i++) {
      const short = gap - (x[i] - x[i - 1])
      if (short <= 0.05) continue
      moved = true
      if (i === held) x[i - 1] -= short
      else if (i - 1 === held) x[i] += short
      else { x[i - 1] -= short / 2; x[i] += short / 2 }
    }
    if (held < 0) {
      x[0] = Math.max(-overhang, x[0])
      x[last] = Math.min(width + overhang, x[last])
    }
    if (!moved) break
  }
  return x
}
