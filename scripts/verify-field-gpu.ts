/**
 * The Field, its falloff curve, the Pointer and a Field-driven Pixelate, on real pixels.
 *
 * Every Field frame is compared with the same maths done here in TypeScript (evalCurve), on BOTH
 * backends, so a wrong shape, axis, preset or a skipped code path shows, not only a disagreement
 * between backends.
 *
 * Run: npm run verify:field:gpu   (needs Chrome; CHROME_PATH picks another binary)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'
import { CURVE_PRESETS, evalCurve, normalizeCurve, type CurvePoint } from '../src/nodes/field/curve'

const ROOT = resolve(import.meta.dirname, '..')
const S = 116
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const BACKENDS = ['webgpu', 'webgl2'] as const
type N = [string, string, Record<string, unknown>]
type E = [string, string, string, string]

async function main() {
  let server: ViteDevServer | undefined
  let browser: Browser | undefined
  try {
    server = await createServer({ configFile: resolve(ROOT, 'vite.config.ts'), root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (!url) throw new Error('vite gave no local URL')
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, channel: process.env.CHROME_PATH ? undefined : 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] })
    const page = await browser.newPage({ viewport: { width: 400, height: 400 }, deviceScaleFactor: 1 })
    page.on('pageerror', (e) => console.error('  [page error]', e.message))
    await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f)' })
    await page.route('**/__parity.html', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><title>parity</title>' }))
    await page.goto(new URL('__parity.html', url).href)

    const opened = await page.evaluate(async ({ S }) => {
      const load = (p: string): Promise<Any> => import(/* @vite-ignore */ p)
      const [nodesMod, glsl, ir, img] = await Promise.all([
        load('/src/nodes/index.ts'), load('/src/compiler/glsl-generator.ts'), load('/src/compiler/ir-compiler.ts'), load('/src/nodes/input/image.ts'),
      ])
      nodesMod.initializeNodeLibrary()
      // Unlike itself under any flip: four coloured quadrants, a slope across them, an off-centre disc.
      const c = document.createElement('canvas')
      c.width = c.height = 256
      const g = c.getContext('2d')!
      ;['#e61e1e', '#1ec828', '#283cdc', '#f0dc28'].forEach((k, i) => { g.fillStyle = k; g.fillRect((i % 2) * 128, (i >> 1) * 128, 128, 128) })
      const slope = g.createLinearGradient(0, 0, 60, 256)
      slope.addColorStop(0, 'rgba(255,255,255,.45)'); slope.addColorStop(1, 'rgba(0,0,0,.45)')
      g.fillStyle = slope; g.fillRect(0, 0, 256, 256)
      g.fillStyle = '#fff'; g.beginPath(); g.arc(90, 70, 34, 0, 7); g.fill()
      const picture = new Image()
      picture.src = c.toDataURL()
      await picture.decode()

      const open: Any = {}
      const names: Record<string, string> = {}
      for (const backend of ['webgpu', 'webgl2']) {
        try {
          const canvas = document.createElement('canvas')
          canvas.style.cssText = `display:block;width:${S}px;height:${S}px`
          document.body.appendChild(canvas)
          let target: Any = null
          if (backend === 'webgpu') {
            let device: Any, format = ''
            canvas.getContext = (() => ({
              configure: (o: Any) => { device = o.device; format = o.format },
              unconfigure: () => {},
              getCurrentTexture: () => {
                if (target?.width !== canvas.width || target?.height !== canvas.height) {
                  target = device.createTexture({ size: [canvas.width, canvas.height], format, usage: 0x10 | 0x01 | 0x04 })
                }
                return target
              },
            })) as Any
          }
          const mod = await load(backend === 'webgpu' ? '/src/webgpu/renderer.ts' : '/src/webgl/renderer.ts')
          const r = backend === 'webgpu' ? new mod.WebGPUShaderRenderer() : new mod.WebGL2ShaderRenderer()
          await r.init(canvas)
          r.setAnimated(false)
          r.setTimeSource(() => 1.3)
          open[backend] = { canvas, r, texture: () => target }
          if (backend === 'webgpu') {
            const i = r.getDevice().adapterInfo
            names.webgpu = i ? `${i.vendor} ${i.architecture} ${i.description}`.trim() : 'unknown'
          } else {
            const gl = canvas.getContext('webgl2')!
            const ext = gl.getExtension('WEBGL_debug_renderer_info')
            names.webgl2 = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
          }
        } catch (e) { console.error(backend, e) }
      }
      ;(window as Any).__draw = async (backend: string, nodes: Any[], edges: Any[], anchor: [number, number], pointer?: Any) => {
        const { canvas, r, texture } = open[backend]
        const plan = glsl.compileGraph(nodes, edges)
        if (!plan.success) throw new Error(`glsl: ${JSON.stringify(plan.errors)}`)
        const irPlan = ir.compileGraphIR(nodes, edges)
        if (!irPlan) throw new Error('ir compile returned null')
        plan.wgsl = ir.toPlanWgsl(irPlan)
        const errors: string[] = []
        const dev = backend === 'webgpu' ? r.getDevice() : null
        const onErr = (e: Any) => errors.push(String(e.error?.message ?? e))
        dev?.addEventListener('uncapturederror', onErr)
        const res = r.updateRenderPlan(plan)
        if (!res.success) throw new Error(res.error)
        r.setAnchor(anchor)
        r.updateUniforms(plan.userUniforms.map((u: Any) => ({ name: u.name, value: u.value })))
        r.uploadImageTexture(img.imageSamplerName('img'), picture)
        // WebGPU uploads land asynchronously (createImageBitmap).
        await new Promise((ok) => setTimeout(ok, dev ? 60 : 0))
        if (pointer) (window as Any).__read = r.setPointer(pointer)
        r.markAllDirty()
        r.render()
        const out = document.createElement('canvas')
        out.width = canvas.width; out.height = canvas.height
        const o = out.getContext('2d')!
        let source: Any = canvas
        if (dev) {
          const t = texture(), stride = Math.ceil((t.width * 4) / 256) * 256
          const buf = dev.createBuffer({ size: stride * t.height, usage: 0x01 | 0x08 })
          const enc = dev.createCommandEncoder()
          enc.copyTextureToBuffer({ texture: t }, { buffer: buf, bytesPerRow: stride }, [t.width, t.height])
          dev.queue.submit([enc.finish()])
          await buf.mapAsync(1)
          const raw = new Uint8Array(buf.getMappedRange()), bgra = t.format.startsWith('bgra')
          const im = new ImageData(t.width, t.height)
          for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) {
            const from = y * stride + x * 4, to = (y * t.width + x) * 4
            im.data[to] = raw[from + (bgra ? 2 : 0)]; im.data[to + 1] = raw[from + 1]
            im.data[to + 2] = raw[from + (bgra ? 0 : 2)]; im.data[to + 3] = 255 // premultiplied: this is "over black"
          }
          buf.destroy()
          source = await createImageBitmap(im)
        }
        o.fillStyle = '#000'; o.fillRect(0, 0, out.width, out.height)
        o.drawImage(source, 0, 0)
        if (dev) { await dev.queue.onSubmittedWorkDone(); dev.removeEventListener('uncapturederror', onErr) }
        if (errors.length) throw new Error(errors[0])
        return { data: Array.from(o.getImageData(0, 0, out.width, out.height).data), png: SHOTS_ON() ? out.toDataURL() : '' }
      }
      const SHOTS_ON = () => (window as Any).__shots
      return names
    }, { S })

    test('both backends came up', () => assert(BACKENDS.every((b) => b in opened), `only ${Object.keys(opened)}`))
    const draw = async (b: string, nodes: N[], edges: E[], pointer?: Any): Promise<number[]> => (await page.evaluate(
      ([b, n, e, p]) => (window as Any).__draw(b, n, e, [0.5, 0.5], p),
      [b,
        [...nodes, ['out', 'fragment_output', {}] as N].map(([id, type, params]) => ({ id, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type, params } })),
        edges.map(([a, ah, t, th], i) => ({ id: `e${i}`, source: a, sourceHandle: ah, target: t, targetHandle: th })), pointer] as const,
    )).data
    const diff = (a: number[], b: number[]) => a.reduce((m, v, i) => (i % 4 === 3 ? m : m + Math.abs(v - b[i])), 0) / (a.length * 0.75)

    /** What the Field should look like. x, y in reference px, y up. */
    const expected = (o: Any) => {
      const p = { shapeType: 'circle', x: 0, y: 0, size: 90, inner: 0, strength: 1, rotate: 0, curve: 0, ...o }
      const pts: CurvePoint[] = normalizeCurve(p.curve), out: number[] = [], a = p.rotate * Math.PI / 180
      for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
        const dx = (i + 0.5 - S / 2 - p.x) / (p.size / 2), dy = (j + 0.5 - S / 2 + p.y) / (p.size / 2)
        const x = p.shapeType === 'circle' ? dx : dx * Math.cos(a) - dy * Math.sin(a), y = p.shapeType === 'circle' ? dy : dx * Math.sin(a) + dy * Math.cos(a)
        const q = p.shapeType === 'circle' ? 1 - Math.hypot(x, y) : p.shapeType === 'box' ? 1 - Math.max(Math.abs(x), Math.abs(y)) : x / 2 + 0.5
        const v = 255 * p.strength * evalCurve(pts, Math.min(1, Math.max(0, q / Math.max(1 - p.inner, 1e-4))))
        out.push(v, v, v, 255)
      }
      return out
    }
    const flat = expected({ size: 0.001 })
    const cases: Array<[string, Any]> = [
      ['defaults', {}], ['moved', { x: 20, y: 12 }], ['inner 60%', { inner: 0.6 }], ['strength 40%', { strength: 0.4 }],
      ['box, rotated, moved', { shapeType: 'box', rotate: 25, x: -10, y: 8 }], ['linear, rotated', { shapeType: 'linear', rotate: 60 }],
      ...CURVE_PRESETS.flatMap((g) => g.items.map((p): [string, Any] => [`preset ${p.name}`, { curve: p.points, size: 110 }])),
    ]
    for (const [name, o] of cases) test(`Field ${name} matches the maths`, async () => {
      const want = expected(o)
      assert(name === 'preset Hard Hole' || diff(want, flat) > 2, 'the expected picture is blank, so this proves nothing')
      for (const b of BACKENDS) {
        const d = diff(await draw(b, [['f', 'field', { size: 90, ...o }]], [['f', 'field', 'out', 'color']]), want)
        assert(d < 1.5, `${b} is off by ${d.toFixed(2)} of 255`)
      }
    })
    // Handled curves, against the bezier itself, solved here rather than by curve.ts.
    const bezier = ([a, b, c, d]: number[], x: number) => {
      const at = (p: number, q: number, s: number) => 3 * p * s * (1 - s) ** 2 + 3 * q * s * s * (1 - s) + s ** 3
      let lo = 0, hi = 1
      for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (at(a, c, m) < x) lo = m; else hi = m }
      return Math.min(1, Math.max(0, at(b, d, lo)))
    }
    for (const n of [[0.83, 0, 0.17, 1], [0.34, 1.56, 0.64, 1], [0, 1, 0, 1], [0.7, -0.6, 0.3, 1.6]]) test(`a curve with handles (${n}) matches the bezier`, async () => {
      const curve: CurvePoint[] = [{ x: 0, y: 0, kind: 'smooth', out: [n[0], n[1]] }, { x: 1, y: 1, kind: 'smooth', in: [n[2] - 1, n[3] - 1] }]
      const want: number[] = []
      for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
        const v = 255 * bezier(n, Math.max(0, 1 - Math.hypot(i + 0.5 - S / 2, j + 0.5 - S / 2) / 55))
        want.push(v, v, v, 255)
      }
      assert(diff(want, expected({ size: 110, curve: CURVE_PRESETS[0].items[1].points })) > 2, 'the handles change nothing, so this proves nothing')
      for (const b of BACKENDS) {
        const d = diff(await draw(b, [['f', 'field', { size: 110, curve }]], [['f', 'field', 'out', 'color']]), want)
        assert(d < 1, `${b} is off by ${d.toFixed(2)} of 255`)
      }
    })
    const two = CURVE_PRESETS.flatMap((g) => g.items).find((p) => p.name === 'Two Rings')!.points
    test('a wired Curve node wins over the Field\'s own curve', async () => {
      for (const b of BACKENDS) {
        const px = await draw(b, [['c', 'curve', { points: two }], ['f', 'field', { size: 90, curve: 0 }]], [['c', 'curve', 'f', 'curve'], ['f', 'field', 'out', 'color']])
        assert(diff(px, expected({ curve: two })) < 1.5, b)
      }
    })
    test('a wired picture is the shape, scaled and moved with the Field', async () => {
      const frames = []
      for (const b of BACKENDS) frames.push(await draw(b, [['img', 'image', { imageData: 'x', imageName: 'p', imageAspect: 1 }], ['f', 'field', { size: 60, x: 20, y: 10 }]], [['img', 'color', 'f', 'shape'], ['f', 'field', 'out', 'color']]))
      assert(diff(frames[0], frames[1]) < 1.5, `backends differ by ${diff(frames[0], frames[1])}`)
      const at = (x: number, y: number) => frames[0][(y * S + x) * 4]
      assert(at(S / 2 + 20 - 9, S / 2 - 10 - 14) > 240, 'the white disc is not where it should be')
      assert(at(5, 5) === 0 && at(110, 110) === 0, 'strength outside the shape')
    })
    test('Pointer moves the Field; Presence and Pressure scale it', async () => {
      const nodes: N[] = [['m', 'mouse', {}], ['f', 'field', { size: 60 }]]
      const ptr = { x: 0.7, y: 0.3, vx: 0, vy: 0, active: true, presence: 0.5, pressure: 0.25 }
      const pos = { x: 0.2 * S, y: 0.2 * S, size: 60 }
      for (const b of BACKENDS) for (const [out, strength] of [['active', 0.5], ['pressure', 0.25]] as const) {
        const d = diff(await draw(b, nodes, [['m', 'position', 'f', 'position'], ['m', out, 'f', 'strength'], ['f', 'field', 'out', 'color']], ptr), expected({ ...pos, strength }))
        assert(d < 1, `${b} ${out} off by ${d}`)
      }
    })
    test('Pixelate: strength 1 is the plain effect, 0 is the untouched picture, between is stepped blocks', async () => {
      const img: N = ['img', 'image', { imageData: 'x', imageName: 'p', imageAspect: 1 }], px: N = ['px', 'pixelate', { pixelSize: 32 }]
      const wire: E[] = [['img', 'color', 'px', 'source'], ['px', 'color', 'out', 'color']]
      const withField = (o: Any): [N[], E[]] => [[img, px, ['f', 'field', o]], [...wire, ['f', 'field', 'px', 'field']]]
      const all = CURVE_PRESETS[4].items[0].points.map((p) => ({ ...p, y: 1 }))
      for (const b of BACKENDS) {
        const plain = await draw(b, [img], [['img', 'color', 'out', 'color']]), full = await draw(b, [img, px], wire)
        assert(diff(plain, full) > 4, 'Pixelate did nothing')
        assert(diff(await draw(b, ...withField({ curve: all })), full) < 0.01, `${b}: full strength is not the plain effect`)
        assert(diff(await draw(b, ...withField({ strength: 0 })), plain) < 0.01, `${b}: zero strength is not the untouched picture`)
        const mid = await draw(b, ...withField({ size: 116 }))
        assert(diff(mid, plain) > 1 && diff(mid, full) > 1, `${b}: a fading Field changed nothing`)
      }
      const [a, c] = [await draw('webgpu', ...withField({ size: 116 })), await draw('webgl2', ...withField({ size: 116 }))]
      assert(diff(a, c) < 1.5, `backends differ by ${diff(a, c)}`)
    })
    // The effects that slide their own settings (field-input.ts). `on` turns everything up; `rest` is
    // each setting's no-effect value, so a strength can be checked against the settings typed by hand.
    const img: N = ['img', 'image', { imageData: 'x', imageName: 'p', imageAspect: 1 }]
    const map: N = ['map', 'noise', { noiseType: 'simplex', srt_scale: 0.2 }]
    const effects: Array<{ type: string; out?: string; into?: string; on: Record<string, number>; rest?: Record<string, number>; fixed?: Record<string, unknown>; nodes?: N[]; wires?: E[] }> = [
      { type: 'brightness_contrast', into: 'color', out: 'result', on: { brightness: 0.3, contrast: 1 } },
      { type: 'hue_shift', into: 'color', out: 'result', on: { shift: 120, saturation: 60, lightness: -30 } },
      { type: 'displace', on: { strengthX: 40, strengthY: -30 }, nodes: [map], wires: [['map', 'value', 'fx', 'map']] },
      { type: 'warp', on: { strength: 0.4 }, fixed: { warpDepth: '3', srt_scale: 0.3 } },
      { type: 'glitch', on: { amount: 0.9, rgbSplit: 12, scanLines: 0.6 }, fixed: { blockSize: 10 } },
      { type: 'reeded_glass', on: { ior: 1.8 }, rest: { ior: 1 }, fixed: { ribWidth: 24 } },
      { type: 'reeded_glass', on: { ior: 1.4, frost: 0.6 }, rest: { ior: 1 }, fixed: { ribWidth: 24, grain: 3, ribType: 'wave', direction: 'horizontal' } },
    ]
    const always = CURVE_PRESETS[4].items[0].points.map((p) => ({ ...p, y: 1 }))
    for (const fx of effects) {
      const scene = (own: Record<string, unknown>, field?: { nodes: N[]; from: [string, string] }): [N[], E[]] => [
        [img, ...(fx.nodes ?? []), ['fx', fx.type, { ...fx.fixed, ...own }], ...(field?.nodes ?? [])],
        [['img', 'color', 'fx', fx.into ?? 'source'], ['fx', fx.out ?? 'color', 'out', 'color'], ...(fx.wires ?? []),
          ...(field ? [[...field.from, 'fx', 'field'] as E] : [])]]
      const at = (k: number) => Object.fromEntries(Object.entries(fx.on).map(([id, v]) => [id, (fx.rest?.[id] ?? 0) + (v - (fx.rest?.[id] ?? 0)) * k]))
      const node = (o: Any) => ({ nodes: [['f', 'field', o] as N], from: ['f', 'field'] as [string, string] })
      const name = `${fx.type}${fx.on.frost ? ' with frost' : ''}`
      test(`${name}: strength 1 is the plain effect, 0 is the untouched picture, between is neither`, async () => {
        const mids: number[][] = []
        for (const b of BACKENDS) {
          const plain = await draw(b, [img], [['img', 'color', 'out', 'color']]), full = await draw(b, ...scene(fx.on))
          assert(diff(plain, full) > 4, 'the effect did nothing')
          const one = diff(await draw(b, ...scene(fx.on, node({ curve: always }))), full)
          assert(one < 0.05, `${b}: full strength is ${one.toFixed(3)} off the plain effect`)
          const none = (await draw(b, ...scene(fx.on, node({ strength: 0 })))).reduce((m, v, i) => Math.max(m, Math.abs(v - plain[i])), 0)
          assert(none <= 2, `${b}: at zero strength some pixel is ${none} of 255 off the untouched picture`)
          const mid = await draw(b, ...scene(fx.on, node({ size: 116 })))
          assert(diff(mid, plain) > 0.8 && diff(mid, full) > 0.8, `${b}: a fading Field changed nothing`)
          mids.push(mid)
        }
        assert(diff(mids[0], mids[1]) < 1.5, `backends differ by ${diff(mids[0], mids[1])}`)
      })
      test(`${name}: any source drives it, by brightness times alpha`, async () => {
        // Red separates brightness from "the red channel"; alpha 0.5 must count too.
        const sources: Array<[string, N, string, number]> = [
          ['colour', ['s', 'color_constant', { color: [1, 0, 0, 0.5] }], 'color', 0.2126 * 0.5],
          ['number', ['s', 'float_constant', { value: 0.4 }], 'value', 0.4],
          ['number above 1', ['s', 'float_constant', { value: 7 }], 'value', 1],
          ['two numbers', ['s', 'vec2_constant', { x: 0.2, y: 0.9 }], 'value', 0.2 * 0.2126 + 0.9 * 0.7152],
        ]
        for (const b of BACKENDS) for (const [what, src, port, k] of sources) {
          const d = diff(await draw(b, ...scene(fx.on, { nodes: [src], from: ['s', port] })), await draw(b, ...scene(at(k))))
          assert(d < 0.1, `${b}: a ${what} is ${d.toFixed(3)} off the same settings typed by hand`)
        }
      })
    }
    test('a blurred picture drives Warp while the sharp one is its source', async () => {
      const nodes: N[] = [img, ['bl', 'blur', { radius: 20 }], ['fx', 'warp', { strength: 0.4, srt_scale: 0.3 }]]
      const wires: E[] = [['img', 'color', 'fx', 'source'], ['fx', 'color', 'out', 'color'], ['img', 'color', 'bl', 'source']]
      const frames = []
      for (const b of BACKENDS) {
        const px = await draw(b, nodes, [...wires, ['bl', 'color', 'fx', 'field']])
        assert(diff(px, await draw(b, nodes, wires)) > 1, `${b}: the blurred picture changed nothing`)
        frames.push(px)
      }
      assert(diff(frames[0], frames[1]) < 1.5, `backends differ by ${diff(frames[0], frames[1])}`)
    })
    test('Pixelate reads a colour the same way: brightness times alpha, not the red channel', async () => {
      const px: N = ['px', 'pixelate', { pixelSize: 32 }], wire: E[] = [['img', 'color', 'px', 'source'], ['px', 'color', 'out', 'color']]
      const driven = (b: string, color: number[]) => draw(b, [img, px, ['s', 'color_constant', { color }]], [...wire, ['s', 'color', 'px', 'field']])
      for (const b of BACKENDS) {
        const plain = await draw(b, [img], [['img', 'color', 'out', 'color']])
        const half = await driven(b, [0.5, 0.5, 0.5, 1])
        assert(diff(half, plain) > 2, `${b}: half strength did nothing`)
        assert(diff(await driven(b, [1, 1, 1, 0.5]), half) < 0.01, `${b}: alpha is not counted`)
        assert(diff(await driven(b, [0, 0.7, 0, 1]), half) < 0.01, `${b}: green is not counted`)
        assert(diff(await driven(b, [1, 0, 0, 1]), await driven(b, [0.2126, 0.2126, 0.2126, 1])) < 0.01, `${b}: red counts as full strength`)
      }
    })
    await run('field-gpu')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
