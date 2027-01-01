/**
 * Editing nodes on the canvas in the LIVE editor — real mouse and keyboard in
 * headless Chrome.
 *
 *  1. Double-click a title renames in place, in the same type style; the "?"
 *     then tells the node's type.
 *  2. Shift-drag snaps to the grid, whether Shift goes down before the press or
 *     mid-drag; without Shift nothing snaps; several nodes keep their layout.
 *     Shift-drag on bare canvas still draws the selection box, and Shift+arrow
 *     still moves a node by its usual step.
 *  3. Shift+click adds a node to the selection or takes it out.
 *  4. Backspace on a node joins the wires on either side; one undo restores it.
 *
 * Screenshots: CANVAS_EDITING_SHOTS=<dir> npm run verify:canvas-editing-ui
 * Run: npm run verify:canvas-editing-ui   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { SNAP_GRID } from '../src/components/use-snap-drag'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.CANVAS_EDITING_SHOTS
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
      const g = s.createNode('gradient', { x: 5, y: 7 })
      const inv = s.createNode('invert', { x: 330, y: 111 })
      const out = s.createNode('fragment_output', { x: 860, y: 50 })
      s.connect(g, inv, 'color', 'color')
      s.connect(inv, out, 'result', 'color')
      return { g, inv, out }
    })
    await page.reload() // re-frames the whole graph
    await ready()
    pageErrors.length = 0 // the reload tears down a live WebGPU device mid-compile

    const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }) }
    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
    const graph = () => page.evaluate(() => {
      const s = (window as Any).__sombra.stores.graph.getState()
      return {
        nodes: s.nodes.map((n: Any) => ({ id: n.id, x: n.position.x, y: n.position.y, sel: !!n.selected, label: n.data.label })),
        edges: s.edges.map((e: Any) => `${e.source}.${e.sourceHandle}>${e.target}.${e.targetHandle}`),
        past: s._past.length,
      }
    })
    const at = async (id: string): Promise<{ x: number; y: number }> => (await graph()).nodes.find((n: Any) => n.id === id)
    const grip = async (id: string) => {
      const b = await node(id).locator('[data-slot="node-title-name"]').boundingBox()
      if (!b) throw new Error(`node ${id} is not on screen`)
      return { x: b.x + 4, y: b.y + b.height / 2 }
    }
    const onGrid = (p: { x: number; y: number }) => p.x % SNAP_GRID[0] === 0 && p.y % SNAP_GRID[1] === 0
    /** After a drag the drag library swallows clicks until its own zero timer fires; let it. */
    const dragOver = () => page.evaluate(() => new Promise((done) => setTimeout(done, 0)))
    /** Drag by the title; `shift` = held before the press, or pressed halfway. */
    const drag = async (id: string, dx: number, dy: number, shift?: 'before' | 'during', name?: string) => {
      const p = await grip(id)
      await page.mouse.move(p.x, p.y)
      if (shift === 'before') await page.keyboard.down('Shift')
      await page.mouse.down()
      await page.mouse.move(p.x + dx / 2, p.y + dy / 2, { steps: 5 })
      if (shift === 'during') await page.keyboard.down('Shift')
      await page.mouse.move(p.x + dx, p.y + dy, { steps: 5 })
      if (name) await shot(name)
      const ring = await page.evaluate(() => {
        const focused = document.querySelector('.react-flow__node :focus-visible')
        return focused ? getComputedStyle(focused).outlineStyle : 'nothing focused'
      })
      await page.mouse.up()
      if (shift) await page.keyboard.up('Shift')
      await dragOver()
      return ring
    }

    test('double-click renames in the same type style, and the type stays in the header', async () => {
      const style = (sel: string) => node(ids.inv).locator(sel).evaluate((el) => {
        const c = getComputedStyle(el)
        return [c.fontFamily, c.fontSize, c.fontWeight, c.letterSpacing].join('|')
      })
      const before = await style('[data-slot="node-title-name"]')
      const p = await grip(ids.inv)
      await page.mouse.dblclick(p.x, p.y)
      const during = await style('[data-slot="node-title-input"]')
      assert(before === during, `title is ${before}, field is ${during}`)
      await shot('1-renaming')
      await page.keyboard.type('Negative')
      await page.keyboard.press('Enter')
      assert((await at(ids.inv) as Any).label === 'Negative', 'the name was not saved')
      assert(await node(ids.inv).locator('[data-slot="node-title-name"]').textContent() === 'Negative', 'the title does not show the name')
      assert(await node(ids.inv).locator('[data-slot="node-title-type"]').textContent() === 'Invert', 'the type is not shown')
      await shot('2-renamed')
    })

    test('a plain drag does not snap', async () => {
      const a = await at(ids.inv)
      await drag(ids.inv, 43, 27)
      const b = await at(ids.inv)
      assert(a.x !== b.x && !onGrid(b), `moved ${a.x},${a.y} → ${b.x},${b.y}`)
    })

    for (const when of ['before', 'during'] as const) {
      test(`Shift ${when} the drag snaps the node to the grid, with no browser focus ring`, async () => {
        const a = await at(ids.inv)
        const ring = await drag(ids.inv, 90, 61, when, `3-snap-${when}`)
        assert(ring === 'none', `focus outline: ${ring}`)
        const b = await at(ids.inv)
        assert((a.x !== b.x || a.y !== b.y) && onGrid(b), `moved ${a.x},${a.y} → ${b.x},${b.y}`)
        await drag(ids.inv, 13, 9)
        assert(!onGrid(await at(ids.inv)), 'snapping stayed on after the drag')
      })
    }

    test('several nodes snap together and keep their layout; Shift on bare canvas still selects', async () => {
      const boxes = [await node(ids.g).boundingBox(), await node(ids.out).boundingBox()]
      const pane = await page.evaluate(([l, r]) => {
        const free = (x: number, y: number) => document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')
        for (let y = 990; y > 200; y -= 10) if (free(l, y) && free(r, y)) return y
        return null
      }, [boxes[0]!.x - 15, boxes[1]!.x + boxes[1]!.width + 15])
      const top = Math.min(boxes[0]!.y, boxes[1]!.y)
      assert(pane, 'no room for a selection box')
      await page.keyboard.down('Shift')
      await page.mouse.move(boxes[0]!.x - 15, pane!)
      await page.mouse.down()
      await page.mouse.move(boxes[1]!.x + boxes[1]!.width + 15, Math.max(5, top - 260), { steps: 8 })
      await page.mouse.up()
      await page.keyboard.up('Shift')
      const a = await graph()
      assert(a.nodes.every((n: Any) => n.sel), `the box selected ${a.nodes.filter((n: Any) => n.sel).length} of 3`)
      const p = await grip(ids.inv) // the group's own handle covers the nodes now
      await page.keyboard.down('Shift')
      await page.mouse.move(p.x, p.y)
      await page.mouse.down()
      await page.mouse.move(p.x + 50, p.y + 40, { steps: 6 })
      await page.mouse.up()
      await page.keyboard.up('Shift')
      await dragOver()
      const b = await graph()
      const moved = b.nodes.map((n: Any, i: number) => [n.x - a.nodes[i].x, n.y - a.nodes[i].y])
      assert(moved[0][0] !== 0, 'the group did not move')
      assert(moved.every((m: number[]) => Math.abs(m[0] - moved[0][0]) <= 1 && Math.abs(m[1] - moved[0][1]) <= 1), `moved by ${JSON.stringify(moved)}`)
      assert(b.nodes.some((n: Any) => Math.abs(n.x / 32 - Math.round(n.x / 32)) < 0.05 && Math.abs(n.y / 32 - Math.round(n.y / 32)) < 0.05), 'no node is on the grid')
    })

    test('Shift+click adds a node to the selection and takes it out; Shift-drag does not', async () => {
      const selected = async () => (await graph()).nodes.filter((n: Any) => n.sel).map((n: Any) => n.id).sort().join()
      const bare = await page.evaluate(() => {
        for (let y = 980; y > 100; y -= 20) for (let x = 300; x < 1200; x += 20) if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y }
        return null
      })
      // First with the box selection of the previous test still covering the nodes.
      assert(await page.locator('.react-flow__nodesselection').count() === 1, 'setup: no group handle to click through')
      const past = (await graph()).past
      const shiftClick = async (id: string) => {
        const p = await grip(id)
        await page.keyboard.down('Shift'); await page.mouse.click(p.x, p.y); await page.keyboard.up('Shift')
      }
      await shiftClick(ids.inv)
      assert(await selected() === [ids.g, ids.out].sort().join(), `under the group handle: ${await selected()}`)
      await page.mouse.click(bare!.x, bare!.y)
      assert(await selected() === '', 'setup: the selection was not cleared')
      await shiftClick(ids.g)
      assert(await selected() === ids.g, `one: ${await selected()}`)
      await shiftClick(ids.inv)
      assert(await selected() === [ids.g, ids.inv].sort().join(), `two: ${await selected()}`)
      await shot('6-shift-selected')
      await shiftClick(ids.g)
      assert(await selected() === ids.inv, `taken out: ${await selected()}`)
      assert((await graph()).past === past, 'selecting made an undo step')
      const before = await at(ids.inv)
      await drag(ids.inv, 70, 40, 'before')
      assert((await at(ids.inv)).x !== before.x && await selected() === ids.inv, `Shift-drag: ${await selected()}`)
    })

    test('Shift+arrow still moves by its own step, not the grid', async () => {
      const spot = await page.evaluate(() => {
        for (let y = 980; y > 100; y -= 20) for (let x = 300; x < 1200; x += 20) if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y }
        return null
      })
      await page.mouse.click(spot!.x, spot!.y)
      const p = await grip(ids.inv)
      await page.mouse.click(p.x, p.y)
      const a = await at(ids.inv)
      await page.keyboard.press('Shift+ArrowRight')
      const b = await at(ids.inv)
      assert(Math.abs(b.x - a.x - 20) < 0.01, `moved by ${b.x - a.x}`)
    })

    test('Backspace joins the wires on either side; one undo restores the node', async () => {
      const a = await graph()
      await shot('4-before-delete')
      await page.keyboard.press('Backspace')
      await page.waitForTimeout(600)
      await shot('5-after-delete')
      const b = await graph()
      assert(b.nodes.length === 2 && b.edges.join() === `${ids.g}.color>${ids.out}.color`, `${b.nodes.length} nodes, wires ${b.edges.join()}`)
      assert(await page.locator('.react-flow__edge').count() === 1, 'the new wire is not drawn')
      assert(b.past === a.past + 1, `${b.past - a.past} undo steps`)
      await page.keyboard.press(`${MOD}+z`)
      const c = await graph()
      assert(c.nodes.length === 3 && c.edges.join() === a.edges.join(), 'undo did not restore the graph')
    })

    test('no page errors', () => { assert(pageErrors.length === 0, pageErrors.join(' | ')) })
    await run('verify-canvas-editing-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

await main()
