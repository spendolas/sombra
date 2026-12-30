/**
 * The floating preview comes back into view at load, and docks to the side it
 * covers most of, in the LIVE app.
 *
 * Its position is saved in window pixels, so a smaller window (or another
 * screen) can leave it out of reach. Each case saves a position, reloads, and
 * checks where the preview ends up and whether it moved there. The docking cases
 * drag the preview, press the real toolbar buttons and measure the canvas.
 *
 * Run: npm run verify:floating-preview-ui   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const W = 1200, H = 800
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
    const page = await browser.newPage({ viewport: { width: W, height: H } })
    // Records every slide-in, as the panel starts it.
    await page.addInitScript({ content: `
      globalThis.__name = globalThis.__name || ((f) => f);
      window.__slides = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        if (this.matches('.fixed.z-40')) window.__slides.push(frames[0].transform);
        return animate.call(this, frames, options);
      };` })
    const ready = () => page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
    await page.goto(url)
    await ready()

    /** Save this place, reload, and report where the preview settles. */
    const reloadAt = async (x: number, y: number, width: number, height: number) => {
      await page.evaluate(([px, py, w, h]) => {
        const s = (window as Any).__sombra.stores.settings
        s.setState({ previewMode: 'floating', floatingPosition: { x: px, y: py }, floatingSize: { width: w, height: h } })
      }, [x, y, width, height])
      await page.reload()
      await ready()
      await page.waitForTimeout(700)
      const box = (await page.locator('.fixed.z-40').first().boundingBox())!
      const slides: string[] = await page.evaluate(() => (window as Any).__slides)
      return { ...box, slides }
    }
    const inView = (b: { x: number; y: number; width: number; height: number }) =>
      b.x >= 0 && b.y >= 0 && b.x + b.width <= W && b.y + b.height <= H

    test('a preview inside the window stays where it was, without moving', async () => {
      const b = await reloadAt(300, 200, 400, 300)
      assert(b.x === 300 && b.y === 200 && b.width === 400 && b.slides.length === 0, JSON.stringify(b))
    })
    for (const [name, x, y, w, h] of [
      ['off the right and bottom', 2600, 1500, 400, 300],
      ['half off the left', -250, 100, 400, 300],
      ['larger than the window', 100, 100, 1900, 1100],
    ] as const) {
      test(`${name}: slides back into view and stays there`, async () => {
        const b = await reloadAt(x, y, w, h)
        assert(inView(b), `still outside: ${JSON.stringify(b)}`)
        assert(b.slides.length > 0, 'it jumped instead of sliding')
        const saved = await page.evaluate(() => (window as Any).__sombra.stores.settings.getState().floatingPosition)
        assert(saved.x === b.x && saved.y === b.y, `saved ${JSON.stringify(saved)}`)
      })
    }
    test('reduced motion: in view, without the slide', async () => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const b = await reloadAt(2600, 1500, 400, 300)
      assert(inView(b) && b.slides.length === 0, JSON.stringify(b))
    })

    /** Drag the floating preview to this place, press a dock button, and report which side the canvas is on. */
    const dockFrom = async (x: number, y: number, button: 'Horizontal split' | 'Vertical split', swapped: boolean) => {
      await page.evaluate((sw) => (window as Any).__sombra.stores.settings.setState({
        previewMode: 'floating', floatingPosition: { x: 350, y: 220 }, floatingSize: { width: 400, height: 300 },
        horizontalSplitSwapped: sw, verticalSplitSwapped: sw,
      }), swapped)
      const panel = page.locator('.fixed.z-40').first()
      await panel.waitFor()
      await page.mouse.move(350 + 200, 220 + 10)
      await page.mouse.down()
      await page.mouse.move(x + 200, y + 10, { steps: 4 })
      await page.mouse.up()
      const at = (await panel.boundingBox())!
      assert(at.x === x && at.y === y, `the drag left it at ${at.x}, ${at.y}`)
      await panel.getByTitle(button).or(panel.getByLabel(button)).first().click()
      await panel.waitFor({ state: 'detached' })
      await page.waitForTimeout(200)
      const c = (await page.locator('[data-panel]#preview, #preview').first().boundingBox())!
      return { left: c.x < 5, right: c.x + c.width > W - 5, top: c.y < 5, bottom: c.y + c.height > H - 5 }
    }
    // The saved side is always the opposite one, so keeping it would fail.
    for (const [side, x, y, button, saved] of [
      ['left', 380, 240, 'Horizontal split', false],
      ['right', 420, 240, 'Horizontal split', true],
      ['top', 420, 230, 'Vertical split', false],
      ['bottom', 380, 270, 'Vertical split', true],
    ] as const) {
      test(`mostly on the ${side}: docks ${side}`, async () => {
        const at = await dockFrom(x, y, button, saved)
        const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const
        assert(at[side] && !at[opposite[side]], JSON.stringify(at))
      })
    }
    test('exactly in the middle: docks to the side it was on last', async () => {
      const a = await dockFrom(400, 250, 'Horizontal split', true)
      const b = await dockFrom(400, 250, 'Horizontal split', false)
      assert(a.left && !a.right && b.right && !b.left, JSON.stringify([a, b]))
    })
    test('docked already: switching direction keeps the saved side', async () => {
      await dockFrom(380, 240, 'Horizontal split', false) // floats high and left
      await page.evaluate(() => (window as Any).__sombra.stores.settings.setState({ verticalSplitSwapped: false }))
      await page.getByTitle('Vertical split').or(page.getByLabel('Vertical split')).first().click()
      const s = await page.evaluate(() => (window as Any).__sombra.stores.settings.getState())
      assert(s.splitDirection === 'vertical' && s.verticalSplitSwapped === false, 'it moved to the floating side')
    })

    await run('verify-floating-preview-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

await main()
