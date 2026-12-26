/**
 * The floating preview comes back into view at load, in the LIVE app.
 *
 * Its position is saved in window pixels, so a smaller window (or another
 * screen) can leave it out of reach. Each case saves a position, reloads, and
 * checks where the preview ends up and whether it moved there.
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

    await run('verify-floating-preview-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

await main()
