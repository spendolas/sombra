/**
 * The preview as the node canvas's background, in the LIVE app, on both backends.
 *
 * Checks that the picture is really there (screenshot pixels against a colour the
 * graph makes), fills the canvas area, stays still while the graph pans, and that
 * everything above it still works: nodes, gizmo handles, controls, F / Esc, reload.
 *
 * Run: npm run verify:canvas-background-ui   (needs Chrome; `-- webgl2` or `-- webgpu` for one backend)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'
import { decodePng } from './blur-bakeoff/lib/png'

const ROOT = resolve(import.meta.dirname, '..')
const W = 1300, H = 800
const ONLY = process.argv[2]
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

async function main() {
  let server: ViteDevServer | undefined
  let browser: Browser | undefined
  try {
    server = await createServer({ configFile: resolve(ROOT, 'vite.config.ts'), root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (!url) throw new Error('vite gave no local URL')
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] })

    for (const backend of ['webgpu', 'webgl2'] as const) {
      if (ONLY && ONLY !== backend) continue
      const page = await browser.newPage({ viewport: { width: W, height: H } })
      await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' })
      const ready = () => page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
      const t = (name: string, fn: () => Promise<void>) => test(`${backend}: ${name}`, async () => { await page.bringToFront(); await fn() })
      const button = (name: string) => page.getByTitle(name, { exact: true }).or(page.getByLabel(name, { exact: true })).first()
      const settings = () => page.evaluate(() => (window as Any).__sombra.stores.settings.getState())
      const canvasBox = () => page.evaluate(() => {
        const c = document.querySelector('.object-fill') as HTMLCanvasElement
        const r = c.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height, buffer: c.width, host: !!c.closest('[data-testid="canvas-background-preview"]') }
      })
      const pixel = async (x: number, y: number) => {
        const png = decodePng(new Uint8Array(await page.screenshot({ type: 'png' })))
        const i = (y * png.width + x) * 4
        return [...png.data.subarray(i, i + 3)]
      }
      const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 4)
      const panBy = async (x: number, y: number) => {
        await page.mouse.move(640, 770)
        await page.mouse.down()
        await page.mouse.move(640 + x, 770 + y, { steps: 5 })
        await page.mouse.up()
        await page.waitForTimeout(100)
      }
      const nodeBox = async (id: string) => (await page.locator(`.react-flow__node[data-id="${id}"]`).boundingBox())!
      const select = (id: string) => page.evaluate((nid) => {
        const g = (window as Any).__sombra.stores.graph
        g.getState().setNodes(g.getState().nodes.map((n: Any) => ({ ...n, selected: n.id === nid })))
      }, id)

      await page.goto(backend === 'webgl2' ? `${url}?backend=webgl2` : url)
      await ready()
      assert((await page.evaluate(() => (window as Any).__sombra.renderer.backend)) === backend, `no ${backend} here`)

      // A flat colour, plus an unused Gradient whose handles we drag.
      const FLAT = [204, 51, 102]
      const ids = await page.evaluate(() => {
        const s = (window as Any).__sombra
        s.stores.settings.setState({ nodesPanelOpen: false, gizmoView: 'off', previewMode: 'docked', previewBackground: { mode: 'solid', color: '#1a1a2e' } })
        s.clearGraph()
        const color = s.createNode('color_constant', { x: 0, y: 0 }, { color: [0.8, 0.2, 0.4, 1] })
        const grad = s.createNode('gradient', { x: 300, y: 0 })
        const out = s.createNode('fragment_output', { x: 700, y: 0 })
        s.connect(color, out, 'color', 'color')
        return { color, grad, out }
      }) as { color: string; grad: string; out: string }
      await page.waitForTimeout(1200)

      t('the button puts the picture behind the nodes, filling the canvas area', async () => {
        const docked = await canvasBox()
        assert(!docked.host && docked.width < W * 0.6, JSON.stringify(docked))
        assert(!near(await pixel(W - 300, H - 20), FLAT), 'the colour was behind the nodes before')
        await button('Canvas background').click()
        await page.waitForTimeout(1200)
        const b = await canvasBox()
        assert(b.host && b.x === 0 && b.y === 0 && b.width === W && b.height === H, JSON.stringify(b))
        assert(b.buffer > docked.buffer, `drawn at the old size: ${docked.buffer} then ${b.buffer}`)
        const px = await pixel(W - 300, H - 20)
        assert(near(px, FLAT), `the background shows ${px}`)
      })

      t('nodes stay on top and solid, wires get a rim', async () => {
        const b = await nodeBox(ids.out)
        const x = Math.round(b.x + b.width / 2), y = Math.round(b.y + 8)
        const hit = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('.react-flow__node')?.getAttribute('data-id'), [x, y])
        assert(hit === ids.out, `on top there: ${hit}`)
        assert(!near(await pixel(Math.round(b.x + 12), y), FLAT), 'the picture shows through the node')
        assert(await page.locator('[data-wire-rim]').count() === 1, 'no rim')
      })

      t('panning moves the nodes, not the picture', async () => {
        const before = await nodeBox(ids.out), canvas = await canvasBox()
        await panBy(-90, -40)
        const after = await nodeBox(ids.out)
        assert(Math.abs(after.x - before.x + 90) < 2 && Math.abs(after.y - before.y + 40) < 2, 'the graph did not pan')
        assert(JSON.stringify(await canvasBox()) === JSON.stringify(canvas), 'the picture moved')
      })

      const handle = () => page.locator('.nopan.touch-none').first()
      const topAt = (x: number, y: number) => page.evaluate(([px, py]) => {
        const e = document.elementFromPoint(px, py)
        return e?.closest('.react-flow__node') ? 'node' : e?.matches('.nopan.touch-none') ? 'handle' : 'other'
      }, [x, y])

      t('gizmo handles: on the picture, under the nodes, draggable once clear', async () => {
        await page.evaluate((id) => (window as Any).__sombra.setParams(id, { p0u: 0.62, p0v: 0.3, p1u: 0.8, p1v: 0.5 }), ids.grad)
        const defs = await page.evaluate((id) => (window as Any).__sombra.stores.graph.getState().nodes.find((n: Any) => n.id === id).data.params, ids.grad)
        await select(ids.grad)
        await handle().waitFor()
        const a = (await handle().boundingBox())!
        const at = { x: a.x + a.width / 2, y: a.y + a.height / 2 }
        // Lay a node over the handle, then take it away again.
        const g = await nodeBox(ids.grad)
        await page.evaluate(([dx, dy, id]) => {
          const s = (window as Any).__sombra.stores.graph
          const z = new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')!).transform).a
          s.getState().setNodes(s.getState().nodes.map((n: Any) => n.id === id ? { ...n, position: { x: n.position.x + dx / z, y: n.position.y + dy / z } } : n))
        }, [at.x - g.x - g.width / 2, at.y - g.y - 40, ids.grad] as const)
        await page.waitForTimeout(100)
        assert(await topAt(at.x, at.y) === 'node', `over a node: ${await topAt(at.x, at.y)}`)
        await page.evaluate((id) => {
          const s = (window as Any).__sombra.stores.graph
          s.getState().setNodes(s.getState().nodes.map((n: Any) => n.id === id ? { ...n, position: { x: 300, y: 0 } } : n))
        }, ids.grad)
        await page.waitForTimeout(100)
        assert(await topAt(at.x, at.y) === 'handle', `in the clear: ${await topAt(at.x, at.y)}`)
        const vp = await page.locator('.react-flow__viewport').evaluate((e) => getComputedStyle(e).transform)
        await page.mouse.move(at.x, at.y)
        await page.mouse.down()
        await page.mouse.move(at.x + 60, at.y + 25, { steps: 4 })
        await page.mouse.up()
        await page.waitForTimeout(100)
        const b = (await handle().boundingBox())!
        assert(Math.abs(b.x - a.x - 60) < 1 && Math.abs(b.y - a.y - 25) < 1, `it went to ${b.x - a.x}, ${b.y - a.y}`)
        const now = await page.evaluate((id) => (window as Any).__sombra.stores.graph.getState().nodes.find((n: Any) => n.id === id).data.params, ids.grad)
        assert(JSON.stringify(now) !== JSON.stringify(defs), 'no value changed')
        assert(await page.locator('.react-flow__viewport').evaluate((e) => getComputedStyle(e).transform) === vp, 'the drag panned the canvas')
      })

      t('switching mode keeps the handles of the selected node', async () => {
        for (const mode of ['docked', 'floating', 'fullwindow', 'docked', 'floating', 'background']) {
          await page.evaluate((m) => (window as Any).__sombra.stores.settings.getState().setPreviewMode(m), mode)
          await page.waitForTimeout(300)
          assert(await handle().isVisible(), `none in ${mode}`)
          const c = await canvasBox(), a = (await handle().boundingBox())!
          assert(a.x >= c.x - 8 && a.y >= c.y - 8 && a.x < c.x + c.width && a.y < c.y + c.height, `off the picture in ${mode}`)
        }
      })

      t('F shows the picture alone, Esc comes back here', async () => {
        await page.mouse.click(640, 770)
        await page.keyboard.press('f')
        await page.waitForTimeout(200)
        assert((await settings()).previewMode === 'fullwindow', 'F did nothing')
        await page.keyboard.press('Escape')
        await page.waitForTimeout(200)
        assert((await settings()).previewMode === 'background' && (await canvasBox()).host, 'Esc went elsewhere')
      })

      t('a shader error is readable, clear of the zoom bar', async () => {
        await page.evaluate(() => (window as Any).__sombra.stores.compiler.getState().setErrors([{ message: 'Test failure', severity: 'error' }]))
        const banner = page.getByRole('alert')
        await banner.click()
        assert(await page.getByText('Test failure').isVisible(), 'it did not open')
        const a = (await banner.boundingBox())!, z = (await page.locator('.react-flow__panel.bottom.left').first().boundingBox())!
        assert(a.x >= z.x + z.width, 'it covers the zoom bar')
        await page.evaluate(() => (window as Any).__sombra.stores.compiler.getState().setErrors([]))
      })

      t('it is there after a reload, and docking leaves it', async () => {
        await page.reload()
        await ready()
        await page.waitForTimeout(1200)
        assert((await canvasBox()).host && near(await pixel(W - 300, H - 20), FLAT), 'not after the reload')
        await button('Horizontal split').click()
        await page.waitForTimeout(400)
        const b = await canvasBox()
        assert(!b.host && b.width < W * 0.6, JSON.stringify(b))
        assert(!near(await pixel(W - 300, H - 20), FLAT) && await page.locator('[data-wire-rim]').count() === 0, 'the picture stayed behind the nodes')
      })
    }

    await run('verify-canvas-background-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

await main()
