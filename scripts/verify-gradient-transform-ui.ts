/**
 * Gradient's Transform and its on-canvas points agree, in the LIVE editor.
 *
 * The gradient is a hard-edged black ellipse on white whose edge is where the
 * points say it is: through the end point and through the side handle. So a pixel
 * just inside a handle must be black and one just outside it white, whatever the
 * Transform. The canvas is not square, so a turn that is not a true turn on screen
 * fails. Both draw modes, at pixel ratios 1 and 2.
 *
 * Run: npm run verify:gradient-transform-ui   (needs Chrome)
 * Screenshots: GRADIENT_SHOTS=<dir> npm run verify:gradient-transform-ui
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert, assertClose } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.GRADIENT_SHOTS
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
type Pos = { x: number; y: number }

async function main() {
  let server: ViteDevServer | undefined
  let browser: Browser | undefined
  try {
    server = await createServer({ configFile: resolve(ROOT, 'vite.config.ts'), root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (!url) throw new Error('vite gave no local URL')
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] })

    for (const dpr of [1, 2]) {
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: dpr })
      await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' })
      await page.goto(url)
      await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })

      const show = async (params: Record<string, unknown>) => {
        await page.evaluate((extra) => {
          const s = (window as Any).__sombra
          s.clearGraph()
          s.stores.settings.setState({ gizmoView: 'off' })
          const g = s.createNode('gradient', { x: 0, y: 0 }, {
            gradientType: 'radial', interpolation: 'constant',
            stops: [{ position: 0, color: [0, 0, 0, 1] }, { position: 1, color: [1, 1, 1, 1] }], ...extra,
          })
          const o = s.createNode('fragment_output', { x: 300, y: 0 })
          s.connect(g, o, 'color', 'color')
          const store = s.stores.graph
          store.setState({ nodes: store.getState().nodes.map((n: Any) => ({ ...n, selected: n.id === g })) })
          ;(window as Any).__ids = { g, o }
        }, params)
        await page.waitForTimeout(900)
      }
      /** Middles of the handles: start, end, side. */
      const handles = () => page.evaluate(() =>
        [...document.querySelectorAll('.fixed.z-\\[55\\] > div')].map((e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })) as Promise<Pos[]>
      /** Brightness of the picture 16 px either side of a handle, seen from the start point. */
      const edge = async (from: Pos, to: Pos) => {
        const len = Math.hypot(to.x - from.x, to.y - from.y)
        const ux = (to.x - from.x) / len, uy = (to.y - from.y) / len
        // 5 px to the side, clear of the line drawn between the points.
        const at = (d: number) => ({ x: to.x + ux * d - uy * 5, y: to.y + uy * d + ux * 5 })
        const read = async (p: Pos) => {
          const png = (await page.screenshot({ clip: { x: Math.round(p.x), y: Math.round(p.y), width: 1, height: 1 } })).toString('base64')
          return page.evaluate(async (b64) => {
            const im = new Image(); im.src = `data:image/png;base64,${b64}`; await im.decode()
            const c = document.createElement('canvas'); c.width = c.height = 1
            const g = c.getContext('2d')!; g.drawImage(im, 0, 0); return g.getImageData(0, 0, 1, 1).data[0]
          }, png)
        }
        return [await read(at(-16)), await read(at(16))]
      }
      const agrees = async (what: string) => {
        const [start, end, side] = await handles()
        assert(start && end && side, `${what}: handles are missing`)
        for (const [name, h] of [['end', end], ['side', side]] as const) {
          const [inside, outside] = await edge(start, h)
          assert(inside < 40 && outside > 215, `${what}: at the ${name} handle the picture is ${inside} inside and ${outside} outside`)
        }
        return { start, end, side }
      }

      const MODES = {
        stretch: { drawMode: 'stretch', p0u: 0.5, p0v: 0.5, p1u: 0.75, p1v: 0.55, aspectUV: 0.6 },
        pinned: { drawMode: 'pinned', p0x: 20, p0y: 10, p1x: 130, p1y: 40, aspect: 0.6 },
      }
      for (const [mode, points] of Object.entries(MODES)) {
        const moved = { srt_scale: 1.3, srt_rotate: 50, srt_translateX: 30, srt_translateY: 60 }
        test(`${mode}, pixel ratio ${dpr}: the points lie on the gradient, with and without a Transform`, async () => {
          await show(points)
          const plain = await agrees('no Transform')
          await show({ ...points, ...moved })
          const after = await agrees('with a Transform')
          if (SHOTS) await page.screenshot({ path: `${SHOTS}/gradient-${mode}-${dpr}.png` })
          const angle = (a: Pos, b: Pos) => (Math.atan2(a.y - b.y, b.x - a.x) * 180) / Math.PI
          assertClose(angle(after.start, after.end) - angle(plain.start, plain.end), 50, 0.5, 'turn on screen')
          const len = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y)
          assertClose(len(after.start, after.end) / len(plain.start, plain.end), 1.3, 0.01, 'scale on screen')
        })
        test(`${mode}, pixel ratio ${dpr}: a transformed point goes where it is dragged, and the gradient with it`, async () => {
          await show({ ...points, ...moved })
          const { start, end, side } = await agrees('before')
          const to = { x: end.x + 27, y: end.y + 35 }
          await page.mouse.move(end.x, end.y); await page.mouse.down()
          await page.mouse.move(to.x - 5, to.y, { steps: 4 }); await page.mouse.move(to.x, to.y); await page.mouse.up()
          await page.waitForTimeout(250)
          const now = await agrees('after dragging the end')
          assert(Math.hypot(now.end.x - to.x, now.end.y - to.y) < 1, `the end is at ${now.end.x},${now.end.y}, dropped at ${to.x},${to.y}`)
          assert(Math.hypot(now.start.x - start.x, now.start.y - start.y) < 1, 'the start moved too')
          // The side handle slides along its own axis: pull it a fifth further out.
          const out = { x: now.side.x + (now.side.x - now.start.x) * 0.2, y: now.side.y + (now.side.y - now.start.y) * 0.2 }
          await page.mouse.move(now.side.x, now.side.y); await page.mouse.down(); await page.mouse.move(out.x, out.y, { steps: 4 }); await page.mouse.up()
          await page.waitForTimeout(250)
          const last = await agrees('after dragging the side')
          assert(Math.hypot(last.side.x - out.x, last.side.y - out.y) < 1.5, 'the side handle is not where it was dropped')
          assert(Math.hypot(last.side.x - side.x, last.side.y - side.y) > 5, 'the side handle did not move')
        })
      }
      test(`pixel ratio ${dpr}: a new Output anchor leaves a transformed Pinned gradient where it is`, async () => {
        await show({ ...MODES.pinned, srt_scale: 1.3, srt_rotate: 50 })
        const before = await agrees('before')
        await page.evaluate(() => (window as Any).__sombra.stores.graph.getState().setOutputAnchor((window as Any).__ids.o, 'tl'))
        await page.waitForTimeout(700)
        const after = await agrees('after')
        for (const k of ['start', 'end', 'side'] as const) assert(Math.hypot(after[k].x - before[k].x, after[k].y - before[k].y) < 1, `${k} moved from ${JSON.stringify(before[k])} to ${JSON.stringify(after[k])}`)
      })
      test(`pixel ratio ${dpr}: with the transform handles on, the start point can still be grabbed`, async () => {
        await show(MODES.stretch)
        await page.evaluate(() => (window as Any).__sombra.stores.settings.setState({ gizmoView: 'world' }))
        await page.waitForTimeout(200)
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/gradient-handles-${dpr}.png` })
        const [start] = await handles()
        assert(await page.locator('.fixed.z-\\[56\\]').count() === 1, 'the transform handles are not shown')
        const top = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.fixed.z-\\[55\\]'), start)
        assert(top, 'something covers the start point')
      })
    }
    await run('gradient-transform-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
