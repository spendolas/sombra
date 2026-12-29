/**
 * Editing shortcuts in the LIVE editor — real keyboard and mouse in headless
 * Chrome, on a real graph.
 *
 *  1. Cmd+D duplicates the selected nodes with the wires into them, selects
 *     the copies, and one undo removes them. Nothing selected: nothing happens.
 *  2. Cmd+C / Cmd+V pastes at the pointer; a second paste does not stack; the
 *     clipboard carries over to a second tab. Text on the clipboard is ignored.
 *  3. None of them act on the graph while typing in a field or behind a modal.
 *  4. Up / Down in a value field steps once, Shift ten times; Esc restores; a
 *     burst is one undo; the node does not move (React Flow moves selected nodes
 *     with the arrow keys).
 *  5. The same in the colour picker's channel fields and the export size and
 *     duration fields.
 *  6. Shift+1 frames every node, Shift+2 the selected ones, Shift+0 goes to 100%
 *     around the middle of the canvas; the same guards as 3, no undo step.
 *  7. Cmd+E opens Export, Cmd+Shift+E Embed, Cmd+Shift+S copies the share link;
 *     the same guards as 3.
 *
 * Screenshots: EDIT_SHORTCUTS_SHOTS=<dir> npm run verify:edit-shortcuts-ui
 * Run: npm run verify:edit-shortcuts-ui   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser, type Page } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.EDIT_SHORTCUTS_SHOTS
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
interface GNode { id: string; x: number; y: number; sel: boolean; type: string; params: Any }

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
    const pageErrors: string[] = []
    const open = async () => {
      const p = await context.newPage()
      p.on('pageerror', (e) => pageErrors.push(e.message))
      await p.goto(url)
      await p.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
      await p.waitForTimeout(500)
      return p
    }
    const page = await open()
    const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }) }

    const graph = (p: Page = page): Promise<{ nodes: GNode[]; edges: { source: string; target: string }[]; past: number }> => p.evaluate(() => {
      const s = (window as Any).__sombra.stores.graph.getState()
      return {
        nodes: s.nodes.map((n: Any) => ({ id: n.id, x: n.position.x, y: n.position.y, sel: !!n.selected, type: n.data.type, params: n.data.params })),
        edges: s.edges.map((e: Any) => ({ source: e.source, target: e.target })),
        past: s._past.length,
      }
    })

    const ids = await page.evaluate(() => {
      const s = (window as Any).__sombra
      s.clearGraph()
      const out = s.createNode('fragment_output', { x: 640, y: 0 })
      const nz = s.createNode('noise', { x: 0, y: 0 })
      const st = s.createNode('stripes', { x: 320, y: 0 })
      const col = s.createNode('color_constant', { x: 960, y: 0 })
      s.connect(nz, st, 'value', 'srt_scale')
      s.connect(st, out, 'color', 'color')
      return { out, nz, st, col }
    })
    await page.reload() // re-frames the whole graph
    await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
    await page.waitForTimeout(1500)
    pageErrors.length = 0 // the reload tears down a live WebGPU device mid-compile

    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
    const title = async (id: string) => {
      const b = await node(id).boundingBox()
      if (!b) throw new Error(`node ${id} is not on screen`)
      return { x: b.x + b.width / 2, y: b.y + 10 }
    }
    /** A click on bare canvas: clears the selection and closes any open field. */
    const pane = async () => {
      const p = await page.evaluate(() => {
        const r = document.querySelector('.react-flow')!.getBoundingClientRect()
        for (let y = r.bottom - 40; y > r.top; y -= 20) for (let x = r.left + 20; x < r.right; x += 20) {
          if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y }
        }
        return null
      })
      if (!p) throw new Error('no bare canvas on screen')
      await page.mouse.click(p.x, p.y)
      return p
    }
    const select = async (...which: string[]) => {
      await pane()
      for (let i = 0; i < which.length; i++) {
        const p = await title(which[i])
        if (i > 0) await page.keyboard.down(MOD)
        await page.mouse.click(p.x, p.y)
        if (i > 0) await page.keyboard.up(MOD)
      }
      const sel = (await graph()).nodes.filter((n) => n.sel).map((n) => n.id)
      assert(sel.length === which.length, `setup: selected ${sel.length} of ${which.length}`)
    }
    const undo = () => page.keyboard.press(`${MOD}+z`)

    test('Cmd+D duplicates the selection with its inner wire; one undo removes it', async () => {
      await select(ids.nz, ids.st)
      const a = await graph()
      await page.keyboard.press(`${MOD}+d`)
      const b = await graph()
      const added = b.nodes.filter((n) => !a.nodes.some((o) => o.id === n.id))
      assert(added.length === 2, `${added.length} nodes added`)
      assert(b.edges.length === a.edges.length + 1, `${b.edges.length - a.edges.length} wires added, expected 1`)
      assert(b.nodes.filter((n) => n.sel).length === 2 && added.every((n) => n.sel), 'the copies are not the selection')
      await page.waitForTimeout(600)
      await shot('1-duplicate')
      await undo()
      const c = await graph()
      assert(c.nodes.length === a.nodes.length && c.edges.length === a.edges.length, 'one undo left something behind')
    })

    test('a copy of one node stays fed by the original source, duplicated or pasted', async () => {
      await select(ids.st)
      const a = await graph()
      await page.keyboard.press(`${MOD}+d`)
      await page.waitForTimeout(600)
      await shot('3-incoming-wire')
      await select(ids.st)
      await page.keyboard.press(`${MOD}+c`)
      await pane()
      await page.keyboard.press(`${MOD}+v`)
      await page.waitForTimeout(300)
      const b = await graph()
      const copies = b.nodes.filter((n) => !a.nodes.some((o) => o.id === n.id))
      assert(copies.length === 2, `${copies.length} copies`)
      for (const c of copies) {
        assert(b.edges.some((e) => e.source === ids.nz && e.target === c.id), 'a copy lost its Noise wire')
        assert(!b.edges.some((e) => e.source === c.id), 'a copy has an outgoing wire')
      }
      assert(b.edges.some((e) => e.source === ids.st && e.target === ids.out), 'the original lost its wire')
      await undo(); await undo()
      assert((await graph()).edges.length === a.edges.length, 'undo left wires behind')
    })

    test('Cmd+D with nothing selected, or only the Fragment Output, changes nothing', async () => {
      await pane()
      const a = await graph()
      await page.keyboard.press(`${MOD}+d`)
      await select(ids.out)
      await page.keyboard.press(`${MOD}+d`)
      const b = await graph()
      assert(b.nodes.length === a.nodes.length && b.past === a.past, 'the graph or its history changed')
    })

    test('Cmd+C / Cmd+V pastes at the pointer, twice without stacking, and into another tab', async () => {
      await select(ids.nz, ids.st)
      const a = await graph()
      await page.keyboard.press(`${MOD}+c`)
      const p = await pane()
      await page.keyboard.press(`${MOD}+v`)
      await page.waitForTimeout(300)
      const b = await graph()
      const added = b.nodes.filter((n) => !a.nodes.some((o) => o.id === n.id))
      assert(added.length === 2 && b.edges.length === a.edges.length + 1, `${added.length} nodes / ${b.edges.length - a.edges.length} wires pasted`)
      const box = await node(added.find((n) => n.type === 'noise')!.id).boundingBox()
      assert(box && Math.abs(box.x - p.x) < 3 && Math.abs(box.y - p.y) < 3, `pasted at ${box?.x},${box?.y}, pointer at ${p.x},${p.y}`)
      await page.keyboard.press(`${MOD}+v`)
      const at = (await graph()).nodes.map((n) => `${n.x},${n.y}`)
      assert(at.length === a.nodes.length + 4 && new Set(at).size === at.length, 'second paste missing or stacked')
      await undo(); await undo()
      assert((await graph()).nodes.length === a.nodes.length, 'two undos did not remove two pastes')

      const other = await open()
      await other.bringToFront()
      const before = (await graph(other)).nodes.length
      await other.keyboard.press(`${MOD}+v`)
      await other.waitForTimeout(300)
      const after = (await graph(other)).nodes.length
      await other.close()
      await page.bringToFront()
      assert(after === before + 2, `the other tab gained ${after - before} nodes`)
    })

    test('typing in a field and an open modal keep the shortcuts away from the graph', async () => {
      await select(ids.nz)
      await page.keyboard.press(`${MOD}+c`)
      const a = await graph()
      const field = await openValue(ids.nz, 'Seed')
      await page.keyboard.press(`${MOD}+v`)
      await page.keyboard.press(`${MOD}+d`)
      assert((await graph()).nodes.length === a.nodes.length, 'a shortcut in a field changed the graph')
      assert((await field.inputValue()).includes('sombra'), 'paste did not reach the field — the check above proves nothing')
      await page.keyboard.press('Escape')
      await select(ids.nz)
      await page.locator('button[title^="Embed on a website"]').click()
      await page.waitForSelector('[data-covers-canvas]')
      await page.keyboard.press(`${MOD}+d`)
      await page.keyboard.press(`${MOD}+v`)
      assert((await graph()).nodes.length === a.nodes.length, 'a shortcut behind a modal changed the graph')
      await page.mouse.click(5, 5) // the scrim closes it
      await page.waitForSelector('[data-covers-canvas]', { state: 'detached' })
      await select(ids.nz)
      await page.keyboard.press(`${MOD}+d`)
      assert((await graph()).nodes.length === a.nodes.length + 1, 'the shortcut stayed off after the modal closed')
      await undo()
    })

    /** Click a slider's number to edit it; returns its input. */
    async function openValue(id: string, label: string) {
      const row = node(id).locator('div', { has: page.locator(`:scope > span:text-is("${label}")`) }).last()
      await row.locator('span').last().click()
      const input = row.locator('input')
      await input.waitFor()
      return input
    }
    const param = async (id: string, key: string) => (await graph()).nodes.find((n) => n.id === id)!.params[key]

    test('Up / Down step a value once, with Shift ten times; the node stays put; one undo', async () => {
      await select(ids.nz)
      const start = await param(ids.nz, 'seed')
      const pos = (await graph()).nodes.find((n) => n.id === ids.nz)!
      const past = (await graph()).past
      const input = await openValue(ids.nz, 'Seed')
      const seen: number[] = []
      for (const key of ['ArrowUp', 'Shift+ArrowUp', 'ArrowDown', 'Shift+ArrowDown', 'Shift+ArrowUp']) {
        await page.keyboard.press(key)
        seen.push(await param(ids.nz, 'seed') - start)
        assert(Number(await input.inputValue()) === start + seen.at(-1)!, `the field shows ${await input.inputValue()}`)
      }
      assert(seen.join() === '1,11,10,0,10', `offsets ${seen.join()}`)
      await shot('2-arrow-keys')
      await page.keyboard.press('Enter')
      const end = await graph()
      const now = end.nodes.find((n) => n.id === ids.nz)!
      assert(now.x === pos.x && now.y === pos.y, 'the arrow keys moved the node')
      assert(end.past === past + 1, `${end.past - past} undo steps for one burst`)
      await pane(); await undo()
      assert(await param(ids.nz, 'seed') === start, 'undo did not restore the value')
    })

    test('Up steps from typed text; Esc restores the value from before the edit', async () => {
      const start = await param(ids.nz, 'seed')
      const input = await openValue(ids.nz, 'Seed')
      await input.fill('500')
      await page.keyboard.press('ArrowUp')
      assert(await param(ids.nz, 'seed') === 501, `typed 500 + Up = ${await param(ids.nz, 'seed')}`)
      await page.keyboard.press('Escape')
      assert(await param(ids.nz, 'seed') === start, `Esc left ${await param(ids.nz, 'seed')}, was ${start}`)
    })

    const viewport = () => page.evaluate(() => {
      const m = new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')!).transform)
      return { x: m.e, y: m.f, zoom: m.a }
    })
    /** Press a zoom shortcut and wait for its 300 ms animation. */
    const zoomKey = async (key: string) => {
      await page.keyboard.press(key)
      await page.waitForTimeout(500)
      return viewport()
    }
    /** Zoom in on a corner, so framing has something to undo. */
    const scrollAway = async () => {
      const r = (await page.locator('.react-flow').boundingBox())!
      await page.mouse.move(r.x + 5, r.y + 5)
      await page.mouse.wheel(0, -3000)
      await page.waitForTimeout(200)
    }
    const canvasBox = async () => (await page.locator('.react-flow').boundingBox())!
    const inside = (b: { x: number; y: number; width: number; height: number } | null, c: { x: number; y: number; width: number; height: number }) =>
      !!b && b.x >= c.x && b.y >= c.y && b.x + b.width <= c.x + c.width && b.y + b.height <= c.y + c.height

    test('Shift+1 frames every node, Shift+2 only the selection, Shift+0 is 100% on the same centre', async () => {
      await select(ids.nz, ids.st)
      const past = (await graph()).past
      const c = await canvasBox()
      const all = Object.values(ids) as string[]

      await scrollAway()
      assert(!inside(await node(ids.nz).boundingBox(), c), 'setup: the nodes are still in view')
      const framed = await zoomKey('Shift+Digit1')
      for (const id of all) assert(inside(await node(id).boundingBox(), c), `Shift+1 left ${id} out of view`)
      await shot('4-frame-all')

      const focused = await zoomKey('Shift+Digit2')
      const a = (await node(ids.nz).boundingBox())!, b = (await node(ids.st).boundingBox())!
      assert(inside(a, c) && inside(b, c), 'Shift+2 left a selected node out of view')
      assert(focused.zoom > framed.zoom * 1.1, `Shift+2 zoom ${focused.zoom}, frame all ${framed.zoom}`)
      const mid = (Math.min(a.x, b.x) + Math.max(a.x + a.width, b.x + b.width)) / 2
      assert(Math.abs(mid - (c.x + c.width / 2)) < 3, `the selection is centred on ${mid}, the canvas on ${c.x + c.width / 2}`)
      await shot('5-frame-selection')

      await zoomKey('Shift+Digit1')
      const centre = (v: { x: number; y: number; zoom: number }) => ({ x: (c.width / 2 - v.x) / v.zoom, y: (c.height / 2 - v.y) / v.zoom })
      const before = centre(await viewport())
      const full = await zoomKey('Shift+Digit0')
      assert(Math.abs(full.zoom - 1) < 0.001 && Math.abs(framed.zoom - 1) > 0.05, `zoom ${full.zoom}, from ${framed.zoom}`)
      assert(Math.hypot(centre(full).x - before.x, centre(full).y - before.y) < 2, 'Shift+0 moved the centre')
      await shot('6-100-percent')

      const end = await graph()
      assert(end.past === past, 'zooming made an undo step')
      assert(end.nodes.filter((n) => n.sel).length === 2, 'zooming changed the selection')
      await zoomKey('Shift+Digit1')
    })

    test('zoom shortcuts do nothing without a selection, in a field, behind a modal or with Cmd held', async () => {
      const same = (a: Any, b: Any) => a.x === b.x && a.y === b.y && a.zoom === b.zoom
      await zoomKey('Shift+Digit0')
      await pane()
      const start = await viewport()
      assert(same(start, await zoomKey('Shift+Digit2')), 'Shift+2 moved the view with nothing selected')
      assert(same(start, await zoomKey(`${MOD}+Shift+Digit1`)), 'Cmd+Shift+1 moved the view')
      assert(same(start, await zoomKey('Digit1')), 'a bare 1 moved the view')
      await zoomKey('Shift+Digit1')
      await openValue(ids.nz, 'Seed')
      const typing = await viewport()
      assert(same(typing, await zoomKey('Shift+Digit0')), 'Shift+0 in a field moved the view')
      await page.keyboard.press('Escape')
      await page.locator('button[title^="Embed on a website"]').click()
      await page.waitForSelector('[data-covers-canvas]')
      assert(same(typing, await zoomKey('Shift+Digit0')), 'Shift+0 behind a modal moved the view')
      await page.mouse.click(5, 5)
      await page.waitForSelector('[data-covers-canvas]', { state: 'detached' })
      assert(!same(typing, await zoomKey('Shift+Digit0')), 'the shortcut stayed off after the modal closed')
      await zoomKey('Shift+Digit1')
    })

    test('Cmd+E exports, Cmd+Shift+E embeds, Cmd+Shift+S copies the link; not in a field or behind a modal', async () => {
      const covers = page.locator('[data-covers-canvas]')
      const heading = () => covers.innerText()
      const readClipboard = () => page.evaluate(() => navigator.clipboard.readText())
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await pane()
      await page.evaluate(() => navigator.clipboard.writeText('before'))

      await openValue(ids.nz, 'Seed')
      for (const key of ['e', 'Shift+e', 'Shift+s']) await page.keyboard.press(`${MOD}+${key}`)
      await page.waitForTimeout(200)
      assert(await covers.count() === 0 && await readClipboard() === 'before', 'a shortcut fired while typing in a field')
      await page.keyboard.press('Escape')
      await pane()

      const seen: string[] = []
      for (const key of ['e', 'Shift+e']) {
        await page.keyboard.press(`${MOD}+${key}`)
        await covers.waitFor()
        seen.push(await heading())
        for (const other of ['e', 'Shift+e', 'Shift+s']) await page.keyboard.press(`${MOD}+${other}`)
        assert(await covers.count() === 1 && await readClipboard() === 'before', `a shortcut fired behind the modal of ${key}`)
        await page.keyboard.press('Escape')
        await covers.waitFor({ state: 'detached' })
      }
      assert(/export/i.test(seen[0]) && !/embed/i.test(seen[0]), `Cmd+E opened: ${seen[0].slice(0, 60)}`)
      assert(/embed/i.test(seen[1]), `Cmd+Shift+E opened: ${seen[1].slice(0, 60)}`)

      await page.keyboard.press(`${MOD}+Shift+s`)
      await page.waitForTimeout(200)
      assert(/viewer\.html#g=./.test(await readClipboard()), `the clipboard holds ${(await readClipboard()).slice(0, 60)}`)
      assert(await covers.count() === 0, 'copying the link opened something')
    })

    test('colour channel fields: Up one, Shift+Up ten, clamped', async () => {
      await node(ids.col).locator('button[aria-haspopup="true"]').click()
      await page.getByRole('button', { name: 'RGB', exact: true }).click()
      const red = node(ids.col).locator('input[aria-label="Red"]')
      await red.fill('100')
      await red.press('ArrowUp')
      assert(await red.inputValue() === '101', `Up → ${await red.inputValue()}`)
      await red.press('Shift+ArrowUp')
      assert(await red.inputValue() === '111', `Shift+Up → ${await red.inputValue()}`)
      await red.fill('250')
      await red.press('Shift+ArrowUp')
      assert(await red.inputValue() === '255', `past the end → ${await red.inputValue()}`)
    })

    test('export size and duration fields step too', async () => {
      await pane()
      await page.locator('button[title^="Export video / image sequence"]').click()
      const step = async (label: string, start: string) => {
        const f = page.locator(`input[aria-label="${label}"]`)
        await f.click()
        await f.fill(start)
        await f.press('ArrowUp'); await f.press('Shift+ArrowUp')
        return f.inputValue()
      }
      assert(await step('Width', '1000') === '1011', 'Width')
      assert(await step('Duration', '20') === '31', 'Duration')
    })

    test('no page errors', () => { assert(pageErrors.length === 0, pageErrors.join(' | ')) })

    await run('verify-edit-shortcuts-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

await main()
