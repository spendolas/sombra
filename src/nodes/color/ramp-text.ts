/**
 * A gradient as text: written as a list of colours and places or as a CSS gradient, and read from
 * a CSS gradient, a list of colours, a Coolors link or SVG stops. No DOM: the caller brings the
 * reader for CSS colours (utils/css-color.ts in the browser).
 */
import { MID_RANGE, newStopId, type Interpolation, type RampStop, type Rgba } from './ramp-stops'

/** More would be a texture rather than a gradient, and every stop costs two uniforms. */
export const MAX_STOPS = 32

export type ColorReader = (css: string) => Rgba | null

const byte = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255)

/** "#RRGGBB", with the alpha pair only when the colour is see-through. */
export function colorHex(c: Rgba): string {
  const parts = byte(c[3]) === 255 ? c.slice(0, 3) : c
  return '#' + parts.map((v) => byte(v).toString(16).padStart(2, '0')).join('').toUpperCase()
}

/** A colour from six or eight hex digits. */
export function hexColor(digits: string): Rgba {
  const at = (i: number) => parseInt(digits.slice(i, i + 2), 16) / 255
  return [at(0), at(2), at(4), digits.length > 6 ? at(6) : 1]
}

export const sameColor = (a: Rgba, b: Rgba) => a.every((v, k) => byte(v) === byte(b[k]))

/** Stops for a list of colours and places, with fresh ids. */
export function makeStops(items: ReadonlyArray<{ position: number; color: Rgba; mid?: number }>, avoid: readonly RampStop[] = []): RampStop[] {
  const taken = new Set(avoid.map((s) => s.id))
  return items.map((item) => {
    const id = newStopId(taken)
    taken.add(id)
    return { id, ...item }
  })
}

/** A share of the bar as a percentage with at most one decimal. */
export const percent = (v: number) => `${Number((v * 100).toFixed(1))}%`

/** "#2B1B6B 0%, #FFC371 100%". A shifted midpoint is a bare percentage between two stops, as in CSS. */
export function rampText(stops: readonly RampStop[]): string {
  return stops.flatMap((s, i) => {
    const own = `${colorHex(s.color)} ${percent(s.position)}`, next = stops[i + 1]
    return s.mid === undefined || !next ? [own] : [own, percent(s.position + (next.position - s.position) * s.mid)]
  }).join(', ')
}

/** The gradient for a style sheet. Constant is written as bands, since CSS would blend the plain list. */
export function rampCss(stops: readonly RampStop[], mode: Interpolation): string {
  const list = mode !== 'constant' ? rampText(stops) : stops
    .map((s, i) => `${colorHex(s.color)} ${percent(i === 0 ? 0 : s.position)} ${percent(stops[i + 1]?.position ?? 1)}`).join(', ')
  return `linear-gradient(90deg, ${list})`
}

/** Splits at commas that are not inside brackets. */
function splitList(text: string): string[] {
  const parts: string[] = []
  let depth = 0, part = ''
  for (const ch of text) {
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (ch === ',' && depth === 0) { parts.push(part); part = '' } else part += ch
  }
  return [...parts, part].map((p) => p.trim()).filter(Boolean)
}

/** What is inside the first "…gradient( )", or null. */
function gradientArguments(text: string): string | null {
  const start = text.match(/gradient\(/i)
  if (!start) return null
  const from = start.index! + start[0].length
  let depth = 1, i = from
  for (; i < text.length && depth > 0; i++) depth += text[i] === '(' ? 1 : text[i] === ')' ? -1 : 0
  return text.slice(from, depth === 0 ? i - 1 : i)
}

interface Item { color: Rgba; position?: number }
interface Hint { hint: number }

const notAColor = (text: string) => new Error(`“${text.length > 24 ? text.slice(0, 24) + '…' : text}” is not a colour`)

function readSvgStops(text: string, color: ColorReader): Item[] {
  return [...text.matchAll(/<stop\b[^>]*>/gi)].map(([tag]) => {
    const get = (name: string) => tag.match(new RegExp(`[\\s"';]${name}\\s*[=:]\\s*["']?\\s*([^"';>]+)`, 'i'))?.[1].trim()
    const name = get('stop-color') ?? 'black', c = color(name), offset = get('offset') ?? '0'
    if (!c) throw notAColor(name)
    const opacity = get('stop-opacity') ?? '1'
    c[3] *= parseFloat(opacity) / (opacity.endsWith('%') ? 100 : 1)
    return { color: c, position: parseFloat(offset) / (offset.endsWith('%') ? 100 : 1) }
  })
}

function readList(text: string, color: ColorReader): Array<Item | Hint> {
  const inside = gradientArguments(text)
  let parts = splitList(inside ?? text)
  // Colours one per line or with only spaces between them.
  if (inside === null && parts.length < 2) parts = text.match(/[a-z]+\([^)]*\)|[^\s,;|]+/gi) ?? []
  const items: Array<Item | Hint> = []
  parts.forEach((part, i) => {
    const hint = part.match(/^(-?[\d.]+)%$/)
    if (hint && items.length > 0) { items.push({ hint: Number(hint[1]) / 100 }); return }
    const [, name, places] = part.match(/^(.*?)((?:\s+-?[\d.]+%?){0,2})$/s)!
    const c = color(/^([\da-f]{6}|[\da-f]{8})$/i.test(name) ? `#${name}` : name)
    // A CSS gradient may start with its angle or shape.
    if (!c && i === 0 && inside !== null) return
    if (!c) throw notAColor(name)
    const at = (places.match(/-?[\d.]+%?/g) ?? []).map((p) => parseFloat(p) / (p.endsWith('%') || Number(p) > 1 ? 100 : 1))
    items.push({ color: c, position: at[0] })
    if (at.length > 1) items.push({ color: c, position: at[1] })
  })
  return items
}

/**
 * The stops a text describes, in order and with fresh ids. Places that are not given are spread
 * evenly, and never go backwards, as in CSS. Throws an Error to show the user.
 */
export function parseRamp(text: string, color: ColorReader, mode: Interpolation, avoid: readonly RampStop[] = []): RampStop[] {
  const svg = /<stop\b/i.test(text)
  const t = (svg ? text : text.replace(/["'[\]]/g, '')).trim().replace(/;$/, '')
  if (!t) throw new Error('Nothing to read')
  const coolors = t.match(/coolors\.co\S*?((?:[\da-f]{6}-)+[\da-f]{6})/i)
  const items = svg ? readSvgStops(t, color)
    : coolors ? coolors[1].split('-').map((hex): Item => ({ color: hexColor(hex) }))
    : readList(t, color)

  const stops = items.filter((item): item is Item => 'color' in item)
  if (stops.length < 2) throw new Error('Needs at least two colours')
  stops[0].position ??= 0
  stops[stops.length - 1].position ??= 1
  for (let i = 1; i < stops.length; i++) {
    if (stops[i].position !== undefined) continue
    const end = stops.findIndex((s, k) => k > i && s.position !== undefined)
    const from = stops[i - 1].position!, step = (stops[end].position! - from) / (end - i + 1)
    for (let k = i; k < end; k++) stops[k].position = from + step * (k - i + 1)
  }
  let last = 0
  let out: Array<{ position: number; color: Rgba; mid?: number }> = stops.map((s) => {
    last = Math.max(last, Math.min(1, s.position!))
    return { position: Math.round(last * 1000) / 1000, color: s.color }
  })
  items.forEach((item, i) => {
    if (!('hint' in item)) return
    const k = stops.indexOf(items[i - 1] as Item), a = out[k], b = out[k + 1]
    if (!a || !b || b.position <= a.position) return
    const mid = Math.min(MID_RANGE[1], Math.max(MID_RANGE[0], (item.hint - a.position) / (b.position - a.position)))
    if (Math.abs(mid - 0.5) > 0.0005) a.mid = Math.round(mid * 1000) / 1000
  })
  // Bands written with both their edges are one stop each in Constant.
  if (mode === 'constant') {
    const bands = out.filter((s, i) => i === 0 || !sameColor(s.color, out[i - 1].color))
    if (bands.length > 1) out = bands
  }
  if (out.length > MAX_STOPS) throw new Error(`Too many colours (up to ${MAX_STOPS})`)
  return makeStops(out, avoid)
}
