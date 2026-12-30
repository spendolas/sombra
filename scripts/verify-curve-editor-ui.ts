/**
 * The curve editor in the LIVE editor: handles, point types and pasted coordinates, by real
 * pointer and keyboard, down to the picture.
 *
 * Run: npm run verify:curve-editor-ui   (needs Chrome; CHROME_PATH picks another binary)
 * Screenshots: CURVE_SHOTS=<dir> npm run verify:curve-editor-ui
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert, assertClose } from './blur-bakeoff/lib/test-util'
import type { CurvePoint } from '../src/nodes/field/curve'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.CURVE_SHOTS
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
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, channel: process.env.CHROME_PATH ? undefined : 'chrome', headless: true })
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1, permissions: ['clipboard-read', 'clipboard-write'] })
    const page = await ctx.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' })
    await page.goto(`${url}?renderer=webgl2`)
    await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })

    const open = async (points: CurvePoint[] | 0) => {
      await page.evaluate((points) => {
        const s = (window as Any).__sombra
        s.clearGraph()
        const c = s.createNode('curve', { x: 0, y: 0 }, { points })
        const f = s.createNode('field', { x: 320, y: 0 }, { size: 400 })
        const o = s.createNode('fragment_output', { x: 640, y: 0 })
        s.connect(c, f, 'curve', 'curve'); s.connect(f, o, 'field', 'color')
        ;(window as Any).__c = c
      }, points)
      await page.waitForTimeout(300)
      await page.keyboard.press('Shift+1')
      await page.waitForTimeout(700)
    }
    const node = page.locator('.react-flow__node', { has: page.locator('[data-slot="curve-editor"]') }).first()
    const svg = node.locator('[data-slot="curve-editor"] > svg')
    const box = node.getByLabel('Bezier coordinates')
    const points = () => page.evaluate(() => { const w = window as Any; return w.__sombra.stores.graph.getState().nodes.find((n: Any) => n.id === w.__c).data.params.points }) as Promise<CurvePoint[]>
    const undo = async () => { await page.evaluate(() => (window as Any).__sombra.stores.graph.getState().undo()); await page.waitForTimeout(80) }
    const middle = async (sel: string) => { const b = (await svg.locator(sel).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
    const handle = (id: string) => middle(`[data-handle="${id}"] rect`)
    const point = (i: number) => middle(`[data-point="${i}"] circle:last-child`)
    const drag = async (from: { x: number; y: number }, dx: number, dy: number) => {
      await page.mouse.move(from.x, from.y); await page.mouse.down()
      await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 }); await page.mouse.up()
      await page.waitForTimeout(80)
    }
    const paste = async (text: string) => {
      await page.evaluate((t) => navigator.clipboard.writeText(t), text)
      await box.click(); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('ControlOrMeta+v')
      await page.waitForTimeout(120)
    }
    const shot = async (name: string) => { if (SHOTS) await node.screenshot({ path: `${SHOTS}/${name}.png` }) }
    const P = (x: number, y: number, kind: CurvePoint['kind'], more = {}): CurvePoint => ({ x, y, kind, ...more })
    const four = [P(0, 0, 'corner'), P(0.32, 0.25, 'smooth'), P(0.62, 0.8, 'smooth'), P(1, 0.55, 'smooth')]

    test('two points: both handles show, the numbers follow a drag, one undo puts it back', async () => {
      await open(0)
      assert(await svg.locator('[data-handle]').count() === 2, 'not two handles')
      const before = await svg.locator('[data-line]').getAttribute('d')
      await drag(await handle('0-out'), 25, 20)
      const p = await points()
      assert(!!p[0].out && Math.abs(p[0].out[0] - p[0].out[1]) > 0.1, `the handle did not move: ${JSON.stringify(p[0])}`)
      const [x, y] = (await box.inputValue()).split(', ').map(Number)
      assertClose(x, p[0].out![0], 0.001, 'box x'); assertClose(y, p[0].out![1], 0.001, 'box y')
      assert(await svg.locator('[data-line]').getAttribute('d') !== before, 'the line did not change')
      assert(await node.getByRole('combobox').textContent().then((t) => !!t?.includes('Custom')), 'still called a preset')
      await undo()
      assert(await svg.locator('[data-line]').getAttribute('d') === before, 'undo did not restore the curve in one step')
    })
    test('smooth: handles stay in one line, each with its own length', async () => {
      await open(four)
      assert(await svg.locator('[data-handle]').count() === 0, 'handles show with nothing selected')
      const at = await point(2)
      await page.mouse.click(at.x, at.y)
      assert(await svg.locator('[data-handle]').count() === 4, 'not the own two and the two facing')
      const a0 = await handle('2-in'), len = Math.hypot(a0.x - at.x, a0.y - at.y)
      await drag(await handle('2-out'), 6, -22)
      const o = await handle('2-out'), i = await handle('2-in'), c = await point(2)
      const cross = (o.x - c.x) * (i.y - c.y) - (o.y - c.y) * (i.x - c.x)
      assert(Math.abs(cross) / (Math.hypot(o.x - c.x, o.y - c.y) * Math.hypot(i.x - c.x, i.y - c.y)) < 0.03, 'not in one line')
      assert(i.y - c.y > 3, 'the other handle did not turn')
      assertClose(Math.hypot(i.x - c.x, i.y - c.y), len, 1.5, 'length of the other handle')
      await shot('smooth')
    })
    test('Alt breaks a smooth point; a corner\'s handles move alone; its own button puts them back', async () => {
      await open(four)
      const at = await point(2)
      await page.mouse.click(at.x, at.y)
      const still = await handle('2-in')
      await page.keyboard.down('Alt'); await drag(await handle('2-out'), 0, 30); await page.keyboard.up('Alt')
      const now = await handle('2-in')
      assertClose(now.x, still.x, 0.6, 'x'); assertClose(now.y, still.y, 0.6, 'y')
      assert((await points())[2].kind === 'corner', 'not a corner')
      await shot('corner')
      await node.getByLabel('Corner').click()
      const p = (await points())[2]
      assert(!p.in && !p.out, 'handles are still set')
      await node.getByLabel('Step').click()
      assert(await svg.locator('[data-handle="2-in"]').count() === 0 && await svg.locator('[data-handle="2-out"]').count() === 1, 'a step has one handle, on the right')
      await shot('step')
    })
    test('a handle stops at the next point, and the line never runs backwards', async () => {
      await open(four)
      const at = await point(1)
      await page.mouse.click(at.x, at.y)
      await drag(await handle('1-out'), 300, 0)
      assertClose((await points())[1].out![0], 0.3, 0.002, 'reach')
      await drag(await handle('1-out'), -400, 0)
      assert((await points())[1].out![0] === 0, 'the handle crossed its point')
    })
    test('adding a point to a hand-made line keeps its shape', async () => {
      await open([P(0, 0, 'smooth', { out: [0.83, 0] }), P(1, 1, 'smooth', { in: [-0.83, 0] })])
      const ys = () => svg.locator('[data-line]').evaluate((e) => { const p = e as unknown as SVGPathElement, n = p.getTotalLength(); return Array.from({ length: 21 }, (_, i) => p.getPointAtLength(n * i / 20)).map((q) => [q.x, q.y]) })
      const before = await ys(), b = (await svg.boundingBox())!
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
      assert((await points()).length === 3, 'no point was added')
      const after = await ys()
      assert(before.every((q, i) => Math.hypot(q[0] - after[i][0], q[1] - after[i][1]) < 0.8), 'the line moved')
    })
    test('pasting: numbers, overshoot, a path; one undo; the row keeps its height', async () => {
      await open(0)
      const h0 = (await node.boundingBox())!.height
      await paste('cubic-bezier(0.34, 1.56, 0.64, 1)')
      assert(await box.inputValue() === '0.34, 1.56, 0.64, 1', await box.inputValue())
      assert(!!await svg.locator('[data-cut-off]').getAttribute('d'), 'the cut-off part is not drawn')
      const b = (await svg.boundingBox())!, top = await handle('0-out')
      assert(top.y > b.y && top.y < b.y + b.height, 'no room was made for the handle')
      await shot('overshoot')
      const at = await point(0)
      await page.mouse.click(at.x, at.y)
      assertClose((await node.boundingBox())!.height, h0, 0.5, 'height with a point selected')
      await page.mouse.click(b.x + b.width - 25, b.y + b.height - 25)
      await page.waitForTimeout(900) // two edits in quick succession are one step
      await paste('M0,0 C0.3,0 0.2,1 0.45,1 C0.7,1 0.55,0.35 0.75,0.35 C0.88,0.35 0.9,1 1,1')
      assert((await points()).length === 4, 'the path was not read')
      await shot('path')
      await undo()
      assert((await points()).length === 2, 'undo took more or less than the paste')
    })
    test('a bad paste says why and leaves the curve alone; Escape clears it', async () => {
      await open(0)
      await paste('0.2, 0.1, 0.4, 0.9')
      const good = JSON.stringify(await points())
      await paste('1, 2, 3')
      assert(await node.getByRole('alert').textContent() === 'Needs four numbers, or an SVG path.', 'no reason given')
      assert(JSON.stringify(await points()) === good, 'the curve changed')
      await shot('bad')
      await page.keyboard.press('Escape')
      assert(await box.inputValue() === '0.2, 0.1, 0.4, 0.9' && await node.getByRole('alert').count() === 0, 'not cleared')
    })
    test('copy gives text that pastes back', async () => {
      await open(four)
      await node.getByLabel('Copy coordinates').click()
      await page.waitForTimeout(100)
      const text = await page.evaluate(() => navigator.clipboard.readText())
      assert(text.startsWith('M0,0 C') && text === await box.inputValue(), text)
    })
    test('the picture follows a pasted curve', async () => {
      await open(0)
      const lit = () => page.evaluate(() => {
        const w = window as Any
        w.__sombra.renderer.render?.()
        const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0]
        const t = document.createElement('canvas'); t.width = t.height = 64
        const g = t.getContext('2d')!; g.drawImage(c, 0, 0, 64, 64)
        return g.getImageData(0, 0, 64, 64).data.reduce((s, v, i) => (i % 4 ? s : s + v), 0) / 4096
      })
      await page.waitForTimeout(600)
      const linear = await lit()
      await paste('0, 1, 0, 1')
      await page.waitForTimeout(1000)
      const broad = await lit()
      assert(linear > 2 && broad > linear * 1.5, `brightness went from ${linear.toFixed(1)} to ${broad.toFixed(1)}`)
    })
    test('no errors on the page', () => assert(!errors.length, errors.join('; ')))
    await run('curve-editor-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
