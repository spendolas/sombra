/**
 * An image saved in the graph must appear after a page load WITHOUT touching
 * the canvas — in the main preview and in downstream node thumbnails.
 *
 * WHY THIS EXISTS. The renderer initialises asynchronously. The effect that
 * uploads Image-node textures bailed while the renderer was still null and only
 * re-ran when `nodes` changed, so an image restored from localStorage stayed
 * blank until the user nudged a node. On WebGPU the texture then lands
 * asynchronously, and a thumbnail redrawn before that stayed blank as well.
 *
 * The race is made deterministic: the renderer module is held back until well
 * after the graph has settled. "Mechanism engaged" is asserted, not assumed —
 * the last `nodes` change must precede renderer-ready, otherwise a late React
 * Flow measurement would re-run the effect and hide the bug.
 *
 * Runs on both backends. WebGPU is skipped with a printed notice (never counted
 * as a pass) when Chrome has no adapter; REQUIRE_WEBGPU=1 makes that a failure.
 *
 * Screenshots: IMAGE_ON_LOAD_SHOTS=<dir> npm run verify:image-on-load-ui
 * Run: npm run verify:image-on-load-ui   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.IMAGE_ON_LOAD_SHOTS
const HOLD_MS = 2500
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
type RGB = [number, number, number]

interface Result {
  backend: string
  touchedAfterReady: boolean
  slowUploads: number
  main: RGB | null
  thumb: RGB | null
}

/** The fixture image is solid (230, 40, 200); no default or placeholder is close. */
const isFixture = (c: RGB | null) =>
  !!c && Math.abs(c[0] - 230) < 12 && Math.abs(c[1] - 40) < 12 && Math.abs(c[2] - 200) < 12

async function loadWithSavedImage(browser: Browser, url: string, backend: 'webgl2' | 'webgpu'): Promise<Result> {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 })
  const page = await context.newPage()
  // WebGPU uploads go through createImageBitmap(<img>); slowing it guarantees the
  // thumbnail is first rendered before the texture exists (the second race).
  await page.addInitScript({ content: `
    globalThis.__name = globalThis.__name || ((f) => f);
    window.__slowUploads = 0;
    const cib = window.createImageBitmap;
    window.createImageBitmap = async function (src, ...rest) {
      if (src instanceof HTMLImageElement) { window.__slowUploads++; await new Promise((r) => setTimeout(r, 700)); }
      return cib.call(window, src, ...rest);
    };
  ` })
  const target = backend === 'webgl2' ? `${url}?backend=webgl2` : url
  const ready = () => page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
  try {
    await page.goto(target)
    await ready()
    await page.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = c.height = 1024
      const g = c.getContext('2d')!
      g.fillStyle = 'rgb(230,40,200)'
      g.fillRect(0, 0, 1024, 1024)
      const s = (window as Any).__sombra
      s.clearGraph()
      const out = s.createNode('fragment_output', { x: 420, y: 80 })
      const img = s.createNode('image', { x: 120, y: 80 }, { imageData: c.toDataURL('image/png'), imageName: 'fixture.png', imageAspect: 1, imageWidth: 1024, imageHeight: 1024 })
      s.connect(img, out, 'color', 'color')
      // Image nodes hide their own thumbnail, so read one hop downstream —
      // Brightness/Contrast at its defaults passes the colour through.
      const bc = s.createNode('brightness_contrast', { x: 420, y: 320 })
      s.connect(img, bc, 'color', 'color')
    })
    await page.waitForTimeout(1500)

    // Reload with the renderer held back, and touch nothing from here on.
    await page.route(/\/src\/(webgl|webgpu)\/renderer\.ts/, async (route) => {
      await new Promise((r) => setTimeout(r, HOLD_MS))
      await route.continue()
    })
    await page.reload()
    await page.waitForFunction(() => !!(window as Any).__sombra?.stores?.graph)
    await page.evaluate(() => {
      const w = window as Any
      w.__lastNodesChange = performance.now()
      w.__sombra.stores.graph.subscribe((s: Any, p: Any) => { if (s.nodes !== p.nodes) w.__lastNodesChange = performance.now() })
    })
    assert(!(await page.evaluate(() => !!(window as Any).__sombra.renderer)), 'the renderer was not held back — the race under test did not happen')
    await ready()
    const readyAt = await page.evaluate(() => performance.now())
    await page.waitForTimeout(3000)
    if (SHOTS) await page.screenshot({ path: resolve(SHOTS, `image-on-load-${backend}.png`) })

    return await page.evaluate(async ({ readyAt, previewStoreUrl }) => {
      const w = window as Any
      const s = w.__sombra
      const centre = (src: CanvasImageSource): RGB => {
        const c = document.createElement('canvas')
        c.width = c.height = 9
        const g = c.getContext('2d')!
        g.drawImage(src, 0, 0, 9, 9)
        const d = g.getImageData(4, 4, 1, 1).data
        return [d[0], d[1], d[2]]
      }
      let main: RGB | null = null
      const shot = s.renderer.captureThumbnail()
      if (shot) {
        const im = new Image()
        im.src = shot
        await im.decode()
        main = centre(im)
      }
      const id = s.stores.graph.getState().nodes.find((n: Any) => n.data.type === 'brightness_contrast').id
      // Same module instance the app uses (vite dev serves it un-bundled).
      const { usePreviewStore } = await import(/* @vite-ignore */ previewStoreUrl)
      const bitmap = usePreviewStore.getState().previews[id]
      return {
        backend: s.renderer.backend,
        touchedAfterReady: w.__lastNodesChange >= readyAt,
        slowUploads: w.__slowUploads,
        main,
        thumb: bitmap ? centre(bitmap) : null,
      }
    }, { readyAt, previewStoreUrl: '/src/stores/previewStore.ts' })
  } finally {
    await context.close()
  }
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

    const probe = await browser.newPage()
    await probe.goto(url)
    const hasWebGPU = await probe.evaluate(async () => !!(await (navigator as Any).gpu?.requestAdapter()))
    await probe.close()

    const backends: Array<'webgl2' | 'webgpu'> = hasWebGPU ? ['webgl2', 'webgpu'] : ['webgl2']
    if (!hasWebGPU) {
      if (process.env.REQUIRE_WEBGPU) throw new Error('REQUIRE_WEBGPU is set but Chrome has no WebGPU adapter')
      console.log('  SKIPPED webgpu: this Chrome has no WebGPU adapter — that backend is NOT verified')
    }
    const results = await Promise.all(backends.map((b) => loadWithSavedImage(browser!, url, b)))
    for (const [i, backend] of backends.entries()) {
      const r = results[i]
      console.log(`  ${backend}: ${JSON.stringify(r)}`)
      test(`${backend}: the race under test happened (graph settled before the renderer, on the right backend)`, () => {
        assert(r.backend === backend, `ran on ${r.backend}`)
        assert(!r.touchedAfterReady, 'nodes changed after the renderer was ready — the upload could have been retriggered by accident')
        assert(backend === 'webgl2' || r.slowUploads > 0, 'no image upload went through createImageBitmap — the slow-upload race was not exercised')
      })
      test(`${backend}: the main preview shows the saved image untouched`, () => {
        assert(isFixture(r.main), `centre pixel is ${JSON.stringify(r.main)}, not the image colour`)
      })
      test(`${backend}: the thumbnail of the node after it shows it too`, () => {
        assert(isFixture(r.thumb), `thumbnail centre is ${JSON.stringify(r.thumb)}, not the image colour`)
      })
    }
  } finally {
    await browser?.close()
    await server?.close()
  }
  await run('image-on-load-ui')
}

main().catch((e) => { console.error(e); process.exit(1) })
