/**
 * The gradient editor in the LIVE editor: stops, midpoints, colours, presets and pasted text, by
 * real pointer, finger and keyboard, down to the picture.
 *
 * Run: npm run verify:ramp-editor-ui   (needs Chrome; CHROME_PATH picks another binary)
 * BACKEND=webgpu runs it on WebGPU, which needs a real GPU. RAMP_SHOTS=<dir> saves screenshots.
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert, assertClose } from './blur-bakeoff/lib/test-util'
import type { Interpolation, RampStop } from '../src/nodes/color/ramp-stops'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.RAMP_SHOTS
const BACKEND = process.env.BACKEND ?? 'webgl2'
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
type Point = { x: number; y: number }

async function main() {
  let server: ViteDevServer | undefined
  let browser: Browser | undefined
  try {
    server = await createServer({ configFile: resolve(ROOT, 'vite.config.ts'), root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (!url) throw new Error('vite gave no local URL')
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, channel: process.env.CHROME_PATH ? undefined : 'chrome', headless: true })
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1, hasTouch: true, permissions: ['clipboard-read', 'clipboard-write'] })
    const page = await ctx.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' })
    await page.goto(BACKEND === 'webgl2' ? `${url}?backend=webgl2` : url)
    await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
    await page.evaluate(() => {
      const w = window as Any
      let busy = false
      w.__compiles = 0
      w.__changed = 0
      const touch = () => { w.__changed = performance.now() }
      w.__sombra.stores.compiler.subscribe(touch); w.__sombra.stores.graph.subscribe(touch)
      w.__sombra.stores.compiler.subscribe((s: Any) => { if (s.isCompiling && !busy) w.__compiles++; busy = s.isCompiling })
    })

    /** Waits until the shader is there and nothing has changed for a while. */
    const settle = async () => {
      await page.waitForTimeout(180)
      await page.waitForFunction(() => { const w = window as Any; return !w.__sombra.stores.compiler.getState().isCompiling && performance.now() - w.__changed > 180 })
    }
    /** A Gradient node across the whole canvas, or a Color Ramp fed by one: either way colour = place on the bar. */
    const open = async (stops: Array<Partial<RampStop>> | 0, interpolation: Interpolation = 'smooth', type = 'gradient') => {
      await page.mouse.move(5, 995)
      await page.evaluate(({ stops, interpolation, type }) => {
        const s = (window as Any).__sombra
        s.clearGraph()
        const across = { drawMode: 'stretch', p0u: 0, p1u: 1 }, params = { interpolation, ...(stops && { stops }) }
        const g = s.createNode('gradient', { x: 0, y: 0 }, type === 'gradient' ? { ...across, ...params } : { ...across, interpolation: 'linear' })
        const o = s.createNode('fragment_output', { x: 640, y: 0 })
        const r = type === 'gradient' ? g : s.createNode('color_ramp', { x: 320, y: 0 }, params)
        if (r !== g) s.connect(g, r, 'value', 't')
        s.connect(r, o, 'color', 'color')
        ;(window as Any).__r = r
      }, { stops, interpolation, type })
      await page.waitForTimeout(60)
      await page.keyboard.press('Shift+1')
      await settle()
    }
    const id = () => page.evaluate(() => (window as Any).__r as string)
    let node = page.locator('nothing')
    const use = async (...args: Parameters<typeof open>) => { await open(...args); node = page.locator(`.react-flow__node[data-id="${await id()}"]`) }
    const track = () => node.getByRole('group', { name: 'Gradient stops' })
    const params = () => page.evaluate(() => { const w = window as Any; return w.__sombra.stores.graph.getState().nodes.find((n: Any) => n.id === w.__r).data.params }) as Promise<Record<string, unknown>>
    const stops = async () => (await params()).stops as RampStop[]
    const places = async () => (await stops()).map((s) => s.position)
    const undo = async () => { await page.evaluate(() => (window as Any).__sombra.stores.graph.getState().undo()); await page.waitForTimeout(120) }
    const compiles = () => page.evaluate(() => (window as Any).__compiles as number)
    /** A place on the bar in page px, from 0 to 1 across and from 0 to 1 down the pins. */
    const spot = async (p: number, down = 0.4): Promise<Point> => { const b = (await track().boundingBox())!; return { x: b.x + b.width * p, y: b.y + b.height * down } }
    const middle = async (sel: string, i = 0) => { const b = (await track().locator(sel).nth(i).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
    const pin = (i: number) => middle('[data-stop]', i)
    const click = async (at: Point) => { await page.mouse.click(at.x, at.y); await page.waitForTimeout(130) }
    const drag = async (from: Point, to: Point, hold?: () => Promise<void>) => {
      await page.mouse.move(from.x, from.y); await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 8 })
      await page.waitForTimeout(100)
      await hold?.()
      await page.mouse.up(); await page.waitForTimeout(130)
    }
    const selected = () => node.locator('[data-slot="ramp-stop-tools"]').count().then((n) => n === 1)
    const picker = page.locator('[data-slot="color-picker"]')
    const box = () => node.getByLabel('Colours as text')
    const paste = async (text: string) => {
      await page.evaluate((t) => navigator.clipboard.writeText(t), text)
      await box().click(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('ControlOrMeta+v')
      await page.waitForTimeout(150)
    }
    const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }) }
    /** The picture and the bar, each as a row of 200 colours. */
    const rowsOf = async () => page.evaluate((nodeId) => {
        const w = window as Any
        w.__sombra.renderer.render?.()
        const row = (c: HTMLCanvasElement) => {
          const t = document.createElement('canvas'); t.width = 200; t.height = 1
          const g = t.getContext('2d', { willReadFrequently: true })!
          g.imageSmoothingEnabled = false
          g.drawImage(c, 0, c.height >> 1, c.width, 1, 0, 0, 200, 1)
          return [...g.getImageData(0, 0, 200, 1).data]
        }
        const all = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)
        const bar = document.querySelector(`.react-flow__node[data-id="${nodeId}"] [role="group"] canvas`) as HTMLCanvasElement
        return { picture: row(all.find((c) => c !== bar)!), bar: row(bar) }
      }, await id())
    const picture = async () => (await rowsOf()).picture
    const gap = (a: number[], b: number[]) => a.map((v, i) => Math.abs(v - b[i]))
    const S = (id: string, position: number, hex: string, mid?: number): RampStop => ({
      id, position, color: [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).concat(1) as RampStop['color'], ...(mid !== undefined && { mid }),
    })
    const four = [S('a', 0, '2B1B6B'), S('b', 0.3, 'B5338A'), S('c', 0.7, 'FF6F61'), S('d', 1, 'FFC371')]
    const two = four.filter((s) => s.id === 'a' || s.id === 'd')

    test(`the pictures come from ${BACKEND}`, async () => {
      const backend = await page.evaluate(() => (window as Any).__sombra.renderer.backend)
      assert(backend === BACKEND, `they come from ${backend}`)
    })
    for (const type of ['gradient', 'color_ramp']) {
      test(`${type}: the bar is what the picture gets, in every interpolation`, async () => {
        const hard = [S('a', 0.05, '2B1B6B', 0.75), S('b', 0.4, 'FF6F61'), S('c', 0.4, '0B3954'), S('d', 0.8, 'FFC371', 0.2), S('e', 0.95, '3FD0C9')]
        for (const mode of ['smooth', 'linear', 'constant'] as const) {
          await use(hard, mode, type)
          await settle()
          const { picture, bar } = await rowsOf(), off = gap(picture, bar)
          // A hard edge may fall one column apart.
          const wrong = off.filter((v) => v > 5).length
          assert(wrong <= (mode === 'constant' ? 16 : 6), `${mode}: ${wrong} values differ, by up to ${Math.max(...off)}`)
          assert(new Set(bar.filter((_, i) => i % 4 === 0)).size >= 4, `${mode}: the bar is plain`)
          await shot(`bar-${type}-${mode}`)
        }
      })
    }
    test('dragging a stop: the picture follows without a recompile, the label tells the place, one undo', async () => {
      await use(four)
      await settle()
      const before = await picture(), n = await compiles()
      await drag(await pin(1), await spot(0.5), async () => {
        assert(await track().getByText('50%').count() === 1, 'no label with the place')
        await shot('drag')
        const now = await picture()
        assert(Math.max(...gap(now, before)) > 40, 'the picture did not follow during the drag')
      })
      assertClose((await places())[1], 0.5, 0.01, 'place')
      assert(await compiles() === n, `${await compiles() - n} recompiles`)
      assert(await selected(), 'the stop is not selected')
      await undo()
      assert((await places()).join() === '0,0.3,0.7,1', `undo gave ${await places()}`)
    })
    test('dragging past another stop, at two zooms', async () => {
      await use(four)
      for (const zoom of [0, 3]) {
        for (let i = 0; i < zoom; i++) { await page.keyboard.press('ControlOrMeta+='); await page.waitForTimeout(250) }
        await drag(await pin(1), await spot(0.85))
        assert((await stops()).map((s) => s.id).join('') === 'acbd', (await stops()).map((s) => s.id).join(''))
        assertClose((await places())[2], 0.85, 0.012, 'place')
        await undo()
      }
    })
    test('a press on the bar adds a stop in the colour there and drags it, as one step', async () => {
      await use(four)
      await page.mouse.move((await spot(0.5)).x, (await spot(0.5)).y); await page.waitForTimeout(80)
      assert(await track().locator('[data-slot="ramp-ghost"]').count() === 1, 'no sign of the stop to come')
      await shot('ghost')
      const colour = (await rowsOf()).bar.slice(100 * 4, 100 * 4 + 3)
      await drag(await spot(0.5), await spot(0.6))
      const list = await stops()
      assert(list.length === 5 && list.every((s, i) => i === 0 || s.position >= list[i - 1].position), JSON.stringify(list))
      assertClose(list[2].position, 0.6, 0.01, 'place')
      colour.forEach((v, k) => assertClose(list[2].color[k] * 255, v, 3, 'colour'))
      assert(await selected(), 'not selected')
      await undo()
      assert((await stops()).length === 4 && !await selected(), 'one undo did not take it away')
    })
    test('off the bar removes; back on the bar keeps; two stops always stay', async () => {
      await use(four)
      const b = (await track().boundingBox())!, below = { x: b.x + b.width * 0.7, y: b.y + b.height * 1.9 }
      await drag(await pin(2), below, async () => {
        assert(await track().getByText('Release to remove').count() === 1, 'no warning')
        assert((await stops()).length === 3, 'the picture still has the stop')
        await shot('off')
        const home = await spot(0.65)
        await page.mouse.move(home.x, home.y, { steps: 4 }); await page.waitForTimeout(80)
      })
      assert((await stops()).length === 4 && await selected(), 'the stop did not come back')
      await drag(await pin(2), below)
      assert((await stops()).map((s) => s.id).join('') === 'abd' && !await selected(), 'not removed')
      await undo()
      assert((await stops()).length === 4, 'undo did not bring it back')
      await use(two)
      await drag(await pin(1), { x: b.x + b.width, y: b.y + b.height * 1.9 })
      assert((await stops()).length === 2, 'one stop left')
      await click(await pin(0))
      assert(await node.getByLabel('Delete stop').isDisabled(), 'the bin is on')
    })
    test('Alt leaves a copy, Shift snaps, a stop near another joins it as a hard edge', async () => {
      await use(four)
      await page.keyboard.down('Alt'); await drag(await pin(1), await spot(0.5)); await page.keyboard.up('Alt')
      let list = await stops()
      assert(list.length === 5 && list[1].position === 0.3 && list[2].id === 'b' && list[1].color.join() === list[2].color.join(), JSON.stringify(list))
      await use(four)
      await page.keyboard.down('Shift'); await drag(await pin(1), await spot(0.43)); await page.keyboard.up('Shift')
      assert((await places())[1] === 0.45, `snapped to ${(await places())[1]}`)
      const at = await spot(0.7); at.x -= 1
      await drag(await pin(1), at)
      list = await stops()
      assert(list[1].id === 'b' && list[1].position === 0.7 && list[2].position === 0.7, `no hard edge: ${JSON.stringify(list)}`)
      const [l, r] = [await pin(1), await pin(2)]
      const pinWidth = (await track().locator('[data-stop]').first().boundingBox())!.width
      assert(r.x - l.x > pinWidth * 0.98, 'the pins lie over each other')
      await shot('hard-edge')
      await click(l); assert(await node.locator('[data-stop="b"]').getAttribute('class').then((c) => c!.includes('--indigo')), 'the left one is not selected')
      await click(r); assert(await node.locator('[data-stop="c"]').getAttribute('class').then((c) => c!.includes('--indigo')), 'the right one is not selected')
    })
    test('midpoints: beside the selected stop, always with two, never in Constant; drag, centre by magnet and double tap', async () => {
      const mids = () => track().locator('[data-mid]').count()
      await use(four)
      assert(await mids() === 0, 'shown with nothing selected')
      await click(await pin(1))
      assert(await mids() === 2, `${await mids()} beside a stop`)
      await shot('selected')
      await use(two, 'constant')
      assert(await mids() === 0, 'shown in Constant')
      await use(two)
      await settle()
      assert(await mids() === 1, 'not shown with two stops')
      const before = (await rowsOf()).picture
      await drag(await middle('[data-mid]'), await spot(0.8, 0.9), async () => { assert(await track().getByText('80%').count() === 1, 'no label'); await shot('midpoint') })
      assertClose((await stops())[0].mid ?? 0.5, 0.8, 0.01, 'midpoint')
      await settle()
      const n = await compiles()
      await drag(await middle('[data-mid]'), await spot(0.7, 0.9))
      assert(await compiles() === n, 'a midpoint that is there already should move without a recompile')
      const { picture: now, bar } = await rowsOf()
      assert(Math.max(...gap(now, before)) > 30 && Math.max(...gap(now, bar)) <= 5, 'the picture does not show it')
      const near = await spot(0.5, 0.9); near.x += 1
      await drag(await middle('[data-mid]'), near)
      assert((await stops())[0].mid === undefined, 'not caught by the middle')
      await drag(await middle('[data-mid]'), await spot(0.3, 0.9))
      const m = await middle('[data-mid]')
      await page.mouse.dblclick(m.x, m.y); await page.waitForTimeout(100)
      assert((await stops())[0].mid === undefined && (await stops()).length === 2, 'a double tap did not centre it')
    })
    test('a second tap on a stop opens Sombra\'s own picker; the colour goes to the picture in one step', async () => {
      await use(four)
      await click(await pin(2))
      assert(await picker.count() === 0, 'opened on the first tap')
      await click(await pin(2))
      assert(await picker.count() === 1 && await picker.getByLabel('Alpha').count() === 1, 'no picker')
      await shot('picker')
      const at = (await picker.boundingBox())!, bar = (await track().boundingBox())!
      assert(at.y >= bar.y + bar.height || at.y + at.height <= bar.y || at.x >= bar.x + bar.width || at.x + at.width <= bar.x, 'the picker covers the bar')
      await picker.getByLabel('Hex value').fill('#00FF80')
      await page.waitForTimeout(200)
      assert((await stops())[2].color.map((v) => Math.round(v * 255)).join() === '0,255,128,255', JSON.stringify((await stops())[2]))
      assert(await node.locator('[data-slot="ramp-color"]').textContent() === '#00FF80', 'the chip does not say so')
      const p = (await picture()).slice(140 * 4, 140 * 4 + 3)
      assert(p[1] > 230 && p[0] < 40, `the picture has ${p}`)
      await click(await pin(2))
      assert(await picker.count() === 0, 'a tap did not close it')
      await click(await pin(2))
      await page.keyboard.press('Escape'); await page.waitForTimeout(80)
      assert(await picker.count() === 0 && await selected(), 'Escape should close the picker first')
      await page.keyboard.press('Escape'); await page.waitForTimeout(80)
      assert(!await selected(), 'and then let go of the stop')
    })
    test('the row swaps without changing the node\'s height; a press outside lets go', async () => {
      await use(four)
      const h = (await node.boundingBox())!.height
      await click(await pin(1))
      assert(await selected() && await box().count() === 0, 'the row did not swap')
      assertClose((await node.boundingBox())!.height, h, 0.5, 'height')
      const at = node.getByLabel('Position')
      await at.fill('12.5*2'); await page.keyboard.press('Enter'); await page.waitForTimeout(100)
      assert((await places())[1] === 0.25, `typed a sum, got ${(await places())[1]}`)
      await at.focus(); await page.keyboard.press('Shift+ArrowUp'); await page.waitForTimeout(80)
      assert((await places())[1] === 0.35 && await at.inputValue() === '35%', `Shift+Up gave ${(await places())[1]}`)
      await at.fill('80'); await page.keyboard.press('Escape'); await at.blur(); await page.waitForTimeout(80)
      assert((await places())[1] === 0.35, 'Escape did not drop the typing')
      await node.getByLabel('Delete stop').click()
      assert((await stops()).length === 3 && !await selected(), 'the bin did nothing')
      await click(await pin(1))
      await click({ x: 1380, y: 900 })
      assert(!await selected(), 'still selected')
    })
    test('keyboard: Tab to a stop, arrows, past another, Delete never takes the node, Enter opens the colour', async () => {
      await use(four)
      await node.getByLabel('Gradient preset').focus()
      await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.waitForTimeout(80)
      const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.stop)
      assert(await focused() === 'b' && await selected(), `focus is on ${await focused()}`)
      for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
      await page.keyboard.press('ArrowRight'); await page.waitForTimeout(80)
      assert((await stops()).map((s) => s.id).join('') === 'acbd' && (await places())[2] === 0.71, JSON.stringify(await stops()))
      assert(await focused() === 'b', 'the focus was lost in passing')
      await page.keyboard.press('Enter'); await page.waitForTimeout(100)
      assert(await picker.count() === 1, 'Enter did not open the colour')
      await page.keyboard.press('Escape'); await page.waitForTimeout(80)
      for (let i = 0; i < 5; i++) { await page.keyboard.press('Delete'); await page.waitForTimeout(60) }
      assert((await stops()).map((s) => s.id).join('') === 'acd', 'Delete should take the selected stop only')
      await click(await pin(1))
      for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace')
      assert(await node.count() === 1 && (await stops()).length === 2, 'Backspace took something else')
    })
    test('paste, bad paste, copy, reverse, space evenly', async () => {
      await use(four)
      await paste('linear-gradient(90deg, #020024 0%, tomato 35%, hsl(190 100% 50% / 50%) 100%)')
      let list = await stops()
      assert((await places()).join() === '0,0.35,1' && list[1].color.map((v) => Math.round(v * 255)).join() === '255,99,71,255', JSON.stringify(list))
      assertClose(list[2].color[3], 0.5, 0.01, 'alpha')
      await shot('pasted')
      await undo()
      assert((await stops()).map((s) => s.id).join('') === 'abcd', 'undo did not bring the old one back')
      await paste('tomato, gold, nice')
      assert(await node.getByRole('alert').textContent() === '“nice” is not a colour' && (await stops()).length === 4, 'no reason, or the gradient changed')
      await shot('bad')
      await page.keyboard.press('Escape'); await page.waitForTimeout(60)
      assert(await node.getByRole('alert').count() === 0, 'Escape did not clear it')
      await node.getByLabel('Copy as CSS').click(); await page.waitForTimeout(80)
      assert(await page.evaluate(() => navigator.clipboard.readText()) === 'linear-gradient(90deg, #2B1B6B 0%, #B5338A 30%, #FF6F61 70%, #FFC371 100%)', 'copied something else')
      await drag(await pin(1), await spot(0.2))
      await node.getByLabel('Reverse').click().catch(() => {})
      if (await selected()) { await click({ x: 1380, y: 900 }); await node.getByLabel('Reverse').click() }
      await page.waitForTimeout(80)
      list = await stops()
      assert(list.map((s) => s.id).join('') === 'dcba' && Math.abs(list[2].position - 0.8) < 0.01, JSON.stringify(list))
      await node.getByLabel('Space evenly').click(); await page.waitForTimeout(80)
      assert((await places()).join() === '0,0.333,0.667,1', (await places()).join())
      await paste('oklch(70% 0.2 30), #000')
      const [first] = (await stops())[0].color.map((v) => Math.round(v * 255))
      assert(first > 230, `a wide colour was read as ${first}`)
    })
    test('presets: opening tries nothing, hovering tries it on the picture only, picking is one step', async () => {
      await use(four)
      await settle()
      const saved = JSON.stringify(await stops()), before = await picture()
      await node.getByLabel('Gradient preset').click(); await settle()
      assert(Math.max(...gap(await picture(), before)) <= 3, 'opening the menu changed the picture')
      await page.getByRole('option', { name: 'Spectrum' }).hover(); await settle()
      await shot('presets')
      const { picture: now, bar } = await rowsOf()
      assert(Math.max(...gap(now, before)) > 60 && Math.max(...gap(now, bar)) <= 6, 'the picture or the bar does not try it')
      assert(JSON.stringify(await stops()) === saved, 'trying changed the graph')
      await page.keyboard.press('Escape'); await settle()
      assert(Math.max(...gap(await picture(), before)) <= 3, 'the picture did not come back')
      await node.getByLabel('Gradient preset').click(); await page.waitForTimeout(200)
      await page.getByRole('option', { name: 'Lagoon' }).click(); await settle()
      assert((await stops()).length === 4 && await node.getByLabel('Gradient preset').textContent() === 'Lagoon', 'not picked')
      assert((await stops()).every((s) => !'abcd'.includes(s.id)), 'the old stops\' ids were used again')
      await undo()
      assert(JSON.stringify(await stops()) === saved, 'undo did not put the gradient back')
    })
    test('interpolation: one control, tried on hover, set on click', async () => {
      await use(four)
      await settle()
      assert(await node.getByText('Interpolation', { exact: true }).count() === 1, 'the setting is drawn twice')
      const before = await picture()
      await node.getByRole('radio', { name: 'Constant' }).hover(); await settle()
      const tried = await picture()
      assert(new Set(Array.from({ length: 200 }, (_, i) => tried.slice(i * 4, i * 4 + 3).join())).size <= 7, 'no bands')
      assert((await params()).interpolation === 'smooth', 'trying changed the graph')
      await page.mouse.move(5, 995); await settle()
      assert(Math.max(...gap(await picture(), before)) <= 3, 'the picture did not come back')
      await node.getByRole('radio', { name: 'Linear' }).click(); await page.waitForTimeout(100)
      assert((await params()).interpolation === 'linear' && await node.getByRole('radio', { name: 'Linear' }).getAttribute('aria-checked') === 'true', 'not set')
    })
    test('by finger: drag a stop, tap it twice for its colour, tap the bar to add', async () => {
      await use(four)
      const cdp = await ctx.newCDPSession(page)
      const touch = (type: string, at?: Point) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: at ? [at] : [] })
      const from = await pin(1), to = await spot(0.5)
      await touch('touchStart', from)
      for (let i = 1; i <= 6; i++) { await touch('touchMove', { x: from.x + (to.x - from.x) * i / 6, y: from.y + (to.y - from.y) * i / 6 }); await page.waitForTimeout(20) }
      await touch('touchEnd'); await page.waitForTimeout(150)
      assertClose((await places())[1], 0.5, 0.015, 'place')
      const at = await pin(1)
      await page.touchscreen.tap(at.x, at.y); await page.waitForTimeout(150)
      assert(await picker.count() === 1, 'no picker')
      await page.keyboard.press('Escape')
      const free = await spot(0.2)
      await page.touchscreen.tap(free.x, free.y); await page.waitForTimeout(150)
      assert((await stops()).length === 5, 'no stop added')
    })
    test('a graph from before: no ids, no alpha; opening it is no edit; nothing internal is saved', async () => {
      await use([{ position: 1, color: [1, 1, 1] }, { position: 0, color: [0, 0, 0] }, { position: 0.5, color: [1, 0, 0] }] as Array<Partial<RampStop>>)
      const past = () => page.evaluate(() => (window as Any).__sombra.stores.graph.getState().past?.length ?? -1)
      const n = await past()
      await settle()
      assert(await past() === n && !('id' in (await stops())[0]), 'opening it wrote to the graph')
      await drag(await pin(1), await spot(0.25))
      const list = await stops()
      assert(list.map((s) => s.id).join() === 's1,s2,s0' && Math.abs(list[1].position - 0.25) < 0.01, JSON.stringify(list))
      const inner = Object.keys(await params()).filter((k) => /^stop/.test(k) && k !== 'stops')
      assert(inner.length === 0, `saved ${inner}`)
    })
    test('no errors on the page', () => assert(!errors.length, errors.join('; ')))
    await run(`ramp-editor-ui (${BACKEND})`)
  } finally {
    // Closing Chrome can hang on some Macs after everything has passed.
    await Promise.race([Promise.all([browser?.close(), server?.close()]), new Promise((r) => setTimeout(r, 5000))])
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
