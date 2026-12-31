/**
 * What the gradient editor does to a list of stops, offline: moving, adding, reversing, spacing,
 * presets, pins side by side, and gradients to text and back.
 *
 * Run: npm run verify:ramp-edit
 */
import { test, run, assert, assertClose } from './blur-bakeoff/lib/test-util'
import { INTERPOLATIONS, rampColor, type Interpolation, type RampStop, type Rgba } from '../src/nodes/color/ramp-stops'
import { addStop, leaveCopy, moveStop, pinPlaces, removeStop, reverseStops, spaceEvenly, withMid } from '../src/nodes/color/ramp-edit'
import { MAX_STOPS, colorHex, hexColor, parseRamp, rampCss, rampText } from '../src/nodes/color/ramp-text'
import { RAMP_PRESETS, rampPreset, rampPresetName } from '../src/nodes/color/ramp-presets'

/** Stands in for the browser's reader: hex, rgb(), hsl() in one form, and a few names. */
const NAMES: Record<string, string> = { red: 'FF0000', gold: 'FFD700', tomato: 'FF6347', black: '000000', 'hsl(120, 100%, 50%)': '00FF00' }
const color = (t: string): Rgba | null => {
  const hex = t.match(/^#([\da-f]{6}(?:[\da-f]{2})?)$/i)?.[1] ?? NAMES[t.toLowerCase()]
  if (hex) return hexColor(hex)
  const short = t.match(/^#([\da-f])([\da-f])([\da-f])$/i)
  if (short) return hexColor(short.slice(1).map((c) => c + c).join(''))
  const n = t.match(/^rgba?\((.*)\)$/i)?.[1].split(/[\s,/]+/).map(Number)
  return n && n.length >= 3 && n.every(Number.isFinite) ? [n[0] / 255, n[1] / 255, n[2] / 255, n[3] ?? 1] : null
}
const read = (text: string, mode: Interpolation = 'smooth') => parseRamp(text, color, mode)
const show = (stops: readonly RampStop[]) => stops.map((s) => `${colorHex(s.color)}@${s.position}${s.mid === undefined ? '' : `~${s.mid}`}`).join(' ')
const same = (got: string, want: string) => assert(got === want, `\n    got  ${got}\n    want ${want}`)
const fails = (text: string) => { try { read(text) } catch (e) { return (e as Error).message } return 'read it' }
const S = (id: string, position: number, hex: string, mid?: number): RampStop => ({ id, position, color: hexColor(hex), ...(mid !== undefined && { mid }) })
const ids = (stops: readonly RampStop[]) => stops.map((s) => s.id).join('')
const four = [S('a', 0, '2B1B6B'), S('b', 0.3, 'B5338A'), S('c', 0.7, 'FF6F61'), S('d', 1, 'FFC371')]
const ts = Array.from({ length: 501 }, (_, i) => i / 500)

// ── Text ──
test('a CSS gradient: angle, shape, places, no places, two places, hints', () => {
  same(show(read('linear-gradient(90deg, #020024 0%, #090979 35%, #00d4ff 100%)')), '#020024@0 #090979@0.35 #00D4FF@1')
  same(show(read('background: radial-gradient(circle at 50% 50%, red, gold, tomato);')), '#FF0000@0 #FFD700@0.5 #FF6347@1')
  same(show(read('linear-gradient(to right, red 0% 20%, gold 20% 100%)')), '#FF0000@0 #FF0000@0.2 #FFD700@0.2 #FFD700@1')
  same(show(read('linear-gradient(red 0%, 30%, gold 100%)')), '#FF0000@0~0.3 #FFD700@1')
  same(show(read('linear-gradient(red, 10%, gold 40%, tomato)')), '#FF0000@0~0.25 #FFD700@0.4 #FF6347@1')
  same(show(read('linear-gradient(rgba(255, 0, 0, 0.5) 10%, hsl(120, 100%, 50%) 90%)')), '#FF000080@0.1 #00FF00@0.9')
  same(show(read('linear-gradient(red, gold), url(tomato.png)')), '#FF0000@0 #FFD700@1')
})
test('places never run backwards, and stay on the bar', () => {
  same(show(read('red -20%, gold 60%, tomato 40%, black 150%')), '#FF0000@0 #FFD700@0.6 #FF6347@0.6 #000000@1')
})
test('lists of colours: commas, spaces, lines, bare hex, quotes and brackets', () => {
  const want = '#264653@0 #2A9D8F@0.5 #E9C46A@1'
  for (const text of ['#264653, #2a9d8f, #e9c46a', '#264653 #2a9d8f #e9c46a', '264653\n2a9d8f\ne9c46a', '["#264653", "#2a9d8f", "#e9c46a"]', "'264653','2a9d8f','e9c46a'", 'rgb(38,70,83) rgb(42 157 143) #e9c46a']) same(show(read(text)), want)
})
test('a Coolors link', () => {
  same(show(read('https://coolors.co/ffbe0b-fb5607-ff006e')), '#FFBE0B@0 #FB5607@0.5 #FF006E@1')
  same(show(read('https://coolors.co/palette/ffbe0b-fb5607-ff006e')), '#FFBE0B@0 #FB5607@0.5 #FF006E@1')
})
test('SVG stops, as attributes and as a style', () => {
  same(show(read('<linearGradient id="g"><stop offset="0%" stop-color="#ff0000"/><stop offset=".25" stop-color="gold" stop-opacity="0.5"/><stop offset="1" style="stop-color:#6366f1;stop-opacity:.2"/></linearGradient>')),
    '#FF0000@0 #FFD70080@0.25 #6366F133@1')
})
test('text that is not a gradient says why', () => {
  same(fails('tomato, gold, nice'), '“nice” is not a colour')
  same(fails('linear-gradient(90deg, red, blurple 50%, gold)'), '“blurple” is not a colour')
  same(fails('  '), 'Nothing to read')
  same(fails('#ff0000'), 'Needs at least two colours')
  same(fails('<stop offset="0" stop-color="nope"/>'), '“nope” is not a colour')
  same(fails(Array(MAX_STOPS + 1).fill('red').join(',')), `Too many colours (up to ${MAX_STOPS})`)
})
test('what is written reads back the same, midpoints and see-through colours too', () => {
  const stops = [S('a', 0, '2B1B6B', 0.8), S('b', 0.25, 'FF6F6180'), S('c', 0.25, 'FFFFFF', 0.2), S('d', 0.9, '3FD0C900')]
  same(rampText(stops), '#2B1B6B 0%, 20%, #FF6F6180 25%, #FFFFFF 25%, 38%, #3FD0C900 90%')
  same(show(read(rampText(stops))), show(stops))
  same(show(read(rampCss(stops, 'linear'))), show(stops))
})
test('Constant is copied as bands, which come back as one stop each', () => {
  const stops = [S('a', 0.1, '2B1B6B'), S('b', 0.4, 'FF6F61'), S('c', 0.7, 'FFC371')]
  same(rampCss(stops, 'constant'), 'linear-gradient(90deg, #2B1B6B 0% 40%, #FF6F61 40% 70%, #FFC371 70% 100%)')
  const bands = read(rampCss(stops, 'constant')), back = read(rampCss(stops, 'constant'), 'constant')
  same(show(back), '#2B1B6B@0 #FF6F61@0.4 #FFC371@0.7')
  for (const t of ts) {
    same(colorHex(rampColor(back, 'constant', t)), colorHex(rampColor(stops, 'constant', t)))
    // CSS draws the bands with a linear blend.
    if (t < 1) same(colorHex(rampColor(bands, 'linear', t)), colorHex(rampColor(stops, 'constant', t)))
  }
})
test('every reading gets its own ids, never one that was there before', () => {
  const old = read('red, gold'), next = parseRamp('red, gold', color, 'smooth', old)
  assert(new Set([...old, ...next].map((s) => s.id)).size === 4, ids([...old, ...next]))
})

// ── Moving ──
test('stops stay in order when one passes another', () => {
  same(ids(moveStop(four, 'b', 0.8)), 'acbd')
  same(ids(moveStop(four, 'd', 0)), 'adbc')
  assert(moveStop(four, 'b', 2)[3].position === 1 && moveStop(four, 'b', -1).find((s) => s.id === 'b')!.position === 0, 'left the bar')
})
test('in the same place, a stop lands on the side it came from', () => {
  same(ids(moveStop(four, 'b', 0.7, 0.69)), 'abcd')
  same(ids(moveStop(four, 'b', 0.7, 0.71)), 'acbd')
  same(ids(moveStop(four, 'd', 0.7, 0.71)), 'abcd')
  same(ids(moveStop(four, 'd', 0.7, 0.69)), 'abdc')
})

// ── Adding and removing ──
test('a new stop takes the colour that is there; without midpoints, Linear and Constant do not change', () => {
  for (const mode of INTERPOLATIONS) for (const p of [0, 0.111, 0.3, 0.55, 1]) {
    const added = addStop(four, mode, p)!, s = added.stops.find((x) => x.id === added.id)!
    assert(added.stops.length === 5 && s.mid === undefined, 'not one plain stop more')
    same(colorHex(s.color), colorHex(rampColor(four, mode, s.position)))
    if (mode !== 'smooth') for (const t of ts) for (let k = 0; k < 4; k++) assertClose(rampColor(added.stops, mode, t)[k], rampColor(four, mode, t)[k], 0.006, `${mode} at ${t}`)
  }
})
test('a stop added beside a shifted midpoint keeps the blend', () => {
  for (const mid of [0.2, 0.8]) for (const p of [0.2, 0.5, 0.75]) {
    const two = [S('a', 0, '000000', mid), S('b', 1, 'FFFFFF')], { stops } = addStop(two, 'linear', p)!
    const off = Math.max(...ts.map((t) => Math.abs(rampColor(stops, 'linear', t)[0] - rampColor(two, 'linear', t)[0])))
    const plain = Math.max(...ts.map((t) => Math.abs(rampColor(stops.map((s) => withMid(s, 0.5)), 'linear', t)[0] - rampColor(two, 'linear', t)[0])))
    assert(off < 0.05 && off < plain, `midpoint ${mid}, stop at ${p}: off by ${off.toFixed(3)}, without its care ${plain.toFixed(3)}`)
  }
})
test('two stops always remain, and there is an upper limit', () => {
  same(ids(removeStop(four, 'b')), 'acd')
  assert(removeStop(four.slice(0, 2), 'a').length === 2, 'one stop left')
  const full = Array.from({ length: MAX_STOPS }, (_, i) => S(`s${i}`, i / (MAX_STOPS - 1), 'FF0000'))
  assert(addStop(full, 'smooth', 0.5) === null && leaveCopy(full, 's3').length === MAX_STOPS, 'over the limit')
})
test('a copy stays behind under the stop that is dragged away', () => {
  const list = leaveCopy(four, 'c')
  assert(list.length === 5 && list[3].id === 'c' && list[2].id !== 'c' && list[2].position === 0.7, show(list))
  same(colorHex(list[2].color), colorHex(list[3].color))
  assert(list[2].color !== list[3].color, 'both share one colour')
})

// ── The whole gradient ──
test('Reverse mirrors the picture in every interpolation, and twice is back again', () => {
  const stops = [S('a', 0, '2B1B6B'), S('b', 0.3, 'B5338A'), S('c', 0.7, 'FF6F61'), S('d', 0.9, 'FFC371')]
  for (const mode of INTERPOLATIONS) {
    const back = reverseStops(stops, mode)
    for (const t of ts) {
      // The edges of bands belong to the band on the right.
      if (mode === 'constant' && stops.some((s) => Math.abs(1 - t - s.position) < 0.002)) continue
      const a = rampColor(back, mode, t), b = rampColor(stops, mode, 1 - t)
      for (let k = 0; k < 4; k++) assertClose(a[k], b[k], 0.004, `${mode} at ${t}`)
    }
    const twice = reverseStops(back, mode)
    if (mode !== 'constant') same(show(twice), show(stops))
  }
})
test('Reverse takes midpoints along: halfway stays halfway', () => {
  const stops = [S('a', 0, '2B1B6B', 0.8), S('b', 0.3, 'B5338A'), S('c', 0.7, 'FF6F61', 0.3), S('d', 0.9, 'FFC371')]
  const back = reverseStops(stops, 'linear')
  same(show(back), '#FFC371@0.1~0.7 #FF6F61@0.3 #B5338A@0.7~0.2 #2B1B6B@1')
  for (const t of [0.24, 0.76]) for (let k = 0; k < 4; k++) assertClose(rampColor(back, 'linear', 1 - t)[k], rampColor(stops, 'linear', t)[k], 0.001, `at ${t}`)
  same(show(reverseStops(back, 'linear')), show(stops))
})
test('Space evenly: equal steps, or equal bands in Constant, midpoints centred', () => {
  const bunched = [S('a', 0.1, '2B1B6B', 0.8), S('b', 0.15, 'B5338A'), S('c', 0.2, 'FF6F61')]
  same(show(spaceEvenly(bunched, 'smooth')), '#2B1B6B@0 #B5338A@0.5 #FF6F61@1')
  same(show(spaceEvenly(bunched, 'constant')), '#2B1B6B@0 #B5338A@0.333 #FF6F61@0.667')
})
test('a midpoint keeps off the stops, and one in the middle is not stored', () => {
  assert(withMid(four[0], 0).mid === 0.05 && withMid(four[0], 2).mid === 0.95 && !('mid' in withMid({ ...four[0], mid: 0.7 }, 0.5)), 'wrong')
})

// ── Presets ──
test('every preset is known by its name, and the six old ones have their old colours', () => {
  const all = RAMP_PRESETS.flatMap((g) => g.items)
  assert(all.length === 16 && new Set(all.map((p) => p.name)).size === 16, `${all.length} presets`)
  for (const p of all) same(rampPresetName(p.stops) ?? 'none', p.name)
  // As saved by the editor before: three decimals, no ids, no alpha.
  const saved = [[0.039, 0.027, 0.063], [0.165, 0.059, 0.231], [0.416, 0.122, 0.82], [1, 0.416, 0.835], [0.957, 0.725, 0.882]]
  const old = saved.map((c, i): RampStop => ({ id: `s${i}`, position: i / 4, color: [c[0], c[1], c[2], 1] }))
  same(rampPresetName(old) ?? 'none', 'Violet Ember')
  same(rampPresetName(old.map((s, i) => (i === 1 ? withMid(s, 0.7) : s))) ?? 'none', 'none')
  same(rampPresetName(moveStop(rampPreset('Sunset')!.stops, rampPreset('Sunset')!.stops[1].id, 0.36)) ?? 'none', 'none')
})

// ── Pins ──
test('pins in the same place stand side by side, in order, and the held one stays put', () => {
  const at = (...ps: number[]) => ps.map((p, i) => S(`s${i}`, p, 'FF0000'))
  const apart = (x: number[]) => x.every((v, i) => i === 0 || v - x[i - 1] >= 11.4)
  same(pinPlaces(at(0, 0.5, 1), 200, 11.5, 3).join(), '0,100,200')
  const pair = pinPlaces(at(0, 0.5, 0.5, 1), 200, 11.5, 3)
  assert(apart(pair) && Math.abs((pair[1] + pair[2]) / 2 - 100) < 0.1, pair.join())
  const held = pinPlaces(at(0, 0.5, 0.5, 0.51, 1), 200, 11.5, 3, 2)
  assert(apart(held) && held[2] === 100, held.join())
  const corner = pinPlaces(at(0, 0, 0, 0.5, 1, 1), 200, 11.5, 3)
  assert(apart(corner) && corner[0] >= -3.2 && corner[5] <= 203.2, corner.join())
})

await run('ramp-edit')
