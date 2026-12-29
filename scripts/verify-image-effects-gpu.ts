/**
 * Do Displace, Glitch, the Image crop, Hue / Saturation, the Trig phase, fractal Noise, the
 * Shape node, Gradient's Transform and the newer Dither shapes put the right pixels on the canvas, on BOTH backends?
 *
 * Every case runs a real graph through the real compilers and renderers and compares
 * canvas pixels with an expectation worked out here, not with the shader's own maths.
 *
 * The picture under test has four different quadrant colours, so a shift or crop that
 * is flipped, mirrored or skipped gives a different picture. Each effect is paired with
 * its neutral setting, which must give the plain picture, and its non-neutral setting,
 * which must NOT — a skipped effect therefore fails.
 *
 * WebGPU draws into a texture of ours instead of the canvas's own, and that is read
 * back. Everything but the final present is real, and it works on Chrome's software
 * adapter too, where presenting a WebGPU canvas crashes the GPU process.
 *
 * Contact sheet of every case: IMAGE_EFFECTS_SHOTS=<dir> npm run verify:image-effects:gpu
 * Run: npm run verify:image-effects:gpu   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { test, run, assert, assertClose } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.IMAGE_EFFECTS_SHOTS
const S = 128
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
type Backend = 'webgpu' | 'webgl2'
type RGB = [number, number, number]

const RED: RGB = [230, 30, 30], GREEN: RGB = [30, 200, 40], BLUE: RGB = [40, 60, 220], YELLOW: RGB = [240, 220, 40]
/** Quadrants of the picture: top-left, top-right, bottom-left, bottom-right. */
const quadrant = (x: number, y: number): RGB => (y < 0.5 ? (x < 0.5 ? RED : GREEN) : (x < 0.5 ? BLUE : YELLOW))

interface NodeSpec { id: string; type: string; params?: Record<string, unknown> }
type EdgeSpec = [string, string, string, string]
interface Frame { data: number[]; w: number; h: number }

const picture = (params: Record<string, unknown> = {}): NodeSpec =>
  ({ id: 'img', type: 'image', params: { imageData: 'x', imageName: 'q', imageAspect: 1, ...params } })
const through = (type: string, params: Record<string, unknown>, extra: NodeSpec[] = [], wires: EdgeSpec[] = []) => ({
  nodes: [picture(), { id: 'fx', type, params }, ...extra],
  edges: [['img', 'color', 'fx', 'source'], ['fx', 'color', 'out', 'color'], ...wires] as EdgeSpec[],
})

type Point = [number, number]
/** Corners of a star (or, with one radius, a polygon) with a tip straight up. */
const star = (n: number, outer: number, inner?: number): Point[] =>
  Array.from({ length: inner ? n * 2 : n }, (_, i) => {
    const a = (i * Math.PI * (inner ? 1 : 2)) / n, r = inner && i % 2 ? inner : outer
    return [r * Math.sin(a), -r * Math.cos(a)]
  })
/** Signed distance to a closed outline, by trying every side; negative inside. */
const outline = (pts: Point[]) => (x: number, y: number) => {
  let best = Infinity, inside = false
  pts.forEach(([ax, ay], i) => {
    const [bx, by] = pts[(i + 1) % pts.length]
    const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)))
    best = Math.min(best, Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)))
    if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) inside = !inside
  })
  return inside ? -best : best
}

async function main() {
  let server: ViteDevServer | undefined
  let browser: Browser | undefined
  try {
    server = await createServer({ configFile: resolve(ROOT, 'vite.config.ts'), root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (!url) throw new Error('vite gave no local URL')
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] })
    const page = await browser.newPage({ viewport: { width: 400, height: 400 }, deviceScaleFactor: 1 })
    page.on('pageerror', (e) => console.error('  [page error]', e.message))
    await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f)' })
    await page.route('**/__fx.html', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><title>fx</title>' }))
    await page.goto(new URL('__fx.html', url).href)

    const available = await page.evaluate(async ({ S, colours }) => {
      const load = (p: string): Promise<Any> => import(/* @vite-ignore */ p)
      const [nodesMod, glsl, ir, img] = await Promise.all([
        load('/src/nodes/index.ts'), load('/src/compiler/glsl-generator.ts'), load('/src/compiler/ir-compiler.ts'), load('/src/nodes/input/image.ts'),
      ])
      nodesMod.initializeNodeLibrary()
      const c = document.createElement('canvas')
      c.width = c.height = 256
      const g = c.getContext('2d')!
      colours.forEach((k, i) => { g.fillStyle = `rgb(${k})`; g.fillRect((i % 2) * 128, (i >> 1) * 128, 128, 128) })
      const picture = new Image()
      picture.src = c.toDataURL()
      await picture.decode()

      const open: Any = {}
      for (const backend of ['webgpu', 'webgl2']) {
        try {
          const canvas = document.createElement('canvas')
          canvas.style.cssText = `display:block;width:${S}px;height:${S}px`
          document.body.appendChild(canvas)
          let target: Any = null
          if (backend === 'webgpu') {
            let device: Any, format = ''
            canvas.getContext = (() => ({
              configure: (c: Any) => { device = c.device; format = c.format },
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
          open[backend] = { canvas, r, texture: () => target }
        } catch (e) { console.error(backend, e) }
      }
      ;(window as Any).__fx = async (backend: string, nodes: Any[], edges: Any[], time: number) => {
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
        r.setTimeSource(() => time)
        const res = r.updateRenderPlan(plan)
        if (!res.success) throw new Error(res.error)
        r.updateUniforms(plan.userUniforms.map((u: Any) => ({ name: u.name, value: u.value })))
        for (const n of nodes) if (n.data.type === 'image') r.uploadImageTexture(img.imageSamplerName(n.id), picture)
        // WebGPU uploads land asynchronously (createImageBitmap).
        await new Promise((ok) => setTimeout(ok, backend === 'webgpu' ? 60 : 0))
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
        const data = Array.from(o.getImageData(0, 0, out.width, out.height).data)
        if (dev) { await dev.queue.onSubmittedWorkDone(); dev.removeEventListener('uncapturederror', onErr) }
        if (errors.length) throw new Error(errors[0])
        return { data, w: out.width, h: out.height, png: out.toDataURL() }
      }
      return Object.keys(open)
    }, { S, colours: [RED, GREEN, BLUE, YELLOW] })

    test('both backends came up — a skipped backend is a failure here', () => assert(available.length === 2, `only ${available}`))

    let shot = 0
    const sheet: string[] = []
    const render = async (backend: Backend, graph: { nodes: NodeSpec[]; edges: EdgeSpec[] }, time = 0): Promise<Frame> => {
      const nodes = [...graph.nodes, { id: 'out', type: 'fragment_output', params: {} }]
        .map((n) => ({ id: n.id, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type: n.type, params: n.params ?? {} } }))
      const edges = graph.edges.map(([s, sh, t, th], i) => ({ id: `e${i}`, source: s, sourceHandle: sh, target: t, targetHandle: th }))
      const f = await page.evaluate(([b, n, e, t]) => (window as Any).__fx(b, n, e, t), [backend, nodes, edges, time] as const)
      assert(f.w === S && f.h === S, `canvas is ${f.w}x${f.h}`)
      if (SHOTS) sheet.push(`<figure><img src="${f.png}"><figcaption>${++shot} ${backend} ${graph.nodes.map((x) => x.type).join('+')} ${JSON.stringify(graph.nodes.find((x) => x.id === 'fx')?.params ?? graph.nodes[0].params).slice(0, 160)} t=${time}</figcaption></figure>`)
      return f
    }
    const at = (f: Frame, x: number, y: number): RGB => { const i = (y * f.w + x) * 4; return [f.data[i], f.data[i + 1], f.data[i + 2]] }
    const near = (a: number[], b: number[], tol = 3) => a.every((v, i) => Math.abs(v - b[i]) <= tol)
    /** Share of pixels that differ visibly. */
    const differ = (a: Frame, b: Frame, tol = 4) => {
      let n = 0
      for (let i = 0; i < a.data.length; i += 4) if (!near(a.data.slice(i, i + 3), b.data.slice(i, i + 3), tol)) n++
      return n / (a.w * a.h)
    }
    /** Every pixel is what `want` says; pixels within 1 px of a colour change are free. */
    const matches = (f: Frame, want: (x: number, y: number) => RGB, what: string) => {
      for (let y = 1; y < f.h - 1; y++) for (let x = 1; x < f.w - 1; x++) {
        const w = want(x, y)
        if ([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]].some(([dx, dy]) => !near(want(x + dx, y + dy), w, 0))) continue
        assert(near(at(f, x, y), w), `${what}: pixel ${x},${y} is ${at(f, x, y)}, expected ${w}`)
      }
    }
    /** assertClose for a loop over every pixel: the message is only built when it fails. */
    const pixelIs = (got: number, want: number, tol: number, what: () => string) => { if (Math.abs(got - want) > tol) assertClose(got, want, tol, what()) }
    const plain = (x: number, y: number) => quadrant((x + 0.5) / S, (y + 0.5) / S)
    const clamp = (v: number) => Math.min(1, Math.max(0, v))
    const solid = (id: string, color: number[]): NodeSpec => ({ id, type: 'color_constant', params: { color } })

    const kept: Record<string, Partial<Record<Backend, Frame>>> = {}
    const keep = (key: string, b: Backend, f: Frame) => { (kept[key] ??= {})[b] = f }

    for (const b of available as Backend[]) {
      // ---- Image crop --------------------------------------------------------
      test(`${b} · crop: the whole picture by default, and with no crop stored at all`, async () => {
        const f = await render(b, { nodes: [picture()], edges: [['img', 'color', 'out', 'color']] })
        matches(f, plain, 'uncropped')
      })
      for (const [name, cx, cy, colour] of [['top-left', 0, 0, RED], ['top-right', 0.5, 0, GREEN], ['bottom-left', 0, 0.5, BLUE], ['bottom-right', 0.5, 0.5, YELLOW]] as const) {
        test(`${b} · crop: the ${name} quarter fills the canvas`, async () => {
          const f = await render(b, { nodes: [picture({ cropX: cx, cropY: cy, cropW: 0.5, cropH: 0.5 })], edges: [['img', 'color', 'out', 'color']] })
          matches(f, () => colour, name)
        })
      }
      test(`${b} · crop: a wide crop is fitted by its own shape, and Fill covers the canvas`, async () => {
        // The middle band: full width, half height → 2:1, so Fit leaves a quarter free above and below.
        const crop = { cropX: 0, cropY: 0.25, cropW: 1, cropH: 0.5 }
        const band = (y: number) => (y + 0.5) / S
        const fit = await render(b, { nodes: [picture(crop)], edges: [['img', 'color', 'out', 'color']] })
        matches(fit, (x, y) => (band(y) < 0.25 || band(y) > 0.75 ? [0, 0, 0] : plain(x, y)), 'fit')
        const fill = await render(b, { nodes: [picture({ ...crop, fitMode: 'cover' })], edges: [['img', 'color', 'out', 'color']] })
        matches(fill, plain, 'fill')
      })

      // ---- Displace ----------------------------------------------------------
      const mapped = (color: number[], params: Record<string, unknown>) =>
        through('displace', params, [solid('m', color)], [['m', 'color', 'fx', 'map']])
      test(`${b} · displace: a grey map leaves the picture alone`, async () => {
        matches(await render(b, mapped([0.5, 0.5, 0.5, 1], { strengthX: 200, strengthY: 200 })), plain, 'grey map')
      })
      test(`${b} · displace: white moves it right and down, black left and up, X and Y apart`, async () => {
        const moved = (dx: number, dy: number) => (x: number, y: number) => quadrant(clamp((x + 0.5 - dx) / S), clamp((y + 0.5 - dy) / S))
        matches(await render(b, mapped([1, 1, 1, 1], { strengthX: 20, strengthY: 36 })), moved(20, 36), 'white')
        matches(await render(b, mapped([0, 0, 0, 1], { strengthX: 20, strengthY: 36 })), moved(-20, -36), 'black')
        // Red drives X, green drives Y, blue nothing.
        matches(await render(b, mapped([1, 0.5, 1, 1], { mapMode: 'rg', strengthX: 30, strengthY: 30 })), moved(30, 0), 'red only')
        matches(await render(b, mapped([0.5, 0, 0, 1], { mapMode: 'rg', strengthX: 30, strengthY: 30 })), moved(0, -30), 'green only')
      })
      test(`${b} · displace: Repeat wraps round, Mirror folds back`, async () => {
        const shifted = (wrap: (v: number) => number) => (x: number, y: number) => quadrant(wrap((x + 0.5 - 40) / S), (y + 0.5) / S)
        const p = { strengthX: 40, strengthY: 0 }
        matches(await render(b, mapped([1, 1, 1, 1], { ...p, edge: 'repeat' })), shifted((v) => v - Math.floor(v)), 'repeat')
        // 40 px is inside the first quadrant, so only a bigger push tells Mirror from Clamp.
        matches(await render(b, mapped([1, 1, 1, 1], { strengthX: 100, strengthY: 0, edge: 'mirror' })),
          (x, y) => quadrant(Math.abs((x + 0.5 - 100) / S), (y + 0.5) / S), 'mirror')
      })

      // ---- Glitch ------------------------------------------------------------
      const OFF = { amount: 0, rgbSplit: 0, scanLines: 0 }
      test(`${b} · glitch: everything at 0 is the plain picture`, async () => {
        matches(await render(b, through('glitch', OFF), 3.2), plain, 'glitch off')
      })
      test(`${b} · glitch: rows jump, hold between steps, and Speed 0 freezes them`, async () => {
        const g = (p: Record<string, unknown>) => through('glitch', { ...OFF, amount: 1, blockSize: 8, speed: 4, ...p })
        const a = await render(b, g({}), 1.01)
        const still = await render(b, { nodes: [picture()], edges: [['img', 'color', 'out', 'color']] })
        assert(differ(a, still) > 0.05, `only ${differ(a, still)} of the picture moved`)
        assert(differ(a, await render(b, g({}), 1.2)) === 0, 'the pattern changed inside one step')
        assert(differ(a, await render(b, g({}), 1.3)) > 0.03, 'the pattern did not change at the next step')
        assert(differ(a, await render(b, g({ seed: 2 }), 1.01)) > 0.03, 'Seed changes nothing')
        const f0 = await render(b, g({ speed: 0 }), 1), f1 = await render(b, g({ speed: 0 }), 77.7)
        assert(differ(f0, f1) === 0, 'Speed 0 still moves')
        assert(differ(f0, still) > 0.05, 'Speed 0 shows no glitch at all')
        keep('glitch', b, a)
      })
      test(`${b} · glitch: RGB Split pulls red and blue apart and leaves green in place`, async () => {
        const f = await render(b, through('glitch', { ...OFF, rgbSplit: 40, speed: 0 }))
        // Along the top row the picture steps red → green at the middle.
        const edge = (ch: 0 | 1 | 2, y: number) => {
          const row = Array.from({ length: S }, (_, x) => at(f, x, y)[ch])
          const mid = (row[0] + row[S - 1]) / 2
          return row.findIndex((v) => (v > mid) !== (row[0] > mid))
        }
        const split = edge(0, 20) - S / 2
        assert(split >= 20 && split <= 40, `red moved ${split} px, expected 20 to 40`)
        assertClose(edge(1, 20), S / 2, 1, 'green edge')
        // Blue steps on the bottom row (blue → yellow), the other way.
        assertClose(edge(2, S - 20) - S / 2, -split, 1, 'blue edge')
      })
      test(`${b} · glitch: scan lines darken every other pair of rows by the amount set`, async () => {
        const f = await render(b, through('glitch', { ...OFF, scanLines: 0.5 }))
        const rows = Array.from({ length: 8 }, (_, y) => at(f, 10, y + 8)[0])
        const dark = rows.filter((v) => Math.abs(v - RED[0] / 2) <= 2).length
        const lit = rows.filter((v) => Math.abs(v - RED[0]) <= 2).length
        assert(dark === 4 && lit === 4, `rows read ${rows}`)
      })

      // ---- Hue / Saturation --------------------------------------------------
      const hsl = async (params: Record<string, unknown>) =>
        at(await render(b, { nodes: [solid('c', [0.8, 0.4, 0.2, 1]), { id: 'fx', type: 'hue_shift', params }], edges: [['c', 'color', 'fx', 'color'], ['fx', 'result', 'out', 'color']] }), 64, 64)
      test(`${b} · hue / saturation: 0 is unchanged; grey, black, white and double at the ends`, async () => {
        const src = [204, 102, 51], grey = 0.2126 * 204 + 0.7152 * 102 + 0.0722 * 51
        const expect = async (p: Record<string, unknown>, want: number[], what: string) => {
          const got = await hsl(p)
          assert(near(got, want, 1), `${what}: ${got}, expected ${want.map(Math.round)}`)
        }
        await expect({}, src, 'old file, no new sliders')
        await expect({ saturation: -100 }, [grey, grey, grey], 'saturation -100')
        await expect({ saturation: 50 }, src.map((v) => Math.min(255, Math.max(0, grey + (v - grey) * 1.5))), 'saturation 50')
        await expect({ lightness: -50 }, src.map((v) => v / 2), 'lightness -50')
        await expect({ lightness: 50 }, src.map((v) => (v + 255) / 2), 'lightness 50')
        await expect({ shift: 120 }, [51, 204, 102], 'hue 120')
      })

      // ---- Trig phase --------------------------------------------------------
      test(`${b} · trig: phase is a percentage of one cycle`, async () => {
        const v = async (params: Record<string, unknown>) =>
          at(await render(b, { nodes: [{ id: 'n', type: 'float_constant', params: { value: 0 } }, { id: 'fx', type: 'trig', params }], edges: [['n', 'value', 'fx', 'value'], ['fx', 'result', 'out', 'color']] }), 64, 64)[0]
        assertClose(await v({ func: 'sin' }), 0, 1, 'sin, no phase')
        assertClose(await v({ func: 'sin', phase: 25 }), 255, 1, 'sin, a quarter cycle')
        assertClose(await v({ func: 'sin', phase: 100 / 12 }), 127.5, 1.5, 'sin, a twelfth')
        assertClose(await v({ func: 'cos', phase: 25 }), 0, 1, 'cos, a quarter cycle')
        assertClose(await v({ func: 'cos', phase: -100 }), 255, 1, 'cos, back a whole cycle')
      })

      // ---- Noise, with and without Fractal -----------------------------------
      test(`${b} · noise: Fractal draws what FBM drew, one octave of Simplex is plain noise, more octaves are not`, async () => {
        const noise = (type: string, params: Record<string, unknown>) =>
          render(b, { nodes: [{ id: 'fx', type, params: { srt_scale: 0.05, ...params } }], edges: [['fx', 'value', 'out', 'color']] })
        const set = { noiseType: 'simplex', octaves: 5, lacunarity: 2.3, gain: 0.6 }
        for (const fractalMode of ['standard', 'turbulence', 'ridged']) {
          const now = await noise('noise', { ...set, fractalMode })
          assert(differ(now, await noise('fbm', { ...set, fractalMode }), 1) === 0, `${fractalMode} differs from FBM`)
          keep(`noise ${fractalMode}`, b, now)
        }
        const cells = { ...set, noiseType: 'worley', fractalMode: 'standard' }
        assert(differ(await noise('noise', cells), await noise('fbm', cells), 1) === 0, 'Worley differs from FBM')
        // Plain Value and Box are drawn 4x finer, the fractal ones as FBM drew them: old graphs convert to these.
        for (const noiseType of ['value', 'box']) {
          const own = { ...set, noiseType, fractalMode: 'standard' }
          assert(differ(await noise('noise', own), await noise('fbm', own), 1) === 0, `${noiseType} differs from FBM`)
          assert(differ(await noise('noise', { noiseType }), await noise('noise', own)) > 0.2, `${noiseType}: Fractal changes nothing`)
        }
        const plain = await noise('noise', { noiseType: 'simplex' })
        const one = await noise('noise', { noiseType: 'simplex', fractalMode: 'standard', octaves: 1 })
        const five = await noise('noise', { noiseType: 'simplex', fractalMode: 'standard', octaves: 5 })
        assert(differ(plain, one, 1) === 0, `one octave differs from the plain noise in ${differ(plain, one, 1)} of the picture`)
        assert(differ(plain, five) > 0.2, `five octaves change only ${differ(plain, five)} of the picture`)
      })

      // ---- Shape -------------------------------------------------------------
      // Checked against outlines built here point by point, not with the shader's folding.
      const shapeCases: Array<[string, Record<string, unknown>, (x: number, y: number) => number]> = [
        ['circle', { shape: 'circle', size: 90 }, (x, y) => Math.hypot(x, y) - 45],
        ['ring', { shape: 'ring', size: 100, thickness: 24 }, (x, y) => Math.max(Math.hypot(x, y) - 50, 26 - Math.hypot(x, y))],
        ['ring, filled', { shape: 'ring', size: 60, thickness: 500 }, (x, y) => Math.hypot(x, y) - 30],
        ['box', { shape: 'box', width: 100, height: 50 }, outline([[-50, -25], [50, -25], [50, 25], [-50, 25]])],
        ['pill', { shape: 'box', width: 100, height: 40, roundness: 1 }, (x, y) => Math.hypot(Math.max(Math.abs(x) - 30, 0), y) - 20],
        ['triangle', { shape: 'polygon', size: 110, sides: 3 }, outline(star(3, 55))],
        ['heptagon', { shape: 'polygon', size: 110, sides: 7 }, outline(star(7, 55))],
        ['rounded triangle', { shape: 'polygon', size: 110, sides: 3, roundness: 0.5 }, (x, y) => outline(star(3, 27.5))(x, y) - 0.5 * 55 * Math.cos(Math.PI / 3)],
        ['polygon, fully round', { shape: 'polygon', size: 110, sides: 6, roundness: 1 }, (x, y) => Math.hypot(x, y) - 55 * Math.cos(Math.PI / 6)],
        ['star', { shape: 'star', size: 120, points: 5, inner: 0.4 }, outline(star(5, 60, 24))],
        ['star, many thin points', { shape: 'star', size: 120, points: 9, inner: 0.7 }, outline(star(9, 60, 42))],
      ]
      for (const [name, params, dist] of shapeCases) {
        test(`${b} · shape: ${name} has the right outline, edge and distance`, async () => {
          const draw = (more: Record<string, unknown>, port = 'mask') =>
            render(b, { nodes: [{ id: 'fx', type: 'shape', params: { ...params, ...more } }], edges: [['fx', port, 'out', 'color']] })
          const hard = await draw({}), soft = await draw({ softness: 20 }), far = await draw({}, 'distance')
          let inside = 0, outside = 0, edge = 0
          for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) {
            const d = dist(px + 0.5 - S / 2, py + 0.5 - S / 2)
            const where = () => `${name}: pixel ${px},${py}, ${d.toFixed(1)} px from the edge`
            if (Math.abs(d) > 1.6) pixelIs(at(hard, px, py)[0], d < 0 ? 255 : 0, 1, where)
            if (d < -1.6) inside++; else if (d > 1.6) outside++
            // Softness 20 plus the pixel edge: a blend from about 11 px inside to 11 px outside.
            const t = clamp((d + 10.9) / 21.8)
            pixelIs(at(soft, px, py)[0], 255 * (1 - t * t * (3 - 2 * t)), 8, () => `${where()}, soft`)
            if (d > 0 && d < 20) edge++
            pixelIs(at(far, px, py)[0], 255 * clamp(d / 512), 1.5, () => `${where()}, distance`)
          }
          assert(inside > 300 && outside > 300 && edge > 300, `${name}: ${inside} inside, ${outside} outside, ${edge} near`)
          keep(`shape ${name}`, b, hard)
        })
      }
      test(`${b} · shape: Scale keeps a crisp edge, Rotate turns it, a wired Tile repeats it without seams`, async () => {
        const box = { shape: 'box', width: 40, height: 20 }
        const draw = (params: Record<string, unknown>) => render(b, { nodes: [{ id: 'fx', type: 'shape', params: { ...box, ...params } }], edges: [['fx', 'mask', 'out', 'color']] })
        const check = (f: Frame, w: number, h: number, what: string) => {
          for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) {
            const dx = Math.abs(px + 0.5 - S / 2) - w / 2, dy = Math.abs(py + 0.5 - S / 2) - h / 2
            if (Math.min(Math.abs(dx), Math.abs(dy)) < 1.6) continue
            pixelIs(at(f, px, py)[0], dx < 0 && dy < 0 ? 255 : 0, 1, () => `${what}: pixel ${px},${py}`)
          }
        }
        check(await draw({ srt_scale: 2.5 }), 100, 50, 'scaled')
        check(await draw({ srt_rotate: 90 }), 20, 40, 'turned')
        const tiled = await render(b, {
          nodes: [{ id: 't', type: 'tile', params: { countX: 16, countY: 16 } }, { id: 'fx', type: 'shape', params: { shape: 'circle', size: 256 } }],
          edges: [['t', 'uv', 'fx', 'coords'], ['fx', 'mask', 'out', 'color']],
        })
        // 16 repeats over 512 px: 32 px cells, each with a circle 16 px across in its middle.
        for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) {
          const d = Math.hypot(((px + 0.5) % 32) - 16, ((py + 0.5) % 32) - 16) - 8
          if (Math.abs(d) > 1.6) pixelIs(at(tiled, px, py)[0], d < 0 ? 255 : 0, 1, () => `tiled: pixel ${px},${py}`)
        }
      })

      // ---- Gradient Transform ------------------------------------------------
      test(`${b} · gradient: Scale, Rotate and Offset move it the same way in Stretch and Pinned`, async () => {
        const stops = [{ position: 0, color: [0, 0, 0, 1] }, { position: 1, color: [1, 1, 1, 1] }]
        const draw = (params: Record<string, unknown>) => render(b, { nodes: [{ id: 'fx', type: 'gradient', params: { interpolation: 'linear', stops, ...params } }], edges: [['fx', 'color', 'out', 'color']] })
        // The same gradient twice: from the left edge of the canvas to the right one.
        const modes = {
          stretch: { drawMode: 'stretch', p0u: 0, p0v: 0.5, p1u: 1, p1v: 0.5 },
          pinned: { drawMode: 'pinned', p0x: -S / 2, p0y: 0, p1x: S / 2, p1y: 0 },
        }
        for (const [mode, points] of Object.entries(modes)) {
          for (const [scale, turn, tx, ty] of [[1, 0, 0, 0], [2, 0, 0, 0], [1, 90, 0, 0], [1, 30, 0, 0], [1, 0, 30, 0], [1.5, 60, 20, -12]]) {
            const f = await draw({ ...points, srt_scale: scale, srt_rotate: turn, srt_translateX: tx, srt_translateY: ty })
            const a = (turn * Math.PI) / 180
            for (let py = 0; py < S; py += 3) for (let px = 0; px < S; px += 3) {
              // Undo the move, the turn and the scale, y up, about the middle.
              const dx = px + 0.5 - S / 2 - tx, dy = S / 2 - (py + 0.5) - ty
              const along = (dx * Math.cos(a) + dy * Math.sin(a)) / scale
              pixelIs(at(f, px, py)[0], 255 * clamp(along / S + 0.5), 1.5, () => `${mode} scale ${scale} turn ${turn} offset ${tx},${ty}: pixel ${px},${py}`)
            }
          }
        }
      })

      // ---- Dither shapes -----------------------------------------------------
      const AREA: Record<string, number> = {
        hexagon: 2 * Math.sqrt(3) * 0.42 ** 2,
        plus: 4 * 0.16 * 0.9 - 4 * 0.16 ** 2,
        ring: 2 * Math.PI * 0.32 * 0.22,
      }
      for (const [shape, area] of Object.entries(AREA)) {
        test(`${b} · dither: ${shape} covers the area its outline encloses`, async () => {
          const f = await render(b, { nodes: [solid('c', [1, 1, 1, 1]), { id: 'fx', type: 'dither', params: { shape, pixelSize: 32, dither: 0 } }], edges: [['c', 'color', 'fx', 'color'], ['fx', 'result', 'out', 'color']] })
          let lit = 0
          for (let i = 0; i < f.data.length; i += 4) if (f.data[i] > 127) lit++
          assertClose(lit / (S * S), area, 0.03, `${shape} coverage`)
          keep(shape, b, f)
        })
      }
    }
    test('the two backends draw the same glitch pattern, shapes and noise', () => {
      for (const [key, f] of Object.entries(kept)) {
        assert(f.webgpu && f.webgl2, `${key}: a backend is missing`)
        const d = differ(f.webgpu, f.webgl2)
        assert(d < 0.01, `${key}: ${(d * 100).toFixed(1)}% of pixels differ`)
      }
      assert(Object.keys(kept).length === 18, `only ${Object.keys(kept)} compared`)
    })

    if (SHOTS) process.on('exit', () => writeFileSync(resolve(SHOTS, 'image-effects.html'), `<style>body{display:flex;flex-wrap:wrap;font:10px sans-serif}figure{width:160px;margin:4px}</style>${sheet.join('')}`))
    await run('image-effects-gpu')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
