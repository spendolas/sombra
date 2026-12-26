/**
 * Image node in the LIVE editor: an SVG upload becomes pixels, and the crop editor
 * changes what the canvas shows, with a real mouse in headless Chrome.
 *
 *  1. An SVG with only a viewBox uploads as a sharp picture with its own proportions,
 *     and its script never runs. An unreadable one leaves the node as it was.
 *  2. Crop shows the whole picture faded outside the rectangle. Dragging a corner, an
 *     edge and the inside changes exactly the sides it should, stays inside the picture,
 *     keeps the source untouched, and posts ZERO compile requests (control: a mode
 *     change posts one).
 *  3. The canvas shows the cropped part. One undo takes back one drag; Reset restores
 *     the whole picture; a new upload starts uncropped.
 *
 * Runs on WebGL2: verify:image-effects:gpu covers the crop's pixels on both backends.
 *
 * Screenshots: IMAGE_CROP_SHOTS=<dir> npm run verify:image-crop-ui
 * Run: npm run verify:image-crop-ui   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert, assertClose } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.IMAGE_CROP_SHOTS
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
type Crop = [number, number, number, number]

/** 2:1, four quadrants, no width or height: only the viewBox says its size. */
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><script>window.top.__svgRan = true</script>
<rect width="10" height="5" fill="rgb(230,30,30)"/><rect x="10" width="10" height="5" fill="rgb(30,200,40)"/>
<rect y="5" width="10" height="5" fill="rgb(40,60,220)"/><rect x="10" y="5" width="10" height="5" fill="rgb(240,220,40)"/></svg>`

const COUNTER = `
  window.__compiles = 0;
  const orig = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (msg, ...rest) {
    if (msg && !msg.type && Array.isArray(msg.nodes) && Array.isArray(msg.edges)) window.__compiles++;
    return orig.call(this, msg, ...rest);
  };
  globalThis.__name = globalThis.__name || ((f) => f);
`

async function main() {
  let server: ViteDevServer | undefined
  let browser: Browser | undefined
  try {
    server = await createServer({ configFile: resolve(ROOT, 'vite.config.ts'), root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (!url) throw new Error('vite gave no local URL')
    browser = await chromium.launch({ channel: 'chrome', headless: true })
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 }, deviceScaleFactor: SHOTS ? 2 : 1 })
    page.setDefaultTimeout(8000)
    await page.addInitScript({ content: COUNTER })
    await page.goto(`${url}?backend=webgl2`)
    await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
    const id: string = await page.evaluate(() => {
      const s = (window as Any).__sombra
      s.clearGraph()
      const out = s.createNode('fragment_output', { x: 420, y: 60 })
      const img = s.createNode('image', { x: 60, y: 60 }, { fitMode: 'cover' })
      s.connect(img, out, 'color', 'color')
      return img
    })
    const node = page.locator(`.react-flow__node[data-id="${id}"]`)
    const params = () => page.evaluate((i) => (window as Any).__sombra.stores.graph.getState().nodes.find((n: Any) => n.id === i).data.params, id)
    const crop = async (): Promise<Crop> => { const p = await params(); return [p.cropX, p.cropY, p.cropW, p.cropH] }
    const compiles = () => page.evaluate(() => (window as Any).__compiles as number)
    const upload = async (name: string, body: string) => {
      await node.locator('input[type=file]').setInputFiles({ name, mimeType: 'image/svg+xml', buffer: Buffer.from(body) })
      await page.waitForTimeout(700)
    }
    const shoot = async (name: string) => { if (SHOTS) await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }) }
    const centre = () => page.evaluate(async () => {
      const im = new Image()
      im.src = (window as Any).__sombra.renderer.captureThumbnail()
      await im.decode()
      const c = document.createElement('canvas'); c.width = c.height = 40
      const g = c.getContext('2d')!; g.drawImage(im, 0, 0, 40, 40)
      return [[10, 10], [30, 10], [10, 30], [30, 30]].map(([x, y]) => [...g.getImageData(x, y, 1, 1).data.slice(0, 3)])
    })
    const isColour = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 14)
    const RED = [230, 30, 30], GREEN = [30, 200, 40], BLUE = [40, 60, 220], YELLOW = [240, 220, 40]
    const same = (a: Crop, b: Crop, what: string, tol = 0.02) => a.forEach((v, i) => assertClose(v, b[i], tol, `${what} [${a}]`))

    const editor = node.locator('[data-crop-editor]')
    /** Fit the nodes in view: the starting zoom follows whatever graph the app opened with. */
    const fit = async () => {
      await page.mouse.click(1400, 60)
      await page.keyboard.press('Shift+Digit1')
      await page.waitForTimeout(600)
    }
    /** Drag from one place in the picture to another, both in fractions of it. */
    const drag = async (from: [number, number], to: [number, number]) => {
      const r = (await editor.boundingBox())!
      const p = ([x, y]: [number, number]) => [r.x + x * r.width, r.y + y * r.height] as const
      const hit = await page.evaluate(([x, y]) => {
        const el = document.elementFromPoint(x, y)
        return { inEditor: !!el?.closest('[data-crop-editor]'), el: el?.outerHTML.slice(0, 120) ?? 'nothing: off screen', zoom: document.querySelector<HTMLElement>('.react-flow__viewport')!.style.transform }
      }, p(from))
      assert(hit.inEditor, `the drag from ${from} would start on ${hit.el} at ${p(from)}, view ${hit.zoom}, editor ${JSON.stringify(r)}`)
      await page.mouse.move(...p(from))
      await page.mouse.down()
      await page.mouse.move(...p([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]))
      await page.mouse.move(...p(to))
      await page.mouse.up()
      await page.waitForTimeout(900) // past the undo window: each drag is its own step
    }

    let source = ''
    test('an SVG becomes a sharp picture with its own proportions, and runs nothing', async () => {
      await upload('logo.svg', SVG)
      const p = await params()
      source = p.imageData
      assert(/^data:image\/(png|webp)/.test(source), `stored as ${String(source).slice(0, 30)}`)
      assert(p.imageAspect === 2 && p.imageWidth === 2048 && p.imageHeight === 1024, `${p.imageWidth}x${p.imageHeight}, aspect ${p.imageAspect}`)
      assert(!(await page.evaluate(() => (window as Any).__svgRan)), 'a script inside the SVG ran')
      const px = await centre()
      assert([RED, GREEN, BLUE, YELLOW].every((c, i) => isColour(px[i], c)), `canvas shows ${JSON.stringify(px)}`)
    })
    test('an unreadable SVG leaves the picture that was there', async () => {
      await upload('broken.svg', '<svg><rect')
      assert((await params()).imageData === source, 'the picture changed')
    })
    test('Crop opens the editor on the whole picture', async () => {
      await node.getByRole('button', { name: 'Crop' }).click()
      await fit()
      const r = (await editor.boundingBox())!
      assertClose(r.width / r.height, 2, 0.05, 'editor proportions')
      assert((await node.getByRole('button', { name: 'Reset' }).count()) === 0, 'Reset is offered with nothing to reset')
    })
    test('corner, edge and inside drags move the right sides, without a recompile', async () => {
      const before = await compiles()
      await drag([0.01, 0.02], [0.41, 0.22])
      same(await crop(), [0.4, 0.2, 0.6, 0.8], 'top-left corner')
      await drag([0.7, 0.98], [0.7, 0.68])
      same(await crop(), [0.4, 0.2, 0.6, 0.5], 'bottom edge')
      await shoot('crop-editing')
      await drag([0.7, 0.45], [0.2, 0.45])
      same(await crop(), [0, 0.2, 0.6, 0.5], 'move, stopped at the left side')
      await drag([0.6, 0.7], [1.6, 1.7])
      same(await crop(), [0, 0.2, 1, 0.8], 'corner dragged far outside')
      assert((await compiles()) === before, `${(await compiles()) - before} compiles for four drags`)
      assert((await params()).imageData === source, 'the source picture was changed')
    })
    test('one undo takes back one drag', async () => {
      await page.evaluate(() => (window as Any).__sombra.stores.graph.getState().undo())
      same(await crop(), [0, 0.2, 0.6, 0.5], 'after undo')
    })
    test('the canvas and the node show only the cropped part', async () => {
      await node.getByRole('button', { name: 'Reset' }).click()
      same(await crop(), [0, 0, 1, 1], 'reset', 0)
      await page.waitForTimeout(900)
      await drag([0.01, 0.02], [0.56, 0.57])
      await node.getByRole('button', { name: 'Done' }).click()
      await page.waitForTimeout(500)
      const px = await centre()
      assert(px.every((c) => isColour(c, YELLOW)), `canvas shows ${JSON.stringify(px)}, expected all yellow`)
      assert((await editor.count()) === 0, 'the editor is still open')
      await shoot('crop-done')
      // The same count, on something that must recompile: the counter works.
      const before = await compiles()
      await page.evaluate((i) => (window as Any).__sombra.setParams(i, { fitMode: 'contain' }), id)
      await page.waitForTimeout(600)
      assert((await compiles()) > before, 'the compile counter counts nothing')
    })
    test('a new upload starts with the whole picture', async () => {
      assert((await crop())[2] < 1, 'nothing was cropped before the upload')
      await upload('again.svg', SVG)
      same(await crop(), [0, 0, 1, 1], 'after upload', 0)
    })
    await run('image-crop-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
