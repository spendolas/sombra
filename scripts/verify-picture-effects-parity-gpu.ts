/**
 * Does every node that takes a picture draw the SAME picture on WebGL2 and WebGPU?
 *
 * A picture rendered by an earlier pass is stored in each backend's own orientation
 * (WebGL2 bottom-up, WebGPU top-down). An effect that works out where to sample in
 * Sombra's y-down space and forgets to convert is wrong on WebGL2 only, and often only
 * away from its defaults: Warp bent the picture the other way vertically, Polar mirrored
 * Center Y, Tile mirrored the wrong rows. All three compiled cleanly.
 *
 * SCENES ARE BUILT FROM THE REGISTRY, so a new effect or option is covered on arrival.
 * For every node with a `textureInput`: its defaults, every enum option (with the
 * `showWhen` parents it needs), every visible slider moved off its default, every
 * connectable slider driven by a wire that changes down the frame, and, where the node
 * has one, a wired `coords`.
 *
 * Mechanism-engaged:
 *   - each frame must differ from its own vertical mirror, so a flipped backend can't pass;
 *   - each node must change the plain picture in at least one scene, on both backends.
 *
 * WebGPU draws into a texture of ours that is read back, so this also runs on Chrome's
 * software adapter (same approach as verify-image-effects-gpu.ts).
 *
 * Contact sheet:  PICTURE_PARITY_SHOTS=<dir> npm run verify:picture-parity:gpu
 * One node only:  PICTURE_PARITY_ONLY=warp npm run verify:picture-parity:gpu
 * Run: npm run verify:picture-parity:gpu   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { test, run, assert } from './blur-bakeoff/lib/test-util'
import { ALL_NODES } from '../src/nodes/index'
import { defaultParams } from '../src/nodes/default-params'
import type { NodeDefinition, NodeParameter } from '../src/nodes/types'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.PICTURE_PARITY_SHOTS
const ONLY = process.env.PICTURE_PARITY_ONLY
/** Not a multiple of the default cell sizes, so a grid counted from the wrong edge shows. */
const S = 116
/** Largest mean difference per channel, out of 255. Correct scenes sit well under this. */
const MAX_MEAN = 1.5
/**
 * Known differences that are reported but don't fail the run. FBM over Worley is identical on
 * Chrome's software adapter and differs by 2.4 to 4.0 on an AMD GPU (Metal), so the two shaders
 * agree and the hardware's arithmetic does not. Cause not investigated. FBM's other scenes share
 * its coordinates and still catch a flip.
 */
const KNOWN = ['fbm · noiseType=worley', 'fbm · noiseType=worley_fast', 'fbm · noiseType=worley2d']
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const BACKENDS = ['webgpu', 'webgl2'] as const

interface NodeSpec { id: string; type: string; params: Record<string, unknown> }
type EdgeSpec = [string, string, string, string]
interface Scene { node: string; label: string; nodes: NodeSpec[]; edges: EdgeSpec[]; anchor?: [number, number] }

const IMAGE: NodeSpec = { id: 'img', type: 'image', params: { imageData: 'x', imageName: 'p', imageAspect: 1 } }

/** What a param must be set alongside for its `showWhen` to hold. */
function parents(def: NodeDefinition, p: NodeParameter): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const now = defaultParams(def)
  for (const [key, want] of Object.entries(p.showWhen ?? {})) {
    const options = Array.isArray(want) ? want : [want]
    out[key] = options.includes(now[key] as string) ? now[key] : options[0]
  }
  return out
}

/** A value clearly off the default, and inside the range. */
function moved(p: NodeParameter): number {
  const from = p.default as number, max = p.max ?? 1, min = p.min ?? 0
  const room = max - from
  const v = room > 0 ? from + room * 0.3 : from - (from - min) * 0.3
  return p.step === 1 ? Math.round(v) : v
}

function scenesFor(def: NodeDefinition): Scene[] {
  const input = def.inputs.find((i) => i.textureInput)
  const params = def.params ?? []
  let scene = (label: string, own: Record<string, unknown>, extra: NodeSpec[] = [], wires: EdgeSpec[] = []): Scene => ({
    node: def.type, label,
    nodes: [
      ...(input ? [IMAGE] : []),
      { id: 'fx', type: def.type, params: { ...defaultParams(def), ...own } },
      ...extra,
    ],
    edges: [...(input ? [['img', 'color', 'fx', input.id] as EdgeSpec] : []), ['fx', def.outputs[0].id, 'out', 'color'], ...wires],
  })
  if (def.type === 'displace') {
    // Without a map Displace does nothing; every scene below gets one.
    const bare = scene
    scene = (label, own, extra = [], wires = []) => bare(label, own,
      [{ id: 'map', type: 'noise', params: { noiseType: 'simplex', srt_scale: 0.2 } }, ...extra],
      [['map', 'value', 'fx', 'map'], ...wires])
  }
  const out = [scene('defaults', {})]
  for (const p of params) {
    if (p.hidden) continue
    const needs = parents(def, p)
    if (p.type === 'enum') {
      for (const o of p.options ?? []) if (o.value !== p.default) out.push(scene(`${p.id}=${o.value}`, { ...needs, [p.id]: o.value }))
    } else if (p.type === 'float') {
      out.push(scene(`${p.id}=${moved(p)}`, { ...needs, [p.id]: moved(p) }))
      // A wire that runs from the default at the top to the moved value at the bottom.
      // Not Seed: a seed is hashed, so one that runs smoothly over thousands turns the last
      // bit of rounding into a different random number on each GPU.
      if (p.connectable && p.id !== 'seed') {
        out.push(scene(`${p.id} wired`, needs, [
          { id: 'grad', type: 'gradient', params: { gradientType: 'linear', drawMode: 'stretch', p0u: 0.5, p0v: 0, p1u: 0.5, p1v: 1, interpolation: 'linear' } },
          { id: 'range', type: 'remap', params: { inMin: 0, inMax: 1, outMin: p.default, outMax: moved(p) } },
        ], [['grad', 'value', 'range', 'value'], ['range', 'result', 'fx', p.id]]))
      }
    }
  }
  if (def.inputs.some((i) => i.id === 'coords')) {
    out.push(scene('coords wired', {}, [{ id: 'uv', type: 'uv_transform', params: { srt_scaleX: 0.3, srt_scaleY: 0.3, srt_rotate: 20 } }], [['uv', 'uv', 'fx', 'coords']]))
  }
  for (const [name, anchor] of [['top', [0.5, 0]], ['bottom', [0.5, 1]]] as const) out.push({ ...scene(`anchor ${name}`, {}), anchor: [...anchor] })
  // Two options that only show their orientation together.
  const both = params.filter((p) => p.id === 'edge' || p.id === 'strength')
  if (both.length === 2) {
    for (const edge of ['repeat', 'mirror']) out.push(scene(`strength=1, edge=${edge}`, { strength: 1, edge }))
  }
  return out
}

async function main() {
  // Image is the picture every scene starts from; the plain-picture test covers it.
  const effects = ALL_NODES.filter((n) => n.type !== 'image' && n.inputs.some((i) => i.textureInput || String(i.default).startsWith('auto_')) && (!ONLY || ONLY.split(',').includes(n.type)))
  const scenes = effects.flatMap(scenesFor)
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
      ;(window as Any).__draw = async (backend: string, nodes: Any[], edges: Any[], anchor: [number, number]) => {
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
    if (SHOTS) await page.evaluate(() => { (window as Any).__shots = true })

    console.log(`  webgpu: ${opened.webgpu ?? 'missing'} · webgl2: ${opened.webgl2 ?? 'missing'}`)
    console.log(`  ${scenes.length} scenes from ${effects.length} nodes`)
    test('both backends came up — a skipped backend is a failure here', () => assert(BACKENDS.every((b) => b in opened), `only ${Object.keys(opened)}`))

    const mean = (a: number[], b: number[]) => {
      let sum = 0
      for (let i = 0; i < a.length; i++) if (i % 4 !== 3) sum += Math.abs(a[i] - b[i])
      return sum / (a.length * 0.75)
    }
    const vflip = (px: number[]) => {
      const out: number[] = []
      for (let y = S - 1; y >= 0; y--) for (let i = 0; i < S * 4; i++) out.push(px[y * S * 4 + i])
      return out
    }
    const draw = async (b: string, s: Pick<Scene, 'nodes' | 'edges' | 'anchor'>): Promise<{ data: number[]; png: string }> => {
      const nodes = [...s.nodes, { id: 'out', type: 'fragment_output', params: {} }]
        .map((n) => ({ id: n.id, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type: n.type, params: n.params } }))
      const edges = s.edges.map(([a, ah, t, th], i) => ({ id: `e${i}`, source: a, sourceHandle: ah, target: t, targetHandle: th }))
      const f = await page.evaluate(([b, n, e, a]) => (window as Any).__draw(b, n, e, a), [b, nodes, edges, s.anchor ?? [0.5, 0.5]] as const)
      assert(f.data.length === S * S * 4, `frame has ${f.data.length} bytes`)
      return f
    }

    const plain: Record<string, number[]> = {}
    test('the plain picture is the same on both backends', async () => {
      const s = { nodes: [IMAGE], edges: [['img', 'color', 'out', 'color']] as EdgeSpec[] }
      for (const b of BACKENDS) plain[b] = (await draw(b, s)).data
      assert(mean(plain.webgpu, plain.webgl2) < 0.5, `mean difference ${mean(plain.webgpu, plain.webgl2)}`)
    })

    const sheet: string[] = []
    const change: Record<string, number> = {}
    const upright: Record<string, number> = {}
    let worst = { d: -1, name: '' }
    for (const s of scenes) {
      const name = `${s.node} · ${s.label}`
      test(name, async () => {
        const gpu = await draw('webgpu', s), gl = await draw('webgl2', s)
        const d = mean(gpu.data, gl.data)
        if (SHOTS) sheet.push(`<figure><img src="${gpu.png}"><img src="${gl.png}"><figcaption>${name}: ${d.toFixed(2)}</figcaption></figure>`)
        const both = Math.min(mean(gpu.data, plain.webgpu), mean(gl.data, plain.webgl2))
        change[s.node] = Math.max(change[s.node] ?? 0, both)
        upright[s.node] = Math.max(upright[s.node] ?? 0, mean(gpu.data, vflip(gpu.data)))
        if (d > MAX_MEAN && KNOWN.includes(name)) {
          console.log(`  KNOWN difference, not counted: ${name} ${d.toFixed(2)}`)
          return
        }
        assert(d <= MAX_MEAN, `the backends differ by ${d.toFixed(2)} of 255 on average`)
        if (d > worst.d) worst = { d, name }
      })
    }
    for (const e of effects) {
      test(`${e.type} has a scene a vertical flip would change`, () => assert(upright[e.type] > 4, `largest difference from its own mirror ${upright[e.type]}`))
      // Stack shows its backdrop until a layer is wired, so its picture may be unchanged.
      if (e.type === 'stack') continue
      test(`${e.type} really changes the picture`, () => assert(change[e.type] > 1, `largest change ${change[e.type]}`))
    }
    if (SHOTS) process.on('exit', () => writeFileSync(resolve(SHOTS, 'picture-parity.html'), `<style>body{display:flex;flex-wrap:wrap;font:10px sans-serif}figure{margin:4px;width:262px}</style>${sheet.join('')}`))
    process.on('exit', () => console.log(`  largest difference that passed: ${worst.d.toFixed(2)} (${worst.name}; limit ${MAX_MEAN})`))
    await run('picture-parity-gpu')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
