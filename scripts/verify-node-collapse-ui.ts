/**
 * Nodes folded down to their header, in the LIVE editor.
 *
 *  1. Folding hides the body, keeps every wire drawn, and gathers the wires on
 *     one dot per side. It is not an undo step and does not recompile.
 *  2. The header stays under the pointer, also for a node whose preview pushes it up.
 *  3. Hovering a dot names its wires; clicking it opens the node.
 *  4. A wire held over the header opens the node, and can then be dropped on a port.
 *  5. The state survives a reload.
 *
 * Screenshots: NODE_COLLAPSE_SHOTS=<dir> npm run verify:node-collapse-ui
 * Run: npm run verify:node-collapse-ui   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.NODE_COLLAPSE_SHOTS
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
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1 })
    await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' })
    const pageErrors: string[] = []
    page.on('pageerror', (e) => pageErrors.push(e.message))
    const ready = async () => {
      await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
      await page.waitForTimeout(1500)
    }
    const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }) }
    await page.goto(url)
    await ready()
    const ids = await page.evaluate(() => {
      const s = (window as Any).__sombra
      s.clearGraph()
      const num = s.createNode('float_constant', { x: -320, y: 300 })
      const nz = s.createNode('noise', { x: 0, y: 0 })
      const mix = s.createNode('arithmetic', { x: 360, y: 120 })
      const out = s.createNode('fragment_output', { x: 720, y: 0 })
      s.connect(num, nz, 'value', 'srt_scale')
      s.connect(nz, mix, 'value', 'in_0')
      s.connect(nz, mix, 'value', 'in_1')
      s.connect(mix, out, 'result', 'color')
      return { num, nz, mix, out }
    })
    await page.reload()
    await ready()
    pageErrors.length = 0 // the reload tears down a live WebGPU device mid-compile

    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
    const button = (id: string) => node(id).locator('[data-slot="node-collapse"]')
    const folded = (id: string) => node(id).locator('[data-collapsed="true"]').count().then((n) => n === 1)
    const state = () => page.evaluate(() => {
      const s = (window as Any).__sombra.stores
      const g = s.graph.getState()
      return { past: g._past.length, edges: g.edges.length, shader: s.compiler.getState().fragmentShader, ui: Object.fromEntries(g.nodes.map((n: Any) => [n.id, n.data.ui])) }
    })
    /** Screen position of both ends of every drawn wire that touches `id`. */
    const wireEnds = (id: string) => page.evaluate((nodeId) => {
      const edges = (window as Any).__sombra.stores.graph.getState().edges.filter((e: Any) => e.source === nodeId || e.target === nodeId)
      return edges.map((e: Any) => {
        const path = document.querySelector<SVGPathElement>(`.react-flow__edge[data-id="${CSS.escape(e.id)}"] path`)
        if (!path) return null
        const m = path.getScreenCTM()!
        const at = (t: number) => { const p = path.getPointAtLength(t).matrixTransform(m); return { x: p.x, y: p.y } }
        return { side: e.source === nodeId ? 'out' : 'in', p: e.source === nodeId ? at(0) : at(path.getTotalLength()) }
      })
    }, id)
    const onDots = async (id: string) => {
      const dot = async (side: string) => { const b = await node(id).locator(`[data-node-gather="${side}"]`).boundingBox(); return b && { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
      const dots: Any = { in: await dot('in'), out: await dot('out') }
      const ends = await wireEnds(id)
      assert(ends.length > 0 && ends.every(Boolean), `${ends.filter(Boolean).length} of ${ends.length} wires drawn`)
      for (const e of ends) {
        const d = dots[e.side]
        assert(d && Math.hypot(e.p.x - d.x, e.p.y - d.y) < 8, `an ${e.side} wire ends at ${JSON.stringify(e.p)}, its dot is at ${JSON.stringify(d)}`)
      }
      return ends.length
    }

    test('folding hides the body and gathers the wires; no undo step, no recompile', async () => {
      const a = await state()
      await shot('1-open')
      await button(ids.nz).click()
      await page.waitForTimeout(500)
      const h = (await node(ids.nz).boundingBox())!.height, head = (await node(ids.nz).locator('header').boundingBox())!.height
      assert(await folded(ids.nz) && Math.abs(h - head) < 1, `node ${h} px tall, header ${head}`)
      assert(await onDots(ids.nz) === 3, 'expected three wires on this node')
      const b = await state()
      assert(b.past === a.past, 'folding made an undo step')
      assert(!!a.shader && b.shader === a.shader && b.edges === a.edges, 'folding changed the shader or the wires')
      assert(b.ui[ids.nz]?.collapsed?.node === true, 'the state is not stored on the node')
      await shot('2-folded')
    })

    test('the header stays under the pointer when a preview had pushed it up', async () => {
      const pushed = await node(ids.mix).evaluate((el) => parseFloat(getComputedStyle(el.firstElementChild!).marginTop))
      assert(pushed < -50, `setup: this node's preview does not push the header up (${pushed})`)
      const header = async () => (await node(ids.mix).locator('header').boundingBox())!.y
      const before = await header()
      await button(ids.mix).click()
      await page.waitForTimeout(500)
      assert(await folded(ids.mix) && Math.abs(await header() - before) < 2, `the header moved from ${before} to ${await header()}`)
      await onDots(ids.mix)
      await shot('3-two-folded')
      await button(ids.mix).click()
      await page.waitForTimeout(600)
      assert(!(await folded(ids.mix)) && Math.abs(await header() - before) < 2, `opened again, the header is at ${await header()}, was ${before}`)
    })

    test('a dot names its wires, and a click on it opens the node', async () => {
      const dot = node(ids.nz).locator('[data-node-gather="in"]')
      await dot.hover()
      const tip = await node(ids.nz).locator('[role="tooltip"]').innerText()
      assert(/Scale/.test(tip) && /Number\.value/.test(tip), `the list reads ${JSON.stringify(tip)}`)
      await shot('4-wire-list')
      await dot.click()
      await page.waitForTimeout(300)
      assert(!(await folded(ids.nz)), 'the node stayed folded')
      await button(ids.nz).click()
    })

    test('the folded state survives a reload', async () => {
      await page.waitForTimeout(700)
      await page.reload()
      await ready()
      assert(await folded(ids.nz) && !(await folded(ids.mix)), 'the folded nodes changed over the reload')
      await onDots(ids.nz)
      pageErrors.length = 0
    })

    test('a wire held over the header opens the node; passing over it does not', async () => {
      const from = (await node(ids.num).locator('.react-flow__handle.source').boundingBox())!
      const head = (await node(ids.nz).locator('header').boundingBox())!
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(head.x + 60, head.y + head.height / 2, { steps: 6 })
      await page.waitForTimeout(100)
      await page.mouse.move(head.x + 60, head.y - 60, { steps: 3 })
      await page.waitForTimeout(500)
      assert(await folded(ids.nz), 'passing over the header opened the node')
      await page.mouse.move(head.x + 60, head.y + head.height / 2, { steps: 3 })
      await page.waitForTimeout(600)
      assert(!(await folded(ids.nz)), 'holding the wire over the header did not open the node')
      const port = (await node(ids.nz).locator('.react-flow__handle[data-handleid="scale"], .react-flow__handle[data-handleid="seed"]').first().boundingBox())!
      const before = (await state()).edges
      await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2, { steps: 5 })
      await page.mouse.up()
      assert((await state()).edges === before + 1, 'the wire could not be dropped on a port of the opened node')
    })

    test('no page errors', () => { assert(pageErrors.length === 0, pageErrors.join(' | ')) })

    await run('verify-node-collapse-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

await main()
