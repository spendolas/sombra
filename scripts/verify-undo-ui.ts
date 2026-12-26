/**
 * Undo and redo in the LIVE editor — real mouse and keyboard in headless Chrome.
 * Every edit is one step, and the picture follows: each check that undoes also
 * redoes, and compares the whole graph, not only the value it touched.
 *
 * Run: npm run verify:undo-ui   (needs Chrome)   Screenshots: UNDO_SHOTS=<dir>
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.UNDO_SHOTS
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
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
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1 })
    await context.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' })
    const page = await context.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (e) => pageErrors.push(e.message))
    const ready = async () => {
      await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
      await page.waitForTimeout(1500)
    }
    await page.goto(url)
    await ready()
    const ids = await page.evaluate(() => {
      const s = (window as Any).__sombra
      s.clearGraph()
      const g = s.createNode('gradient', { x: 0, y: 0 })
      const inv = s.createNode('invert', { x: 400, y: 0 }, { preserveAlpha: true })
      const math = s.createNode('arithmetic', { x: 900, y: 450 })
      const num = s.createNode('float_constant', { x: 500, y: 700 })
      const out = s.createNode('fragment_output', { x: 900, y: 0 })
      s.connect(g, inv, 'color', 'color')
      s.connect(inv, out, 'result', 'color')
      return { g, inv, math, num, out }
    })
    await page.reload() // re-frames the graph, and starts with an empty history
    await ready()
    pageErrors.length = 0 // the reload tears down a live WebGPU device mid-compile

    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
    const past = () => page.evaluate(() => (window as Any).__sombra.stores.graph.getState()._past.length as number)
    /** Everything an undo must bring back. */
    const graph = () => page.evaluate(() => {
      const s = (window as Any).__sombra.stores.graph.getState()
      return JSON.stringify({
        nodes: s.nodes.map((n: Any) => [n.id, n.position, n.data.label, n.data.params]),
        edges: s.edges.map((e: Any) => `${e.source}.${e.sourceHandle}>${e.target}.${e.targetHandle}`),
      })
    })
    const undo = () => page.keyboard.press(`${MOD}+z`)
    const redo = () => page.keyboard.press(`${MOD}+Shift+z`)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const spot = async (id: string, sel: string, index = 0) => {
      const b = await node(id).locator(sel).nth(index).boundingBox()
      if (!b) throw new Error(`${sel} of ${id} is not on screen`)
      return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2), b }
    }
    const track = (id: string, index = 0) => spot(id, '.h-slider-track.cursor-ew-resize', index)
    /** Do `edit`; it must add exactly `steps`, and undo / redo must walk them exactly. */
    const oneStep = async (edit: () => Promise<unknown>, steps = 1) => {
      const a = await graph(), n = await past()
      await edit()
      const b = await graph()
      assert(a !== b, 'the edit changed nothing')
      assert(await past() === n + steps, `${await past() - n} undo steps, expected ${steps}`)
      for (let i = 0; i < steps; i++) await undo()
      assert(await graph() === a, 'undo did not bring the graph back')
      for (let i = 0; i < steps; i++) await redo()
      assert(await graph() === b, 'redo did not bring the edit back')
      return [a, b]
    }

    test('nothing to undo after a load: both buttons are off', async () => {
      assert(await button('Undo').isDisabled() && await button('Redo').isDisabled(), 'a button is on')
      if (SHOTS) await page.screenshot({ path: resolve(SHOTS, 'undo-off.png'), clip: { x: 0, y: 0, width: 420, height: 70 } })
    })

    test('moving a node is one step, with a pause in the middle', async () => {
      await oneStep(async () => {
        const p = await spot(ids.inv, '[data-slot="node-title-name"]')
        await page.mouse.move(p.x, p.y)
        await page.mouse.down()
        await page.mouse.move(p.x + 30, p.y + 20, { steps: 4 })
        await page.waitForTimeout(1000)
        await page.mouse.move(p.x + 60, p.y + 40, { steps: 4 })
        await page.mouse.up()
      })
    })

    test('a click that moves nothing is no step', async () => {
      const n = await past()
      const p = await spot(ids.inv, '[data-slot="node-title-name"]')
      await page.mouse.click(p.x, p.y)
      assert(await past() === n, 'selecting a node made an undo step')
    })

    test('arrow keys in a row are one step', async () => {
      await oneStep(async () => { for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight') })
    })

    test('a slider drag is one step, with a pause in the middle', async () => {
      await oneStep(async () => {
        const t = await track(ids.math)
        await page.mouse.move(t.b.x + 10, t.y)
        await page.mouse.down()
        await page.mouse.move(t.x, t.y, { steps: 4 })
        await page.waitForTimeout(1000)
        await page.mouse.move(t.b.x + t.b.width - 10, t.y, { steps: 4 })
        await page.mouse.up()
      })
    })

    test('two quick presses, on one slider or two, are two steps', async () => {
      await oneStep(async () => {
        const t = await track(ids.math)
        await page.mouse.click(t.b.x + 20, t.y)
        await page.mouse.click(t.b.x + 60, t.y)
      }, 2)
      await oneStep(async () => {
        const a = await track(ids.math, 0), b = await track(ids.math, 1)
        await page.mouse.click(a.b.x + 90, a.y)
        await page.mouse.click(b.b.x + 90, b.y)
      }, 2)
    })

    test('a drag back to where it started is skipped by undo', async () => {
      const a = await graph()
      const t = await track(ids.math)
      await page.mouse.click(t.b.x + 40, t.y)
      const b = await graph(), n = await past()
      await page.mouse.move(t.b.x + 40, t.y)
      await page.mouse.down()
      await page.mouse.move(t.b.x + 80, t.y, { steps: 4 })
      await page.mouse.move(t.b.x + 40, t.y, { steps: 4 })
      await page.mouse.up()
      assert(await graph() === b && await past() === n + 1, 'the drag did not go there and back')
      await undo()
      assert(await graph() === a, 'one undo did not reach the real edit')
    })

    test('Cmd+Z while dragging waits for the release', async () => {
      const t = await track(ids.math)
      const n = await past()
      await page.mouse.move(t.b.x + 15, t.y)
      await page.mouse.down()
      await page.mouse.move(t.x, t.y, { steps: 3 })
      const mid = await graph()
      await undo()
      assert(await graph() === mid, 'undo ran under the drag')
      await page.mouse.up()
      assert(await past() === n + 1, 'the drag is not one step')
    })

    test('a wire onto an occupied input replaces the old one in one step', async () => {
      await oneStep(async () => {
        const from = await node(ids.g).locator('.react-flow__handle.source[data-handleid="color"]').boundingBox()
        const to = await node(ids.out).locator('.react-flow__handle.target[data-handleid="color"]').boundingBox()
        await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2)
        await page.mouse.down()
        await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 10 })
        await page.mouse.up()
      })
      assert((await graph()).includes(`${ids.g}.color>${ids.out}.color`), 'the wire is not there')
    })

    test('removing a wired input is one step, and undo brings the wire back', async () => {
      const buttons = () => node(ids.math).locator('button.size-btn-md:not([data-slot])')
      await oneStep(async () => { await buttons().last().click() })
      await page.evaluate(({ num, math }) => (window as Any).__sombra.connect(num, math, 'value', 'in_2'), ids)
      const [before, after] = await oneStep(async () => { await buttons().first().click() })
      assert(before.includes('.in_2"') && !after.includes('.in_2"'), 'the wire did not go with its input')
    })

    test('undo works right after ticking a checkbox', async () => {
      const box = await page.evaluate(() => {
        const s = (window as Any).__sombra
        for (const t of s.listNodeTypes()) {
          const p = s.describeNode(t.type).params.find((q: Any) => q.type === 'bool' && !q.showWhen && !q.hidden)
          if (p) return s.createNode(t.type, { x: 1250, y: 0 })
        }
        return null
      })
      assert(box, 'no node with a checkbox')
      await page.waitForTimeout(300)
      const input = node(box).locator('input[type="checkbox"]').first()
      await oneStep(async () => {
        await input.evaluate((el: Any) => { el.focus(); el.click() })
        assert(await page.evaluate(() => document.activeElement?.tagName === 'INPUT'), 'the checkbox is not focused')
      })
    })

    test('a selection survives undo; deleted nodes come back selected', async () => {
      const selected = () => page.evaluate(() => (window as Any).__sombra.stores.graph.getState().nodes.filter((n: Any) => n.selected).map((n: Any) => n.id).join())
      const t = await track(ids.math)
      await page.mouse.click(t.b.x + 33, t.y)
      const p = await spot(ids.num, '[data-slot="node-title-name"]')
      await page.mouse.click(p.x, p.y)
      await undo()
      assert(await selected() === ids.num, `selected after undo: ${await selected()}`)
      await oneStep(async () => { await page.keyboard.press('Backspace') })
      await undo()
      assert(await selected() === ids.num, `selected after the node came back: ${await selected()}`)
    })

    test('the picture follows undo and redo', async () => {
      const shader = () => page.evaluate(() => (window as Any).__sombra.renderer.captureThumbnail() as string)
      await page.evaluate(({ g, inv, out }) => {
        const s = (window as Any).__sombra
        s.connect(g, inv, 'color', 'color'); s.connect(inv, out, 'result', 'color')
      }, ids)
      await page.waitForTimeout(1200)
      const a = await shader()
      await page.evaluate(({ inv }) => (window as Any).__sombra.stores.graph.getState().removeElements([inv], []), ids)
      await page.waitForTimeout(1200)
      const b = await shader()
      assert(a !== b, `deleting the node did not change the picture (${String(a).slice(0, 60)} ${a?.length})`)
      await undo(); await page.waitForTimeout(1200)
      assert(await shader() === a, 'undo did not restore the picture')
      await redo(); await page.waitForTimeout(1200)
      assert(await shader() === b, 'redo did not restore the picture')
      await undo()
    })

    test('the buttons undo and redo, and a new edit clears redo', async () => {
      const a = await graph()
      const t = await track(ids.math)
      await page.mouse.click(t.b.x + 50, t.y)
      const b = await graph()
      await button('Undo').click()
      assert(await graph() === a, 'the Undo button did not undo')
      if (SHOTS) await page.screenshot({ path: resolve(SHOTS, 'undo-on.png') })
      await button('Redo').click()
      assert(await graph() === b, 'the Redo button did not redo')
      await undo()
      await page.mouse.click(t.b.x + 70, t.y)
      assert(await button('Redo').isDisabled(), 'redo survived a new edit')
    })

    test('no page errors', () => { assert(pageErrors.length === 0, pageErrors.join(' | ')) })
    await run('verify-undo-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

await main()
