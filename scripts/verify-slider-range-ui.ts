/**
 * Slider ranges — the amber out-of-range indication in the LIVE editor, and the
 * ranges themselves.
 *
 *  1. Every visible float param has min < max and a default inside them.
 *  2. A value past an end shows the amber cap on that end (only) and an amber
 *     value; a value exactly on an end shows neither.
 *  3. The value itself is kept: opening a graph never clamps it.
 *  4. Dragging the track brings it back in range and the cap goes.
 *  5. Typing past the end is kept, and marked.
 *  6. A wired constant outside the range marks its tick and value.
 *  7. A two-value slider pins its low side to the left edge and high side to the
 *     right (sandbox: no node uses it yet).
 *
 * Screenshots: SLIDER_RANGE_SHOTS=<dir> npm run verify:slider-range-ui
 * Run: npm run verify:slider-range-ui   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { ALL_NODES } from '../src/nodes'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.SLIDER_RANGE_SHOTS
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

async function main() {
  let server: ViteDevServer | undefined
  let browser: Browser | undefined
  try {
    test('every slider has min < max and a default inside them', async () => {
      let n = 0
      for (const node of ALL_NODES) for (const p of node.params ?? []) {
        if (p.type !== 'float' || p.hidden) continue
        n++
        const min = p.min ?? 0, max = p.max ?? 1, def = p.default as number
        assert(min < max && def >= min && def <= max, `${node.type}.${p.id}: default ${def}, range ${min}..${max}`)
      }
      assert(n > 90, `only ${n} sliders seen`)
    })

    server = await createServer({ configFile: resolve(ROOT, 'vite.config.ts'), root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (!url) throw new Error('vite gave no local URL')
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] })
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1 })
    await context.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' })
    const page = await context.newPage()
    const ready = () => page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
    await page.goto(url)
    await ready()

    const ids = await page.evaluate(() => {
      const s = (window as Any).__sombra
      s.clearGraph()
      const out = s.createNode('fragment_output', { x: 600, y: 0 })
      const st = s.createNode('stripes', { x: 300, y: 0 })
      const tr = s.createNode('trig', { x: -300, y: 0 })
      const num = s.createNode('float_constant', { x: -600, y: 0 })
      s.setParams(st, { width: 200, gap: 640, softness: -0.5 }) // at max, above, below
      s.setParams(num, { value: 45 })
      s.connect(num, tr, 'value', 'frequency')
      s.connect(st, out, 'color', 'color')
      return { st, tr, num }
    })
    await page.reload() // the saved-graph path, and re-frames the canvas
    await ready()
    await page.waitForTimeout(1200)

    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
    /** The slider of one param inside a node: by its label. */
    const slider = (id: string, label: string) =>
      node(id).locator('.touch-none').filter({ has: page.locator('span', { hasText: new RegExp(`^${label}$`) }) }).first()
    const state = (id: string, label: string) => slider(id, label).evaluate((el) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--warning)'
      document.body.append(probe)
      const amber = getComputedStyle(probe).color
      probe.remove()
      const spans = [...el.querySelectorAll('span')]
      const cap = (s: string) => {
        const c = el.querySelector(`[data-part="cap-${s}"]`)
        return !!c && c.getBoundingClientRect().width > 1 && getComputedStyle(c).backgroundColor === amber
      }
      return { over: cap('over'), under: cap('under'), amber: getComputedStyle(spans[1]).color === amber, text: spans[1].textContent }
    })
    const params = (id: string): Promise<Any> => page.evaluate((i) =>
      (window as Any).__sombra.stores.graph.getState().nodes.find((n: Any) => n.id === i).data.params, id)
    const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }) }
    const is = async (label: string, want: { over: boolean; under: boolean; amber: boolean }) => {
      const s = await state(ids.st, label)
      assert(s.over === want.over && s.under === want.under && s.amber === want.amber, `${label}: ${JSON.stringify(s)}`)
    }
    const NONE = { over: false, under: false, amber: false }

    test('at the end: plain; above and below: cap on that side and amber value', async () => {
      await is('Width', NONE)
      await is('Gap', { over: true, under: false, amber: true })
      await is('Softness', { over: false, under: true, amber: true })
      await shot('1-out-of-range')
    })
    test('a reload keeps out-of-range values as saved', async () => {
      const p = await params(ids.st)
      assert(p.gap === 640 && p.softness === -0.5, JSON.stringify(p))
    })
    test('a wired constant outside the range is marked', async () => {
      const r = await node(ids.tr).locator('[data-part="tick"]').evaluate((el) => {
        const v = el.closest('[data-wired]')!.querySelector('[data-part="value"]')!
        return { tick: getComputedStyle(el).backgroundColor, value: getComputedStyle(v).color, left: (el as HTMLElement).style.left }
      })
      assert(r.tick === r.value && r.left === '100%', JSON.stringify(r))
    })
    test('dragging the track brings the value back and clears the mark', async () => {
      const b = await slider(ids.st, 'Gap').boundingBox()
      if (!b) throw new Error('no Gap slider')
      const y = b.y + b.height - 4
      await page.mouse.move(b.x + b.width * 0.8, y)
      await page.mouse.down()
      await page.mouse.move(b.x + b.width * 0.5, y, { steps: 5 })
      await page.mouse.up()
      const gap = (await params(ids.st)).gap
      assert(Math.abs(gap - 100) <= 6, `gap ${gap}, expected about 100`)
      await is('Gap', NONE)
      await shot('2-dragged-back')
    })
    test('typing past the end is kept and marked', async () => {
      await slider(ids.st, 'Width').locator('span').nth(1).click()
      await page.keyboard.type('300')
      await page.keyboard.press('Enter')
      assert((await params(ids.st)).width === 300, 'typed value not kept')
      await is('Width', { over: true, under: false, amber: true })
    })
    test('two values: low at the left edge, high at the right', async () => {
      await page.goto(`${url}sandbox.html?c=float-slider&solo=1`)
      const cases = page.locator('[data-case^="Two values"]')
      await cases.first().waitFor()
      const gaps = await cases.evaluateAll((els) => els.map((el) => {
        const spans = [...el.querySelectorAll('.touch-none span')]
        const track = el.querySelector('[data-part^="cap-"]')!.parentElement!.getBoundingClientRect()
        return { left: spans[0].getBoundingClientRect().left - track.left, right: track.right - spans[spans.length - 1].getBoundingClientRect().right, n: spans.length }
      }))
      assert(gaps.length === 2 && gaps.every((g) => g.n === 4 && Math.abs(g.left) < 1 && Math.abs(g.right) < 1), JSON.stringify(gaps))
      if (SHOTS) await page.screenshot({ path: resolve(SHOTS, '3-two-values.png'), clip: { x: 0, y: 0, width: 560, height: 520 } })
    })
    await run('verify-slider-range-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

main().then(() => process.exit(process.exitCode ?? 0), (e) => { console.error(e); process.exit(1) })
