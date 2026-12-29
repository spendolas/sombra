/**
 * Regression gate for the SRT single-source op-list (src/compiler/ir/srt.ts).
 * (docs/research/2026-08-20-srt-api-design-spec.md — see its decision log.)
 *
 * ONE STORAGE model: srt_translateX/Y always store the WORLD-frame offset and
 * the shader has exactly ONE translate semantic (translate applied in the world
 * frame, before the anchor/scale/rotate block). The Offset Space param
 * ('world'/'node') is a VIEW/edit mode that never reaches codegen. This gate
 * asserts:
 *   A. single source — GLSL and WGSL emit the SAME op order (only syntax differs).
 *   B. single semantic — translate lands in the opening decl and is applied
 *      exactly ONCE (the retired node-frame application after rotate is gone).
 *   C. emit is byte-pinned to the canonical world lowering.
 *   D. exposeTranslateSpace reaches node params for exactly the exposed nodes,
 *      with World/node values, default world.
 *   E. frame conversions (edit layer + migration math): known numeric case +
 *      world↔node round-trips, including non-uniform scale.
 *   F. load-time migration (srt-migration.ts): pre-one-storage saves convert
 *      ('convert' mode), localStorage stamps without touching values
 *      ('stamp-only'), canonical saves untouched (idempotent), hand-rolled SRT
 *      types untouched, and the migrating-type list cannot drift from the
 *      registry's spatial configs.
 *
 * Run: npx tsx scripts/verify-srt.ts
 */
import type { Node } from '@xyflow/react'
import { emitSRT, normalizeTranslateSpace, worldOffsetToNode, nodeOffsetToWorld } from '../src/compiler/ir/srt'
import type { IRSpatialTransform } from '../src/compiler/ir/types'
import type { NodeData } from '../src/nodes/types'
import { ALL_NODES, initializeNodeLibrary } from '../src/nodes/index'
import { migrateOffsetSpace, FRAMEWORK_SPATIAL_TRANSLATE_TYPES } from '../src/utils/srt-migration'
import { importFromFile, exportToFile, encodeCompactHash, decodeCompactHash } from '../src/utils/sombra-file'
import { resolveSRT } from '../src/compiler/ir/srt-resolve'
import pako from 'pako'
import { getSpatialParams } from '../src/nodes/types'
import { nodeRegistry } from '../src/nodes/registry'
import { defaultParams } from '../src/nodes/default-params'
import { compileGraph } from '../src/compiler/glsl-generator'
import { compileGraphIR } from '../src/compiler/ir-compiler'
import { compileNodePreview } from '../src/compiler/subgraph-compiler'
import { compileNodePreviewIR } from '../src/compiler/ir-subgraph-compiler'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`  ${cond ? '[PASS]' : '[FAIL]'} ${name}${cond ? '' : ` — ${detail}`}`)
  if (!cond) failures++
}
const approx = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps

const full = (): IRSpatialTransform => ({
  coordsVar: 'C', outputVar: 'V',
  scaleUniform: 'S', rotateUniform: 'R',
  translateXUniform: 'TX', translateYUniform: 'TY',
})

/** Tag each line by which op it is, so GLSL and WGSL can be compared structurally. */
function ops(lines: string[]): string[] {
  return lines.map((l) => {
    if (/TX/.test(l) && /C\b/.test(l)) return 'start+translate' // world decl includes translate
    if (/=\s*C\b/.test(l) || /=\s*C /.test(l)) return 'start'
    if (/-= u_anchor/.test(l)) return 'subAnchor'
    if (/\/=/.test(l)) return 'scale'
    if (/_rad/.test(l) && /0\.01745329/.test(l)) return 'rotate:rad'
    if (/cos\(/.test(l)) return 'rotate:cs'
    if (/\.x \* V_c/.test(l)) return 'rotate:apply'
    if (/TX/.test(l)) return 'translate'
    if (/\+= u_anchor/.test(l)) return 'addAnchor'
    return 'other'
  })
}

console.log('\nA. single source — GLSL and WGSL emit the same op order')
{
  const g = ops(emitSRT(full(), 'glsl'))
  const w = ops(emitSRT(full(), 'wgsl'))
  check('op order identical across backends', JSON.stringify(g) === JSON.stringify(w), `glsl=${g} wgsl=${w}`)
}

console.log('\nB. single semantic — translate applied once, in the opening decl')
{
  const lines = emitSRT(full(), 'wgsl')
  check('translate in the opening decl (world frame, before subAnchor)', /TX/.test(lines[0]) && /C\b/.test(lines[0]))
  const translateLines = lines.filter((l) => /TX/.test(l))
  check('translate applied exactly ONCE (node-frame application retired)', translateLines.length === 1,
    `found ${translateLines.length}: ${JSON.stringify(translateLines)}`)
  const cosIdx = lines.findIndex((l) => /cos\(/.test(l))
  check('no translate after rotate', !lines.some((l, i) => i > cosIdx && /TX/.test(l)))
}

console.log('\nC. emit byte-pinned to the canonical world lowering')
{
  const expected = [
    'var V: vec2f = C - vec2f(TX, -(TY)) / (u_frame_scale * u_ref_size);',
    'V -= u_anchor;',
    'V /= vec2f(S);',
    'let V_rad: f32 = R * 0.01745329;',
    'let V_c: f32 = cos(V_rad); let V_s: f32 = sin(V_rad);',
    'V = vec2f(V.x * V_c - V.y * V_s, V.x * V_s + V.y * V_c);',
    'V += u_anchor;',
  ]
  const got = emitSRT(full(), 'wgsl')
  check('WGSL matches the canonical world lines', JSON.stringify(got) === JSON.stringify(expected),
    `\n    got: ${JSON.stringify(got)}\n    exp: ${JSON.stringify(expected)}`)
}

console.log('\nD. the coords view is GLOBAL — no node carries an Offset Space param')
// The World/node view lives on settingsStore.gizmoView (GizmoViewControl),
// decoupled from nodes. A node param reappearing here means the retired
// per-node control leaked back in.
{
  for (const n of ALL_NODES) {
    const p = n.params?.find((x) => x.id === 'srt_translateSpace')
    if (p) check(`${n.type}: must not carry srt_translateSpace`, false, 'the view is global (gizmoView)')
  }
  check('no node declares srt_translateSpace', ALL_NODES.every((n) => !n.params?.some((x) => x.id === 'srt_translateSpace')))
  check("normalize('screen') === 'world' (legacy alias)", normalizeTranslateSpace('screen') === 'world')
  check("normalize('local') === 'node' (legacy alias)", normalizeTranslateSpace('local') === 'node')
  check("normalize(undefined) === 'world' (default)", normalizeTranslateSpace(undefined) === 'world')
}

console.log('\nE. frame conversions (view/edit + migration math)')
{
  // Known case (live-verified in the renderer sandbox): rot 30°, scale 1,
  // world (120, 0) reads as node (103.92, −60).
  const n = worldOffsetToNode(120, 0, 30, 1, 1)
  check('world (120,0) @ rot30 → node (103.92, −60)', approx(n.tx, 103.92, 0.01) && approx(n.ty, -60, 0.01),
    `got (${n.tx}, ${n.ty})`)
  const w = nodeOffsetToWorld(n.tx, n.ty, 30, 1, 1)
  check('…and round-trips back to (120, 0)', approx(w.tx, 120) && approx(w.ty, 0), `got (${w.tx}, ${w.ty})`)
  // Non-uniform scale round-trip (uv_transform uses scaleXY)
  const w2 = nodeOffsetToWorld(10, 0, 90, 2, 3)
  const n2 = worldOffsetToNode(w2.tx, w2.ty, 90, 2, 3)
  check('non-uniform scale round-trips (10,0) @ rot90 sx2 sy3', approx(n2.tx, 10) && approx(n2.ty, 0),
    `world=(${w2.tx},${w2.ty}) back=(${n2.tx},${n2.ty})`)
  // Degenerate scale must not produce non-finite view values
  const g = worldOffsetToNode(50, 20, 45, 0, 0)
  check('degenerate scale view is finite', Number.isFinite(g.tx) && Number.isFinite(g.ty))
}

console.log('\nF. load-time migration (srt-migration.ts)')
{
  const mk = (type: string, params: Record<string, unknown>): Node<NodeData> =>
    ({ id: `${type}-t`, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type, params } }) as Node<NodeData>
  const P = (n: Node<NodeData>) => n.data.params as Record<string, unknown>

  // convert mode: missing key = main-era node-semantics save → values convert
  {
    const r = migrateOffsetSpace([mk('stripes', { srt_translateX: 120, srt_translateY: 0, srt_rotate: 30, srt_scale: 2 })], 'convert')
    const p = P(r.nodes[0])
    const exp = nodeOffsetToWorld(120, 0, 30, 2, 2)
    check('convert: missing key → offsets converted node→world',
      approx(p.srt_translateX as number, exp.tx) && approx(p.srt_translateY as number, exp.ty),
      `got (${p.srt_translateX}, ${p.srt_translateY}) exp (${exp.tx}, ${exp.ty})`)
    check("convert: missing key → stamped 'world'", p.srt_translateSpace === 'world')
    check('convert: reports migrated', r.migrated === 1)
  }
  // stamp-only mode: values untouched (localStorage rendered world all along)
  {
    const r = migrateOffsetSpace([mk('stripes', { srt_translateX: 120, srt_translateY: 0, srt_rotate: 30, srt_scale: 2 })], 'stamp-only')
    const p = P(r.nodes[0])
    check('stamp-only: values untouched', p.srt_translateX === 120 && p.srt_translateY === 0)
    check("stamp-only: stamped 'world'", p.srt_translateSpace === 'world')
  }
  // legacy 'local' (QA-era node shader semantics) → convert, keep the view as 'node'
  {
    const r = migrateOffsetSpace([mk('dots', { srt_translateX: 120, srt_translateY: 0, srt_rotate: 30, srt_scale: 1, srt_translateSpace: 'local' })], 'stamp-only')
    const p = P(r.nodes[0])
    const exp = nodeOffsetToWorld(120, 0, 30, 1, 1)
    check("'local' → converted even in stamp-only (explicit node semantics)",
      approx(p.srt_translateX as number, exp.tx) && approx(p.srt_translateY as number, exp.ty),
      `got (${p.srt_translateX}, ${p.srt_translateY})`)
    check("'local' → view preserved as 'node'", p.srt_translateSpace === 'node')
  }
  // legacy 'screen' (QA-era world shader semantics) → rename only
  {
    const r = migrateOffsetSpace([mk('noise', { srt_translateX: 40, srt_translateY: 5, srt_scale: 3, srt_translateSpace: 'screen' })], 'convert')
    const p = P(r.nodes[0])
    check("'screen' → values untouched, renamed 'world'",
      p.srt_translateX === 40 && p.srt_translateY === 5 && p.srt_translateSpace === 'world')
  }
  // canonical saves untouched → idempotent
  {
    const canonical = mk('stripes', { srt_translateX: 7, srt_translateY: 8, srt_rotate: 45, srt_scale: 2, srt_translateSpace: 'node' })
    const r = migrateOffsetSpace([canonical], 'convert')
    check('idempotent: canonical save untouched', r.migrated === 0 && r.nodes[0] === canonical)
  }
  // hand-rolled SRT types never migrate
  {
    const reeded = mk('reeded_glass', { srt_translateX: 100, srt_rotate: 45, srt_scale: 2 })
    const r = migrateOffsetSpace([reeded], 'convert')
    check('reeded_glass (hand-rolled SRT) untouched', r.migrated === 0 && r.nodes[0] === reeded)
  }
  // drift gate: the hardcoded list must equal the registry's framework-spatial
  // translate nodes — adding/removing spatial: on a node without updating the
  // migration list fails here.
  {
    const fromRegistry = new Set(
      ALL_NODES.filter((n) => n.spatial?.transforms.some((t) => t === 'translate')).map((n) => n.type),
    )
    const a = [...fromRegistry].sort().join(',')
    const b = [...FRAMEWORK_SPATIAL_TRANSLATE_TYPES].sort().join(',')
    check('migration list matches registry spatial configs', a === b, `registry=[${a}] list=[${b}]`)
  }
}

console.log('\nG. file/share formats route through the migration (version-fingerprinted)')
{
  initializeNodeLibrary()
  const mkFileNode = (id: string, type: string, params: Record<string, unknown>) =>
    ({ id, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type, params } })
  const legacyParams = { srt_translateX: 120, srt_translateY: 0, srt_rotate: 30, srt_scale: 2, width: 40, gap: 40 }
  const expW = nodeOffsetToWorld(120, 0, 30, 2, 2)
  const getP = (nodes: Node<NodeData>[], id: string) => nodes.find((n) => n.id === id)!.data.params as Record<string, unknown>

  // .sombra v2 (pre-one-storage): offsets convert; the defaults merge must not
  // have destroyed the missing-key signal (regression: it did, live).
  {
    const r = importFromFile({ sombra: 2, nodes: [mkFileNode('a', 'stripes', { ...legacyParams })], edges: [] })
    const p = getP(r.nodes, 'a')
    check('.sombra v2: offsets converted node→world',
      approx(p.srt_translateX as number, expW.tx) && approx(p.srt_translateY as number, expW.ty),
      `got (${p.srt_translateX}, ${p.srt_translateY}) exp (${expW.tx}, ${expW.ty})`)
    check(".sombra v2: stamped 'world'", p.srt_translateSpace === 'world')
  }
  // .sombra v3 (one-storage): values untouched
  {
    const r = importFromFile({ sombra: 3, nodes: [mkFileNode('a', 'stripes', { ...legacyParams, srt_translateSpace: 'world' })], edges: [] })
    const p = getP(r.nodes, 'a')
    check('.sombra v3: values untouched', p.srt_translateX === 120 && p.srt_translateY === 0)
  }
  // exportToFile now writes v3
  check('exportToFile writes sombra: 4', exportToFile([], []).sombra === 4)
  // Gradient's Transform did nothing in Stretch before v4: what is left in old saves must not start moving them.
  {
    const srt = { srt_scale: 2, srt_rotate: 30, srt_translateX: 420, srt_translateY: 5, srt_translateSpace: 'world' }
    const load = (sombra: number, params: Record<string, unknown>) => {
      const p = importFromFile({ sombra, nodes: [mkFileNode('a', 'gradient', { ...srt, ...params })], edges: [] }).nodes[0].data.params as Record<string, unknown>
      return [p.srt_scale, p.srt_rotate, p.srt_translateX, p.srt_translateY].join()
    }
    check('v3 Stretch gradient: leftover Transform is reset', load(3, { drawMode: 'stretch' }) === '1,0,0,0')
    check('v3 gradient with no Draw Mode saved is Stretch too', load(3, {}) === '1,0,0,0')
    check('v3 Pinned gradient keeps its Transform', load(3, { drawMode: 'pinned' }) === '2,30,420,5')
    check('v4 Stretch gradient keeps its Transform', load(4, { drawMode: 'stretch' }) === '2,30,420,5')
  }
  // Compact round-trip of a canonical world graph is lossless — the encoder
  // strips default params; v2 decode must NOT misread that as legacy.
  {
    // The encoder keeps only nodes wired to the Fragment Output — include one.
    const nodes = [
      mkFileNode('c', 'stripes', { ...legacyParams, srt_translateSpace: 'world' }),
      mkFileNode('out', 'fragment_output', {}),
    ] as Node<NodeData>[]
    const edges = [{ id: 'e1', source: 'c', target: 'out', sourceHandle: 'color', targetHandle: 'color' }] as never[]
    const r = decodeCompactHash(encodeCompactHash(nodes, edges))
    const p = getP(r.nodes, 'c')
    check('compact v2 round-trip: offsets lossless (no double conversion)',
      p.srt_translateX === 120 && p.srt_translateY === 0 && p.srt_translateSpace === 'world',
      `got (${p.srt_translateX}, ${p.srt_translateY}, ${p.srt_translateSpace})`)
  }
  // Hand-built compact v1 (legacy share URL): stripped default must not mask
  // the missing key — offsets convert.
  {
    const compact = { v: 1, n: [{ i: 'l1', t: 'stripes', p: { srt_translateX: 120, srt_rotate: 30, srt_scale: 2 } }], e: [] }
    const bytes = pako.deflate(new TextEncoder().encode(JSON.stringify(compact)))
    const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const r = decodeCompactHash(b64)
    const p = getP(r.nodes, 'l1')
    check('compact v1: offsets converted node→world',
      approx(p.srt_translateX as number, expW.tx) && approx(p.srt_translateY as number, expW.ty),
      `got (${p.srt_translateX}, ${p.srt_translateY}) exp (${expW.tx}, ${expW.ty})`)
    check("compact v1: stamped 'world'", p.srt_translateSpace === 'world')
  }
}

console.log('\nH. resolveSRT — the gizmo API (all math encapsulated)')
{
  const T: ReadonlyArray<'scale' | 'rotate' | 'translate'> = ['scale', 'rotate', 'translate']
  // world axes are the canvas axes (css y-down, +Y param = up = −y css)
  {
    const r = resolveSRT({ srt_translateSpace: 'world', srt_rotate: 30, srt_scale: 2 }, { transforms: T })
    check('world axes are canvas axes regardless of rotate/scale',
      r.axes.x.x === 1 && r.axes.x.y === 0 && r.axes.y.x === 0 && r.axes.y.y === -1)
  }
  // options.space (the GLOBAL switch) overrides any stored param value
  {
    const r = resolveSRT({ srt_translateSpace: 'node', srt_rotate: 30, srt_scale: 1 }, { transforms: T, space: 'world' })
    check('options.space overrides the stored param (global switch wins)',
      r.space === 'world' && r.axes.x.x === 1 && r.axes.x.y === 0)
  }
  // node axes: rotated content directions; must match the slider conversion math
  {
    const r = resolveSRT({ srt_translateSpace: 'node', srt_rotate: 30, srt_scale: 1 }, { transforms: T })
    const w = nodeOffsetToWorld(1, 0, 30, 1, 1) // css dir = (tx, −ty)
    const len = Math.hypot(w.tx, w.ty)
    check('node X axis == normalized css direction of a node-frame +X offset',
      approx(r.axes.x.x, w.tx / len) && approx(r.axes.x.y, -w.ty / len),
      `axis (${r.axes.x.x}, ${r.axes.x.y}) conv (${w.tx / len}, ${-w.ty / len})`)
    const rw = resolveSRT({ srt_translateSpace: 'world', srt_rotate: 30, srt_scale: 1 }, { transforms: T })
    check('node axes ≠ world axes when rotated (mechanism-engaged)',
      !approx(r.axes.x.x, rw.axes.x.x) || !approx(r.axes.x.y, rw.axes.x.y))
  }
  // Scale handle: 45° from both axes, so it cannot cover an axis tip at any scale.
  // Swept over both views, every coord space and rotations on an uneven canvas.
  {
    const bad: string[] = []
    for (const space of ['world', 'node'] as const) {
      for (const coordSpace of ['auto_uv', 'screen_uv', 'screen_px'] as const) {
        for (const deg of [0, 35, 90, -120, 180]) {
          const r = resolveSRT({ srt_rotate: deg, srt_scale: 1.3 },
            { transforms: T, space, coordSpace, metrics: { cssW: 800, cssH: 450, bufferW: 1600 } })
          const d = r.scaleHandleDir
          const onX = d.x * r.axes.x.x + d.y * r.axes.x.y
          const onY = d.x * r.axes.y.x + d.y * r.axes.y.y
          if (!approx(Math.hypot(d.x, d.y), 1) || !approx(onX, Math.SQRT1_2) || !approx(onY, Math.SQRT1_2)) {
            bad.push(`${space}/${coordSpace}/${deg}°`)
          }
        }
      }
    }
    check('scale handle sits on the diagonal between the axes (never over a tip)', bad.length === 0, bad.join(', '))
  }
  // originOffset: world offset (10,5) → css (10,−5) from the anchor point
  {
    const r = resolveSRT({ srt_translateX: 10, srt_translateY: 5 }, { transforms: T })
    check('originOffset flips Y (params +Y = up, css y-down)', r.originOffset.x === 10 && r.originOffset.y === -5)
  }
  // free drag follows the cursor: css (3,−4) → world (+3, +4)
  {
    const r = resolveSRT({ srt_translateX: 10, srt_translateY: 5 }, { transforms: T })
    const p = r.dragTranslate(3, -4, 'free')
    check('free drag: css (3,−4) → params (13, 9)', p.srt_translateX === 13 && p.srt_translateY === 9,
      `got (${p.srt_translateX}, ${p.srt_translateY})`)
  }
  // constrained node-X drag at rot 90°: node X ≈ css (0,−1); css (5,−10) projects to k=10 → up 10
  {
    const r = resolveSRT({ srt_translateX: 10, srt_translateY: 5, srt_rotate: 90, srt_scale: 1, srt_translateSpace: 'node' }, { transforms: T })
    const p = r.dragTranslate(5, -10, 'x')
    check('node-X constrained drag @ rot90 moves along the rotated axis only',
      approx(p.srt_translateX, 10) && approx(p.srt_translateY, 15),
      `got (${p.srt_translateX}, ${p.srt_translateY})`)
  }
  // rotate mapping: handle css angle −θ; drag −30° css → θ=30; Shift snaps 37→30
  {
    const r = resolveSRT({ srt_rotate: 30, srt_scale: 1 }, { transforms: T })
    check('rotate handle sits at css angle −θ', approx(r.rotateHandleAngle, -30 * Math.PI / 180))
    check('dragRotate(−30° css) → 30', r.dragRotate(-30 * Math.PI / 180).srt_rotate === 30)
    check('dragRotate snap15: 37° → 30', r.dragRotate(-37 * Math.PI / 180, true).srt_rotate === 30)
  }
  // scale mapping: dist/base, clamped, step-rounded; scaleXY writes both axes
  {
    const r = resolveSRT({ srt_scale: 1 }, { transforms: T })
    check('dragScale(80, 40) → 2', r.dragScale(80, 40).srt_scale === 2)
    const rxy = resolveSRT({ srt_scaleX: 1, srt_scaleY: 1 }, { transforms: ['scaleXY', 'rotate', 'translate'] })
    const p = rxy.dragScale(60, 40)
    check('scaleXY: uniform handle writes both axes', p.srt_scaleX === 1.5 && p.srt_scaleY === 1.5)
  }
  // metrics (auto_uv): offsets displace content in BUFFER px (auto_uv's u_dpr
  // divisor), so on-screen CSS displacement = offset × cssW/bufferW. Retina
  // (0.5): originOffset halves; a css drag doubles into params (cursor 1:1).
  {
    const metrics = { cssW: 100, cssH: 100, bufferW: 200 }
    const r = resolveSRT({ srt_translateX: 10, srt_translateY: 5 }, { transforms: T, metrics })
    check('auto_uv retina: originOffset halves', r.originOffset.x === 5 && r.originOffset.y === -2.5)
    const p = r.dragTranslate(3, -4, 'free')
    check('auto_uv retina: css drag (3,−4) → params (16, 13)', p.srt_translateX === 16 && p.srt_translateY === 13,
      `got (${p.srt_translateX}, ${p.srt_translateY})`)
    const d = resolveSRT({ srt_translateX: 10 }, { transforms: T, metrics: { cssW: 0, cssH: 0, bufferW: 0 } })
    check('degenerate metrics fall back to identity', d.originOffset.x === 10)
  }
  // screen_uv (image): y-up, canvas-relative space — the API owns the parity
  // flip and per-axis units so the gizmo tracks what image actually renders.
  {
    const metrics = { cssW: 1024, cssH: 512, bufferW: 2048 } // k=2, ux=1, uy=0.5
    const S = { transforms: T, coordSpace: 'screen_uv' as const, metrics }
    const r = resolveSRT({ srt_translateX: 10, srt_translateY: 5 }, S)
    check('screen_uv: +ty moves DOWN (parity flip vs auto_uv)',
      r.originOffset.x === 10 && r.originOffset.y === 2.5, `got (${r.originOffset.x}, ${r.originOffset.y})`)
    const p = r.dragTranslate(4, 6, 'free')
    check('screen_uv: free drag round-trips per-axis units',
      p.srt_translateX === 14 && p.srt_translateY === 17, `got (${p.srt_translateX}, ${p.srt_translateY})`)
    // rotation parity is mirrored: same θ puts the handle at +θ-ish (vs −θ on
    // auto_uv) — mechanism-engaged: the two spaces MUST differ.
    const sq = { cssW: 512, cssH: 512, bufferW: 512 }
    const rScr = resolveSRT({ srt_rotate: 30, srt_scale: 1 }, { transforms: T, coordSpace: 'screen_uv', metrics: sq })
    const rAuto = resolveSRT({ srt_rotate: 30, srt_scale: 1 }, { transforms: T, metrics: sq })
    check('screen_uv rotate handle mirrored vs auto_uv',
      approx(rScr.rotateHandleAngle, 30 * Math.PI / 180) && approx(rAuto.rotateHandleAngle, -30 * Math.PI / 180),
      `scr=${rScr.rotateHandleAngle} auto=${rAuto.rotateHandleAngle}`)
    // dragRotate inverts the handle placement exactly — including aspect warp
    const asp = { cssW: 1024, cssH: 512, bufferW: 1024 }
    const rw = resolveSRT({ srt_rotate: 40, srt_scale: 1 }, { transforms: T, coordSpace: 'screen_uv', metrics: asp })
    check('screen_uv: dragRotate(handleAngle) round-trips θ under aspect warp',
      rw.dragRotate(rw.rotateHandleAngle).srt_rotate === 40,
      `got ${rw.dragRotate(rw.rotateHandleAngle).srt_rotate}`)
  }
  // translateFrame 'node-legacy' (reeded's hand-rolled SRT): stored offsets are
  // NODE-frame; visible world step = nodeOffsetToWorld(params). The gizmo
  // center and drags must map through that.
  {
    const L = { transforms: T, translateFrame: 'node-legacy' as const }
    const r = resolveSRT({ srt_translateX: 120, srt_translateY: 0, srt_rotate: 30, srt_scale: 2 }, L)
    const w = nodeOffsetToWorld(120, 0, 30, 2, 2)
    check('node-legacy: originOffset = css of nodeOffsetToWorld(params)',
      approx(r.originOffset.x, w.tx) && approx(r.originOffset.y, -w.ty),
      `got (${r.originOffset.x}, ${r.originOffset.y}) exp (${w.tx}, ${-w.ty})`)
    // free drag follows the cursor: css step converts through the frame and back
    const p = r.dragTranslate(10, 0, 'free')
    const w2 = nodeOffsetToWorld(p.srt_translateX, p.srt_translateY, 30, 2, 2)
    check('node-legacy: free drag moves the WORLD position by the css step',
      approx(w2.tx, w.tx + 10) && approx(w2.ty, w.ty),
      `world after (${w2.tx}, ${w2.ty}) exp (${w.tx + 10}, ${w.ty})`)
    // mechanism-engaged: legacy ≠ world frame when rotated
    const rw2 = resolveSRT({ srt_translateX: 120, srt_translateY: 0, srt_rotate: 30, srt_scale: 2 }, { transforms: T })
    check('node-legacy ≠ world originOffset when rotated (mechanism-engaged)',
      !approx(r.originOffset.x, rw2.originOffset.x) || !approx(r.originOffset.y, rw2.originOffset.y))
  }
  // node-legacy rotate/scale drags COMPENSATE the offsets so the gizmo center
  // (the world position S·R(−θ)·t) stays put — node-frame storage would
  // otherwise orbit the content under a rotate drag (the reeded "wonky/jumpy").
  {
    const L = { transforms: T, translateFrame: 'node-legacy' as const }
    const before = resolveSRT({ srt_translateX: 120, srt_translateY: 40, srt_rotate: 30, srt_scale: 2 }, L)
    const w0 = { ...before.originOffset }
    // rotate to 75° via the mapper; re-resolve with the patched params
    const patch = before.dragRotate(-(75 * Math.PI / 180))
    check('node-legacy dragRotate also rewrites offsets', 'srt_translateX' in patch && 'srt_translateY' in patch)
    const after = resolveSRT({ srt_scale: 2, ...patch }, L)
    check('node-legacy dragRotate holds the world position (no orbit)',
      approx(after.originOffset.x, w0.x, 1e-4) && approx(after.originOffset.y, w0.y, 1e-4),
      `before (${w0.x}, ${w0.y}) after (${after.originOffset.x}, ${after.originOffset.y})`)
    const sPatch = before.dragScale(120, 40) // scale → 3
    const afterS = resolveSRT({ srt_rotate: 30, ...sPatch }, L)
    check('node-legacy dragScale holds the world position',
      approx(afterS.originOffset.x, w0.x, 1e-4) && approx(afterS.originOffset.y, w0.y, 1e-4),
      `after (${afterS.originOffset.x}, ${afterS.originOffset.y})`)
    // world-storage nodes need no compensation — their rotate patch is rotate-only
    const world = resolveSRT({ srt_translateX: 120, srt_translateY: 40, srt_rotate: 30, srt_scale: 2 }, { transforms: T })
    check('world storage: dragRotate does NOT touch offsets',
      !('srt_translateX' in world.dragRotate(0.3)))
  }
}

console.log('\nI. framework rotate on Noise / FBM / Warp (2026-11-11) — config, params, every compiler, gizmo')
// Noise, FBM and Warp used to declare scale+translate only. They now declare
// the standard order scale, rotate, translate. This section pins that the
// declaration, the param list and the generated shaders agree, on all four
// compilers (main GLSL, main IR→WGSL, preview GLSL, preview IR→WGSL), in
// single-pass and — for warp — texture mode. The rotate statement must appear
// exactly when rotate is declared: a built-in negative control strips 'rotate'
// from the live definition and requires it to vanish from every shader (the
// check can fail; restored afterwards). Pixels: verify:srt-rotate:gpu.
{
  const ROTATED = ['noise', 'fbm', 'warp']
  const STD = ['scale', 'rotate', 'translate']
  const srtIds = (d: { params?: Array<{ id: string }> }) => (d.params ?? []).map((p) => p.id).filter((id) => id.startsWith('srt_'))
  const stripesRot = ALL_NODES.find((n) => n.type === 'stripes')!.params!.find((p) => p.id === 'srt_rotate')!

  // Generic: for EVERY framework-spatial node the srt_* params are exactly
  // what its `spatial` declares (getSpatialParams is spread from a separate
  // literal in each file — the two copies must not drift).
  for (const def of ALL_NODES) {
    if (!def.spatial) continue
    const want = getSpatialParams(def.spatial).map((p) => p.id)
    check(`${def.type}: srt_* params == getSpatialParams(spatial)`, JSON.stringify(srtIds(def)) === JSON.stringify(want),
      `params ${JSON.stringify(srtIds(def))} vs spatial ${JSON.stringify(want)}`)
  }

  for (const type of ROTATED) {
    const def = ALL_NODES.find((n) => n.type === type)!
    check(`${type}: spatial.transforms is scale, rotate, translate`, JSON.stringify(def.spatial?.transforms) === JSON.stringify(STD),
      JSON.stringify(def.spatial?.transforms))
    const rot = def.params?.find((p) => p.id === 'srt_rotate')
    check(`${type}: srt_rotate is the standard param (same as Stripes: default 0, −180..180 step 1, connectable, uniform)`,
      !!rot && JSON.stringify(rot) === JSON.stringify(stripesRot), JSON.stringify(rot))
    // Gizmo: handles come from definition.spatial via resolveSRT — no per-node list.
    const r = resolveSRT({ srt_rotate: 0, srt_scale: 1 }, { transforms: def.spatial!.transforms })
    check(`${type}: gizmo offers the rotate handle (resolveSRT has.rotate)`, r.has.rotate === true)
    check(`${type}: gizmo rotate drag writes srt_rotate`, r.dragRotate(-(45 * Math.PI / 180)).srt_rotate === 45)
  }

  type Shaders = Record<'glsl' | 'wgsl' | 'previewGlsl' | 'previewWgsl', string>
  const N = (id: string, type: string, params: Record<string, unknown> = {}) =>
    ({ id, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type, params: { ...defaultParams(nodeRegistry.get(type)), ...params } } }) as Node<NodeData>
  const E = (s: string, sh: string, t: string, th: string) => ({ id: `${s}-${sh}-${t}-${th}`, source: s, sourceHandle: sh, target: t, targetHandle: th })
  const compileAll = (type: string, textureMode: boolean): Shaders => {
    const nodes = [N('rn', type), N('out', 'fragment_output')]
    const outPort = type === 'warp' ? 'color' : 'value'
    const edges = [E('rn', outPort, 'out', 'color')]
    if (textureMode) { nodes.push(N('src', 'checkerboard')); edges.push(E('src', 'color', 'rn', 'source')) }
    const plan = compileGraph(nodes, edges as never)
    const ir = compileGraphIR(nodes, edges as never)
    const pg = compileNodePreview(nodes, edges as never, 'rn')
    const pw = compileNodePreviewIR(nodes, edges as never, 'rn')
    if (!plan.success || !ir || !pg.success || !pw.success) {
      return { glsl: `ERR ${JSON.stringify(plan.errors)}`, wgsl: ir ? '' : 'ERR ir null', previewGlsl: `ERR ${JSON.stringify(pg.errors)}`, previewWgsl: `ERR ${JSON.stringify(pw.errors)}` }
    }
    return {
      glsl: plan.passes.map((p) => p.fragmentShader).join('\n'),
      wgsl: ir.passes.map((p) => p.shaderCode).join('\n'),
      previewGlsl: [pg.fragmentShader, ...pg.passes.map((p) => (p as { fragmentShader?: string }).fragmentShader ?? '')].join('\n'),
      previewWgsl: pw.wgslPasses.map((p) => p.shaderCode).join('\n'),
    }
  }
  // The rotate uniform is declared AND fed into the SRT rotate op of THIS node
  // (srt_rn = single-pass coords, srtown_rn = texture-mode own-content coords).
  const rotEngaged = (src: string, textureMode: boolean) => {
    const v = textureMode ? 'srtown_rn' : 'srt_rn'
    return src.includes('u_rn_srt_rotate')
      && new RegExp(`${v}_rad\\b[^;]*=\\s*(uniforms\\.)?u_rn_srt_rotate \\* 0\\.01745329;`).test(src)
      && new RegExp(`${v} = vec2f?\\(${v}\\.x \\* ${v}_c - ${v}\\.y \\* ${v}_s`).test(src)
  }
  const rotAbsent = (src: string) => !src.includes('u_rn_srt_rotate') && !/srt(own)?_rn_rad/.test(src)  // (the checkerboard source has its own rotate)
  const cases: Array<[string, boolean]> = [['noise', false], ['fbm', false], ['warp', false], ['warp', true]]

  for (const [type, tex] of cases) {
    const s = compileAll(type, tex)
    for (const k of Object.keys(s) as Array<keyof Shaders>) {
      check(`${type}${tex ? ' (texture mode)' : ''} ${k}: rotate uniform drives the SRT rotate op`, rotEngaged(s[k], tex), s[k].slice(0, 200))
    }
  }

  // Negative control: strip 'rotate' from the LIVE definitions — the rotate
  // statement must vanish from every shader. Proves the presence check above
  // can fail and that it is the declaration (not something else) that emits it.
  for (const type of ROTATED) {
    const def = nodeRegistry.get(type)!
    const saved = { spatial: def.spatial, params: def.params }
    try {
      ;(def as { spatial?: unknown }).spatial = { transforms: ['scale', 'translate'] }
      ;(def as { params: unknown }).params = def.params!.filter((p) => p.id !== 'srt_rotate')
      for (const [t, tex] of cases.filter(([t]) => t === type)) {
        const s = compileAll(t, tex)
        for (const k of Object.keys(s) as Array<keyof Shaders>) {
          check(`negative control — ${t}${tex ? ' (texture mode)' : ''} ${k}: no rotate op once 'rotate' is undeclared`,
            !s[k].startsWith('ERR') && rotAbsent(s[k]), s[k].slice(0, 200))
        }
      }
    } finally {
      ;(def as { spatial?: unknown }).spatial = saved.spatial
      ;(def as { params: unknown }).params = saved.params
    }
  }

  // Old saves carry no srt_rotate: importFromFile seeds the default (0), and
  // the compact share hash strips it again (default) — no stored key appears.
  {
    const file = { sombra: 3, nodes: [N('rn', 'noise'), N('out', 'fragment_output')].map((n) => {
      const p = { ...(n.data.params as Record<string, unknown>) }; delete p.srt_rotate
      return { ...n, data: { ...n.data, params: p } }
    }), edges: [E('rn', 'value', 'out', 'color')] }
    const imported = importFromFile(file)
    const rn = imported.nodes.find((n) => n.id === 'rn')!
    check('old noise save (no srt_rotate) imports with srt_rotate = 0', (rn.data.params as Record<string, unknown>).srt_rotate === 0)
    const hash = encodeCompactHash(imported.nodes, imported.edges)
    const json = JSON.parse(new TextDecoder().decode(pako.inflate(Uint8Array.from(atob(hash.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((hash.length + 3) % 4)), (c) => c.charCodeAt(0)))))
    check('compact hash does not store a default srt_rotate', !JSON.stringify(json).includes('srt_rotate'))
    const back = decodeCompactHash(hash).nodes.find((n) => n.id === 'rn')!
    check('…and decodes it back to 0', (back.data.params as Record<string, unknown>).srt_rotate === 0)
  }
}

console.log('\n' + '='.repeat(60))
console.log(failures === 0 ? '  SUMMARY: all SRT checks passed' : `  SUMMARY: ${failures} FAILED`)
console.log('='.repeat(60))
process.exit(failures === 0 ? 0 : 1)
