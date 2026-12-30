/**
 * Colour-ramp stops — the ONE reader of `params.stops`, shared by Color Ramp
 * (color-ramp.ts), Gradient (pattern/gradient.ts) and the ramp editor
 * (components/ColorRampEditor.tsx), so all three see the same stops with the
 * same ids.
 *
 * Everything a drag moves is a runtime uniform: each stop's colour, position and
 * midpoint (hidden params, see stopParams). Only what shapes the code is
 * compile-time: the stops' order, which of them share a place, which have a
 * midpoint (stopsStructure), and the interpolation mode.
 *
 * The colours are also embed knobs (`<node>-stop-<n>`) a host can set at 60 Hz,
 * alpha included. `params.stops` stays the single source of truth in the editor.
 *
 * Stop ids are stable and never reused, exactly like Stack layer ids
 * (stack.ts): they become uniform-name fragments, so they are alphanumeric and
 * unique within the node. Files saved before stops had ids resolve
 * deterministically by STORED array index (`s0`, `s1`, …), so an old file maps
 * to the same uniforms on every load.
 */
import type { NodeParameter } from '../types'
import { variable, call, declare, assign, literal, binary, type IRExpr, type IRStmt } from '../../compiler/ir/types'

export type Rgba = [number, number, number, number]

/** A stop as stored in `params.stops`. `id` is absent in files saved before stop ids. */
export interface ColorStop {
  id?: string
  position: number
  /** RGB (legacy, alpha defaults to 1) or RGBA. */
  color: [number, number, number] | Rgba
  mid?: number
}

/** A stop as codegen and the editor see it: always an id, always RGBA. */
export interface RampStop {
  id: string
  position: number
  color: Rgba
  /** Where the blend to the NEXT stop is halfway, 0-1 of the way there. Absent = 0.5, in the middle. */
  mid?: number
}

export const INTERPOLATIONS = ['smooth', 'linear', 'constant'] as const
export type Interpolation = (typeof INTERPOLATIONS)[number]

/** How close to a stop its midpoint may come. */
export const MID_RANGE = [0.05, 0.95] as const
/** Stops closer than this share a place: a hard edge. */
const SAME_PLACE = 0.0001

/** Ids become GLSL/WGSL identifier fragments (uniform names), so stay alnum. */
const ID_RE = /^[A-Za-z0-9]+$/

/** What a missing or unusable stop list renders as: black → white. */
export const DEFAULT_RAMP_STOPS: readonly RampStop[] = [
  { id: 's0', position: 0, color: [0, 0, 0, 1] },
  { id: 's1', position: 1, color: [1, 1, 1, 1] },
]

/** A stored midpoint, or undefined for one in the middle (nothing to store, nothing to compile). */
function toMid(v: unknown): number | undefined {
  if (!isNum(v)) return undefined
  const mid = Math.min(MID_RANGE[1], Math.max(MID_RANGE[0], v))
  return Math.abs(mid - 0.5) < 0.0005 ? undefined : mid
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * RGBA from a stored colour: a 4-tuple as is, anything else as its RGB with
 * alpha 1 — the exact rule codegen has always used for legacy 3-tuples.
 */
function toRgba(color: unknown): Rgba | null {
  if (!Array.isArray(color) || color.length < 3) return null
  if (!isNum(color[0]) || !isNum(color[1]) || !isNum(color[2])) return null
  if (color.length === 4) return isNum(color[3]) ? [color[0], color[1], color[2], color[3]] : null
  return [color[0], color[1], color[2], 1]
}

/**
 * The node's stops in STORED order, every one with an id and an RGBA colour.
 * Unusable entries are dropped; fewer than two usable stops (or a missing /
 * non-array value) falls back to DEFAULT_RAMP_STOPS, as codegen always has.
 *
 * Id resolution is a pure function of the stored array: an entry keeps its own
 * id when it is alphanumeric and not already taken by an earlier entry;
 * otherwise it gets `s<stored index>` (with a deterministic suffix in the
 * unlikely case another entry already owns that id).
 */
export function normalizeStops(raw: unknown): RampStop[] {
  if (!Array.isArray(raw)) return DEFAULT_RAMP_STOPS.map(cloneStop)
  const parsed: Array<{ index: number; id?: string; position: number; color: Rgba; mid?: number }> = []
  const taken = new Set<string>()
  raw.forEach((item, index) => {
    if (!item || typeof item !== 'object') return
    const s = item as Record<string, unknown>
    const color = toRgba(s.color)
    if (!isNum(s.position) || !color) return
    const own = typeof s.id === 'string' && ID_RE.test(s.id) && !taken.has(s.id) ? s.id : undefined
    if (own) taken.add(own)
    const mid = toMid(s.mid)
    parsed.push({ index, id: own, position: s.position, color, ...(mid !== undefined && { mid }) })
  })
  if (parsed.length < 2) return DEFAULT_RAMP_STOPS.map(cloneStop)
  return parsed.map(({ index, id: own, ...stop }) => {
    if (own) return { id: own, ...stop }
    let id = `s${index}`
    for (let k = 2; taken.has(id); k++) id = `s${index}x${k}`
    taken.add(id)
    return { id, ...stop }
  })
}

function cloneStop(s: RampStop): RampStop {
  return { id: s.id, position: s.position, color: [...s.color] as Rgba }
}

/** Ascending by position; equal positions keep stored order (Array.sort is stable). */
export function sortStops<T extends { position: number }>(stops: readonly T[]): T[] {
  return [...stops].sort((a, b) => a.position - b.position)
}

/** The hidden uniform params that carry one stop's colour, position and midpoint. */
export const stopParamId = (id: string) => `stop_${id}`
export const stopPositionId = (id: string) => `stoppos_${id}`
export const stopMidId = (id: string) => `stopmid_${id}`

/** The power that puts t = `mid` halfway: mid ^ k = 0.5, the rule of CSS colour hints. */
const midPower = (mid: number) => Math.log(0.5) / Math.log(mid)

/**
 * The hidden uniform params of both ramp nodes, appended after their static
 * ones by `dynamicParams`, in ascending position order: every stop's colour,
 * then the positions and midpoints. Each default IS the stop's own value and
 * nothing writes these ids into `node.data.params`, so `params.stops` stays the
 * only stored copy. The colours are embed knobs (`<node>-stop-<n>`, from
 * `label` and `knobMeta`); positions and midpoints are not, since a host could
 * put them out of the order the code was built for.
 */
export function stopParams(params: Record<string, unknown>): NodeParameter[] {
  const stops = sortStops(normalizeStops(params.stops))
  const inner = (id: string, value: number): NodeParameter =>
    ({ id, label: id, type: 'float', default: value, hidden: true, updateMode: 'uniform', knob: false })
  return [
    ...stops.map((s, n): NodeParameter => ({
      id: stopParamId(s.id),
      label: `Stop ${n}`,
      type: 'color',
      default: [...s.color] as Rgba,
      hidden: true,
      updateMode: 'uniform',
      knobMeta: { group: 'stops', index: n, position: s.position },
    })),
    ...stops.map((s) => inner(stopPositionId(s.id), s.position)),
    ...stops.flatMap((s) => (s.mid === undefined ? [] : [inner(stopMidId(s.id), midPower(s.mid))])),
  ]
}

const sharesPlace = (a: RampStop, b: RampStop) => Math.abs(b.position - a.position) < SAME_PLACE

/** What of a stop list the shader code depends on (NodeParameter.structure): the rest are uniforms. */
export function stopsStructure(raw: unknown): unknown {
  const stops = sortStops(normalizeStops(raw))
  return stops.map((s, i) => [s.id, i > 0 && sharesPlace(stops[i - 1], s), s.mid !== undefined])
}

/** The `stops` param of both ramp nodes. */
export const STOPS_PARAM: NodeParameter = {
  id: 'stops', label: 'Stops', type: 'float', default: 0, hidden: true, updateMode: 'recompile', structure: stopsStructure,
}

/**
 * The uniform one of a stop's values is read from. The compilers resolve every
 * dynamic param into `inputs` before calling glsl()/ir(); a missing entry means
 * the param set and the codegen disagree, which must fail loudly rather than
 * bake a stale or default value.
 */
function uniformOf(inputs: Record<string, string>, paramId: string, nodeType: string): IRExpr {
  const name = inputs[paramId]
  if (!name) throw new Error(`${nodeType}: no uniform resolved for "${paramId}"`)
  return variable(name)
}

/**
 * The colour at `t`, declared as vec4 `out`: the first stop's colour, then one mix() towards each
 * further stop. Both ramp nodes and both languages use this one emitter (glsl() lowers the same
 * statements). The editor's bar draws the same steps on the CPU: `rampColor`.
 */
export function rampStatements(
  inputs: Record<string, string>, params: Record<string, unknown>, t: string, out: string, nodeType: string,
): IRStmt[] {
  const mode = (params.interpolation as Interpolation) || 'smooth'
  const stops = sortStops(normalizeStops(params.stops))
  const at = variable(t), zero = literal('float', 0), one = literal('float', 1)
  const color = (s: RampStop) => uniformOf(inputs, stopParamId(s.id), nodeType)
  const position = (s: RampStop) => uniformOf(inputs, stopPositionId(s.id), nodeType)

  const statements: IRStmt[] = [declare(out, 'vec4', color(stops[0]))]
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1], b = stops[i]
    let factor: IRExpr
    if (sharesPlace(a, b) || (mode !== 'smooth' && mode !== 'linear')) {
      factor = call('step', [position(b), at], 'float')
    } else if (mode === 'smooth' && a.mid === undefined) {
      factor = call('smoothstep', [position(a), position(b), at], 'float')
    } else {
      const way = binary('/', binary('-', at, position(a), 'float'), binary('-', position(b), position(a), 'float'), 'float')
      factor = call('clamp', [way, zero, one], 'float')
      if (a.mid !== undefined) factor = call('pow', [factor, uniformOf(inputs, stopMidId(a.id), nodeType)], 'float')
      if (mode === 'smooth') factor = call('smoothstep', [zero, one, factor], 'float')
    }
    statements.push(assign(out, call('mix', [variable(out), color(b), factor], 'vec4')))
  }
  return statements
}

/** The colour the shader gives at `t`, for drawing the ramp in the editor. `stops` in ascending order. */
export function rampColor(stops: readonly RampStop[], mode: Interpolation, t: number): Rgba {
  let i = stops.length - 1
  while (i > 0 && t < stops[i].position) i--
  const a = stops[i], b = stops[i + 1]
  if (!b || mode === 'constant' || t < a.position) return [...a.color]
  let f = (t - a.position) / (b.position - a.position)
  if (a.mid !== undefined) f = f ** midPower(a.mid)
  if (mode === 'smooth') f = f * f * (3 - 2 * f)
  return a.color.map((v, k) => v + (b.color[k] - v) * f) as Rgba
}

/** A fresh stop id: alphanumeric (it becomes part of uniform names), unused on this node. */
export function newStopId(taken: ReadonlySet<string>, random: () => number = Math.random): string {
  for (;;) {
    const id = `s${Math.floor(random() * 36 ** 6).toString(36).padStart(6, '0')}`
    if (!taken.has(id)) return id
  }
}
