/**
 * Node previews stay truthful: each one ends up showing its own node's CURRENT
 * state, whatever happened while it was being compiled or drawn.
 *
 * WHY THIS EXISTS. Previews compile in a worker and draw asynchronously, and
 * five holes made them unreliable:
 *  - an edit made while a preview was compiling was forgotten when the older
 *    answer landed, so the preview froze one edit behind;
 *  - an animated batch wrote its pictures after a newer one had been drawn;
 *  - animated batches overlapped on a slow GPU, so the queue only ever grew;
 *  - a draw the GPU rejected left the previous node's pixels in the shared
 *    readback buffer, which were then shown as this node's;
 *  - chains over 6 passes got no picture (or kept an old one), so a Pyramid
 *    Blur lost its preview as its Radius grew.
 *
 * The races are made deterministic by slowing the worker or the bitmap step, and
 * each case asserts that the race really happened before checking the outcome.
 *
 * Screenshots: NODE_PREVIEWS_SHOTS=<dir> npm run verify:node-previews-ui
 * Run: npm run verify:node-previews-ui   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser, type Page } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.NODE_PREVIEWS_SHOTS
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
type RGB = [number, number, number]

const t0 = Date.now()
/** A stuck browser must fail the check, not hang it. */
const HARD_LIMIT_MS = 120_000

const RED = [1, 0, 0, 1]
const GREEN = [0, 1, 0, 1]
const BLUE = [0, 0, 1, 1]
const is = (c: RGB | null, want: number[]) => !!c && c.every((v, i) => Math.abs(v - want[i] * 255) < 12)
const show = (c: RGB | null) => JSON.stringify(c)

const INIT = `
  globalThis.__name = globalThis.__name || ((f) => f);
  window.__workerDelay = 0; window.__bitmapDelay = 0; window.__inFlight = 0; window.__posts = [];
  const RealWorker = window.Worker;
  window.Worker = class extends RealWorker {
    constructor(...a) {
      super(...a);
      this.addEventListener('message', (e) => { if (String(e.data?.type).startsWith('preview')) window.__inFlight--; });
    }
    postMessage(data, ...rest) {
      if (!String(data?.type).startsWith('preview')) return super.postMessage(data, ...rest);
      window.__inFlight++;
      window.__posts.push(data.targetNodeId);
      if (!window.__workerDelay) return super.postMessage(data, ...rest);
      const snapshot = structuredClone(data);
      setTimeout(() => super.postMessage(snapshot, ...rest), window.__workerDelay);
    }
  };
  const cib = window.createImageBitmap;
  window.__bitmaps = 0;
  window.createImageBitmap = async (src, ...rest) => {
    if (src instanceof ImageData) { window.__bitmaps++; if (window.__bitmapDelay) await new Promise((r) => setTimeout(r, window.__bitmapDelay)); }
    return cib.call(window, src, ...rest);
  };
`

async function preview(page: Page, id: string): Promise<RGB | null> {
  return page.evaluate(async ({ id, url }) => {
    const { usePreviewStore } = await import(/* @vite-ignore */ url)
    const b = usePreviewStore.getState().previews[id]
    if (!b) return null
    const c = document.createElement('canvas')
    c.width = c.height = 9
    const g = c.getContext('2d')!
    g.drawImage(b, 0, 0, 9, 9)
    const d = g.getImageData(4, 4, 1, 1).data
    return [d[0], d[1], d[2]] as [number, number, number]
  }, { id, url: '/src/stores/previewStore.ts' })
}

const call = (page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(({ fn, args }) => (window as Any).__sombra[fn](...args), { fn, args })
const set = (page: Page, key: string, value: unknown) =>
  page.evaluate(({ key, value }) => { (window as Any)[key] = value }, { key, value })
const inFlight = (page: Page) => page.evaluate(() => (window as Any).__inFlight as number)

async function suite(browser: Browser, url: string, backend: 'webgl2' | 'webgpu') {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1 })
  const page = await context.newPage()
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  page.setDefaultTimeout(30000)
  const step = (name: string) => { if (process.env.VERBOSE) console.log(`  [${backend} ${((Date.now() - t0) / 1000).toFixed(1)}s] ${name}`) }
  step('open')
  await page.addInitScript({ content: INIT })
  await page.goto(backend === 'webgl2' ? `${url}?backend=webgl2` : url)
  await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
  const actual = await page.evaluate(() => (window as Any).__sombra.renderer.backend)
  test(`${backend}: running on the intended backend`, () => assert(actual === backend, `ran on ${actual}`))
  const add = (type: string, x: number, y: number, params = {}) => call(page, 'createNode', type, { x, y }, params) as Promise<string>
  const settle = (ms = 1200) => page.waitForTimeout(ms)
  await call(page, 'clearGraph')
  await settle(500)

  step('edit during compile')
  // --- 1. an edit made while the preview is compiling -------------------------
  {
    // One flat colour. (The Color node itself has no preview.)
    const flat = (c: number[]) => ({ colorA: c, colorB: c })
    const id = await add('checkerboard', 100, 100, flat(RED))
    await settle()
    const before = await preview(page, id)
    await set(page, '__workerDelay', 500)
    await call(page, 'setParams', id, flat(GREEN))
    await page.waitForTimeout(200)
    const pending = await inFlight(page)
    await call(page, 'setParams', id, flat(BLUE))
    await settle(2500)
    await set(page, '__workerDelay', 0)
    const after = await preview(page, id)
    test(`${backend}: an edit made during a compile reaches the preview`, () => {
      assert(is(before, RED), `did not start red: ${show(before)}`)
      assert(pending > 0, 'no compile was in flight at the second edit — race not exercised')
      assert(is(after, BLUE), `frozen: shows ${show(after)}, the node is blue`)
    })

    // --- 2. node deleted while compiling: no ghost under its id ---------------
    await set(page, '__workerDelay', 500)
    await call(page, 'setParams', id, flat(GREEN))
    await page.waitForTimeout(200)
    const pendingDelete = await inFlight(page)
    await call(page, 'removeNode', id)
    await settle(1200)
    await set(page, '__workerDelay', 0)
    const ghost = await preview(page, id)
    test(`${backend}: a deleted node leaves no preview behind`, () => {
      assert(pendingDelete > 0, 'no compile was in flight at the delete')
      assert(ghost === null, `ghost preview ${show(ghost)}`)
    })
  }

  step('late animated frame')
  // --- 3. animated batch landing after a newer still picture -----------------
  if (backend === 'webgpu') {
    // (WebGL2 draws synchronously; its batch cannot be overtaken for long.)
    await call(page, 'clearGraph')
    const time = await add('time', 0, 0)
    const cols: string[] = []
    for (let i = 0; i < 5; i++) {
      const c = await add('combine_vec3', 250 + i * 250, 100)
      await call(page, 'connect', time, c, 'time', 'x')
      cols.push(c)
    }
    await settle(1500)
    // Unwire a node right after the batch has drawn it. Its new, still picture is
    // then stored while the batch is busy with the other nodes, and the batch
    // finishes last, holding the outdated picture.
    await set(page, '__bitmapDelay', 150)
    const r = await page.evaluate(async ({ target, url }) => {
      const w = window as Any
      const g = w.__sombra.stores.graph
      const { usePreviewStore } = await import(/* @vite-ignore */ url)
      const log: string[] = []
      const off = usePreviewStore.subscribe((n: Any, p: Any) => {
        const changed = Object.keys(n.previews).filter((k) => n.previews[k] !== p.previews[k])
        if (changed.length > 1) log.push('batch')
        else if (changed[0] === target) log.push('alone')
      })
      const until = async (f: () => boolean) => {
        const end = performance.now() + 10000
        while (!f()) { if (performance.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)) }
      }
      await until(() => log.includes('batch')) // a batch has just ended …
      const drawn = w.__bitmaps
      await until(() => w.__bitmaps > drawn) // … and the next has drawn its first node
      log.length = 0
      w.__sombra.removeEdge(g.getState().edges.find((e: Any) => e.target === target).id)
      await until(() => log.includes('batch'))
      off()
      return log
    }, { target: cols[0], url: '/src/stores/previewStore.ts' })
    await settle(1500)
    await set(page, '__bitmapDelay', 0)
    const still = await preview(page, cols[0])
    test(`${backend}: a late animated frame never replaces a newer picture`, () => {
      assert(r[0] === 'alone' && r[1] === 'batch', `the race did not happen: ${r.join(', ')}`)
      assert(is(still, [0, 0, 0]), `shows ${show(still)}, the unwired node is black`)
    })
  }

  step('rejected draw')
  // --- 4. rejected draw must not show another node's pixels ------------------
  if (backend === 'webgpu') {
    const r = await page.evaluate(async ({ RED }) => {
      const s = (window as Any).__sombra
      const { WebGPUPreviewRenderer } = await import(/* @vite-ignore */ '/src/webgpu/preview-renderer.ts' as string)
      const device = s.renderer.getDevice() as GPUDevice
      const pr = new WebGPUPreviewRenderer(device)
      let texture: GPUTexture | null = null
      pr.setImageTextureProvider(() => ({ texture, sampler: device.createSampler() }))
      await pr.init()
      const passes = (nodes: Any[], edges: Any[], id: string) => {
        const res = s.compileNodePreviewIR(nodes, edges, id)
        return res.wgslPasses.map((p: Any) => ({ ...p, userUniforms: res.userUniforms }))
      }
      const node = (id: string, type: string, params = {}) => ({ id, type: 'shaderNode', position: { x: 0, y: 0 }, data: { type, params } })
      const first = await pr.renderWGSLPreview(passes([node('c', 'color_constant', { color: RED })], [], 'c'))
      // An image whose texture was replaced (destroyed) as its preview was drawn.
      const nodes = [node('i', 'image', { imageData: 'data:,', imageAspect: 1 }), node('b', 'invert')]
      const edges = [{ id: 'e', source: 'i', target: 'b', sourceHandle: 'color', targetHandle: 'color', data: {} }]
      texture = device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING })
      texture.destroy()
      const second = await pr.renderWGSLPreview(passes(nodes, edges, 'b'))
      pr.dispose()
      const read = (b: ImageBitmap | null) => {
        if (!b) return null
        const c = document.createElement('canvas'); c.width = c.height = 9
        const g = c.getContext('2d')!; g.drawImage(b, 0, 0, 9, 9)
        return [...g.getImageData(4, 4, 1, 1).data].slice(0, 3) as [number, number, number]
      }
      return { first: read(first), second: read(second) }
    }, { RED })
    test(`${backend}: a draw the GPU rejects never shows another node's picture`, () => {
      assert(is(r.first, RED), `the first node did not draw: ${show(r.first)}`)
      assert(!is(r.second, RED), 'the second node shows the first node\'s red')
      assert(r.second === null, `a rejected draw returned a picture: ${show(r.second)}`)
    })
  }

  step('deep chains')
  // --- 5. deep chains --------------------------------------------------------
  {
    await call(page, 'clearGraph')
    await settle(300)
    const checker = await add('checkerboard', 0, 0, { colorA: RED, colorB: RED })
    const pyramid = await add('pyramid_blur', 260, 0, { radius: 4 })
    await call(page, 'connect', checker, pyramid, 'color', 'source')
    await settle()
    const small = await preview(page, pyramid)
    const radii: Array<[number, RGB | null, boolean]> = []
    let last = await previewRef(page, pyramid)
    for (const radius of [30, 60, 128]) {
      await call(page, 'setParams', pyramid, { radius })
      await settle()
      const ref = await previewRef(page, pyramid)
      radii.push([radius, await preview(page, pyramid), ref !== last])
      last = ref
    }
    // A chain of effects after it goes deeper still.
    let prev = pyramid
    const chain: string[] = []
    for (let i = 0; i < 3; i++) {
      const w = await add('kawase_blur', 520 + i * 260, 0, { radius: 10 })
      await call(page, 'connect', prev, w, 'color', 'source')
      chain.push(w)
      prev = w
    }
    await settle(2500)
    const chainColours = await Promise.all(chain.map((id) => preview(page, id)))
    if (SHOTS) await page.screenshot({ path: resolve(SHOTS, `node-previews-${backend}.png`) })
    test(`${backend}: Pyramid Blur keeps an up-to-date preview at every Radius`, () => {
      assert(is(small, RED), `radius 4 shows ${show(small)}`)
      for (const [r, c, fresh] of radii) {
        assert(is(c, RED), `radius ${r} shows ${show(c)}`)
        assert(fresh, `radius ${r}: the preview was not redrawn (kept the old picture)`)
      }
    })
    test(`${backend}: every node of a long effect chain has a preview`, () => {
      chainColours.forEach((c, i) => assert(is(c, RED), `effect ${i + 1} shows ${show(c)}`))
    })
  }

  test(`${backend}: no page errors`, () => assert(pageErrors.length === 0, pageErrors.slice(0, 3).join(' | ')))
  await context.close()
}

/** A per-bitmap identity, so "was it redrawn" does not depend on colour. */
async function previewRef(page: Page, id: string): Promise<number> {
  return page.evaluate(async ({ id, url }) => {
    const w = window as Any
    w.__refs ??= new WeakMap()
    w.__refCount ??= 0
    const { usePreviewStore } = await import(/* @vite-ignore */ url)
    const b = usePreviewStore.getState().previews[id]
    if (!b) return -1
    if (!w.__refs.has(b)) w.__refs.set(b, ++w.__refCount)
    return w.__refs.get(b)
  }, { id, url: '/src/stores/previewStore.ts' })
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
    if (process.env.VERBOSE) console.log(`  browser up at ${url} after ${(Date.now() - t0) / 1000}s`)
    const probe = await browser.newPage()
    await probe.goto(url)
    const hasWebGPU = await probe.evaluate(async () => !!(await (navigator as Any).gpu?.requestAdapter()))
    await probe.close()
    if (!hasWebGPU) {
      if (process.env.REQUIRE_WEBGPU) throw new Error('REQUIRE_WEBGPU is set but Chrome has no WebGPU adapter')
      console.log('  SKIPPED webgpu: this Chrome has no WebGPU adapter — that backend is NOT verified')
    }
    const backends = hasWebGPU ? (['webgpu', 'webgl2'] as const) : (['webgl2'] as const)
    await Promise.all(backends.map((b) => suite(browser!, url, b)))
  } finally {
    await browser?.close()
    await server?.close()
  }
  await run('node-previews-ui')
}

setTimeout(() => { console.error(`gave up after ${HARD_LIMIT_MS / 1000}s — the browser is stuck`); process.exit(1) }, HARD_LIMIT_MS).unref()
main().catch((e) => { console.error(e); process.exit(1) })
