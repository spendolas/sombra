/**
 * Shape's outline, handles and own drawing (SVG), in the LIVE editor on both backends.
 *
 *  - The outline drawn over the canvas lies on the edge of the rendered shape: just
 *    inside it the picture is white, just outside black, whatever the Transform.
 *  - Every handle goes where it is dragged, and changes only its own settings.
 *  - A handle whose setting is wired is not shown.
 *  - A circle uploaded as an SVG gives the same Mask and Distance as the built-in
 *    circle over the whole canvas, also far outside the stored distance picture.
 *  - An L from an SVG has the right Distance everywhere, worked out here from its corners.
 *  - The file picker, a bad file, reload, and an embed of a custom shape.
 *
 * Run: npm run verify:shape-ui   (needs Chrome; SHAPE_SHOTS=<dir> keeps screenshots)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser, type Page } from 'playwright-core'
import { resolve } from 'node:path'
import { test as addTest, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.SHAPE_SHOTS
/** SHAPE_ONLY=<pattern> runs the tests whose name matches. */
const ONLY = new RegExp(process.env.SHAPE_ONLY ?? '')
const test = (name: string, body: () => Promise<void>) => { if (ONLY.test(name)) addTest(name, body) }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
type Pos = { x: number; y: number }

const svg = (body: string, box = '0 0 100 100') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">${body}</svg>`
// Off-centre in its frame, coloured, with a hole and a stroke: all of it must not matter.
const CIRCLE = svg('<circle cx="30" cy="40" r="20" fill="#c33"/>')
// An L: wider at the bottom, so upside down or mirrored shows.
const ELL = svg('<path d="M10 10h20v60h50v20H10z" fill="blue"/>')
const MOVED = { srt_scale: 1.2, srt_rotate: 35, srt_translateX: 25, srt_translateY: -15 }

const SHAPES: Record<string, Record<string, unknown>> = {
  circle: { shape: 'circle', size: 200 },
  box: { shape: 'box', width: 260, height: 140, roundness: 0.5 },
  polygon: { shape: 'polygon', size: 220, sides: 5, roundness: 0.3 },
  star: { shape: 'star', size: 260, points: 5, inner: 0.5, roundness: 0.2 },
  ring: { shape: 'ring', size: 240, thickness: 50 },
}
/** Which settings each handle may change. */
const HANDLES: Record<string, Record<string, string[]>> = {
  circle: { Size: ['size'] },
  box: { Width: ['width'], Height: ['height'], 'Width and Height': ['width', 'height'], Roundness: ['roundness'] },
  polygon: { Size: ['size'], Roundness: ['roundness'] },
  star: { Size: ['size'], Roundness: ['roundness'], 'Inner Size': ['inner'] },
  ring: { Size: ['size'], Thickness: ['thickness'] },
}

/** Brightness of the picture (0..255) at page positions, without the overlays. */
async function brightness(page: Page, at: Pos[]): Promise<number[]> {
  const hide = await page.addStyleTag({ content: '.fixed.z-\\[55\\],.fixed.z-\\[56\\]{display:none!important}' })
  const png = (await page.screenshot()).toString('base64')
  await hide.evaluate((e) => (e as Element).remove())
  return page.evaluate(async ([b64, pts]) => {
    const im = new Image(); im.src = `data:image/png;base64,${b64}`; await im.decode()
    const c = document.createElement('canvas'); c.width = im.width; c.height = im.height
    const g = c.getContext('2d')!; g.drawImage(im, 0, 0)
    const all = g.getImageData(0, 0, c.width, c.height).data, k = im.width / innerWidth
    return (pts as Pos[]).map((p) => all[(Math.floor(p.y * k) * im.width + Math.floor(p.x * k)) * 4])
  }, [png, at] as const)
}

async function main() {
  let server: ViteDevServer | undefined
  let browser: Browser | undefined
  try {
    server = await createServer({ configFile: resolve(ROOT, 'vite.config.ts'), root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (!url) throw new Error('vite gave no local URL')
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] })

    // SHAPE_BACKEND=webgpu|webgl2 runs one half, so the two can run side by side.
    const only = process.env.SHAPE_BACKEND
    for (const [backend, dpr] of [['webgpu', 2], ['webgl2', 1]] as const) {
      if (only && only !== backend) continue
      const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: dpr })
      const errors: string[] = []
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
      await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' })
      const open = async () => {
        await page.goto(backend === 'webgl2' ? `${url}?backend=webgl2` : url)
        await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
      }
      await open()

      const show = async (params: Record<string, unknown>, output = 'mask') => {
        await page.evaluate(([extra, out]) => {
          const s = (window as Any).__sombra
          s.clearGraph()
          s.stores.settings.setState({ gizmoView: 'off' })
          const n = s.createNode('shape', { x: 0, y: 0 }, extra)
          const o = s.createNode('fragment_output', { x: 300, y: 0 })
          s.connect(n, o, out, 'color')
          const store = s.stores.graph
          store.setState({ nodes: store.getState().nodes.map((m: Any) => ({ ...m, selected: m.id === n })) })
          ;(window as Any).__shape = n
        }, [params, output] as const)
        await page.waitForTimeout(params.svg ? 1600 : 900)
      }
      const params = () => page.evaluate(() =>
        (window as Any).__sombra.stores.graph.getState().nodes.find((n: Any) => n.id === (window as Any).__shape).data.params) as Promise<Record<string, unknown>>
      const handles = () => page.evaluate(() => Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>('.fixed.z-\\[55\\] > div')].map((e) => {
          const r = e.getBoundingClientRect()
          return [e.title, { x: r.x + r.width / 2, y: r.y + r.height / 2 }]
        }))) as Promise<Record<string, Pos>>
      /** Points 4 px inside and outside the drawn outline, all the way round each of its loops. */
      const outline = () => page.evaluate(() => {
        const path = document.querySelector<SVGPathElement>('.fixed.z-\\[55\\] path')
        if (!path) return null
        const m = path.getScreenCTM()!
        const pairs: Array<{ a: { x: number; y: number }; b: { x: number; y: number } }> = []
        const loops = path.getAttribute('d')!.split('Z').filter(Boolean)
        for (const d of loops) {
          const p = path.cloneNode() as SVGPathElement
          p.setAttribute('d', `${d}Z`)
          path.parentElement!.appendChild(p)
          const len = p.getTotalLength()
          for (let i = 0; i < 60; i++) {
            const s = ((i + 0.37) / 60) * len
            const at = (v: number) => p.getPointAtLength((v + len) % len).matrixTransform(m)
            const c = at(s), u = at(s - 3), w = at(s + 3)
            const tx = w.x - u.x, ty = w.y - u.y, l = Math.hypot(tx, ty)
            // Not across a corner, where "4 px to the side" means little.
            if (l < 5.5) continue
            pairs.push({ a: { x: c.x - (ty / l) * 4, y: c.y + (tx / l) * 4 }, b: { x: c.x + (ty / l) * 4, y: c.y - (tx / l) * 4 } })
          }
          p.remove()
        }
        return { pairs, loops: loops.length }
      })
      const outlineFits = async (what: string, loops = 1) => {
        const o = await outline()
        assert(o, `${what}: no outline`)
        assert(o.loops === loops && o.pairs.length >= 40 * loops, `${what}: ${o.loops} loops, ${o.pairs.length} places to look`)
        const v = await brightness(page, o.pairs.flatMap((p) => [p.a, p.b]))
        const wrong = o.pairs.filter((_, i) => Math.abs(v[i * 2] - v[i * 2 + 1]) < 200)
        assert(wrong.length === 0, `${what}: ${wrong.length} of ${o.pairs.length} places on the outline are not an edge in the picture`)
      }

      for (const [name, base] of Object.entries(SHAPES)) {
        test(`${backend}: the ${name} outline lies on its edge, with and without a Transform`, async () => {
          await show(base)
          await outlineFits('no Transform', name === 'ring' ? 2 : 1)
          await show({ ...base, ...MOVED })
          await outlineFits('with a Transform', name === 'ring' ? 2 : 1)
          if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${backend}.png` })
        })
        test(`${backend}: every ${name} handle goes where it is dragged`, async () => {
          for (const [title, own] of Object.entries(HANDLES[name])) {
            await show({ ...base, ...MOVED })
            const before = await params()
            const all = await handles()
            assert(Object.keys(all).sort().join() === Object.keys(HANDLES[name]).sort().join(), `handles are ${Object.keys(all).join()}`)
            const from = all[title]
            // 20 px towards the middle of the shape, which every handle can follow.
            const ring = Object.values(all)
            const mid = await page.evaluate(() => {
              const m = document.querySelector<SVGPathElement>('.fixed.z-\\[55\\] path')!.getScreenCTM()!
              return { x: m.e, y: m.f }
            })
            assert(ring.length > 0, 'no handles')
            const l = Math.hypot(mid.x - from.x, mid.y - from.y)
            const k = title === 'Width and Height' ? 1.15 : 1 - 20 / l
            const to = { x: mid.x + (from.x - mid.x) * k, y: mid.y + (from.y - mid.y) * k }
            await page.mouse.move(from.x, from.y); await page.mouse.down()
            await page.mouse.move(to.x + 4, to.y, { steps: 4 }); await page.mouse.move(to.x, to.y); await page.mouse.up()
            await page.waitForTimeout(250)
            const after = await params()
            const changed = Object.keys(after).filter((id) => after[id] !== before[id]).sort()
            assert(changed.join() === [...own].sort().join(), `${title} changed ${changed.join() || 'nothing'}`)
            const now = (await handles())[title]
            // Box's Roundness slides along 45 degrees, so it only comes as near as that line does.
            const slack = name === 'box' && title === 'Roundness' ? 12 : 2.5
            assert(Math.hypot(now.x - to.x, now.y - to.y) < slack, `${title} is ${Math.hypot(now.x - to.x, now.y - to.y).toFixed(1)} px from where it was dropped`)
            await outlineFits(`after dragging ${title}`, name === 'ring' ? 2 : 1)
          }
        })
      }

      test(`${backend}: a wired setting has no handle, and wired Coords have none at all`, async () => {
        await show(SHAPES.star)
        await page.evaluate(() => {
          const s = (window as Any).__sombra
          const t = s.createNode('float_constant', { x: -300, y: 0 }, { value: 200 })
          s.connect(t, (window as Any).__shape, 'value', 'size')
        })
        await page.waitForTimeout(500)
        assert(Object.keys(await handles()).length === 0 && !(await outline()), 'handles are shown for a wired Size')
        await show(SHAPES.box)
        assert(Object.keys(await handles()).length === 4, 'control: the box has its handles')
        await page.evaluate(() => {
          const s = (window as Any).__sombra
          const t = s.createNode('tile', { x: -300, y: 0 })
          s.connect(t, (window as Any).__shape, 'uv', 'coords')
        })
        await page.waitForTimeout(500)
        const wired = await page.evaluate(() => (window as Any).__sombra.stores.graph.getState().edges.some((e: Any) => e.targetHandle === 'coords'))
        assert(wired, 'the Coords wire was not made')
        assert(Object.keys(await handles()).length === 0, 'handles are shown while Coords is wired')
      })

      test(`${backend}: a circle from an SVG equals the built-in circle, Mask and Distance, everywhere`, async () => {
        const grid: Pos[] = []
        const box = await page.evaluate(() => {
          const r = [...document.querySelectorAll('canvas')].map((c) => c.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0]
          return { x: r.x, y: r.y, w: r.width, h: r.height }
        })
        for (let i = 0; i < 40; i++) for (let j = 0; j < 30; j++) grid.push({ x: box.x + ((i + 0.5) / 40) * box.w, y: box.y + ((j + 0.5) / 30) * box.h })
        for (const output of ['mask', 'distance']) {
          for (const size of [120, 300]) {
            await show({ shape: 'circle', size, softness: 30, ...MOVED }, output)
            const want = await brightness(page, grid)
            await show({ shape: 'custom', svg: CIRCLE, svgAspect: 1, size, softness: 30, ...MOVED }, output)
            const got = await brightness(page, grid)
            const worst = Math.max(...want.map((v, i) => Math.abs(v - got[i])))
            assert(new Set(want).size > 10, `${output}: control, the circle shows only ${new Set(want).size} brightnesses`)
            // At this softness 1 px of edge is about 13 of 255: under half a pixel apart.
            assert(worst <= 5, `${output} at size ${size}: differs by up to ${worst} of 255`)
          }
        }
      })
      test(`${backend}: see-through colours and an outer glow of a drawing are right everywhere`, async () => {
        const L = [[10, 10], [30, 10], [30, 70], [80, 70], [80, 90], [10, 90]].map(([a, b]) => [(a - 45) / 80, (b - 50) / 80])
        const exact = (a: number, b: number) => {
          let d = Infinity, inside = false
          L.forEach(([x1, y1], i) => {
            const [x2, y2] = L[(i + 1) % L.length]
            const k = Math.min(1, Math.max(0, ((a - x1) * (x2 - x1) + (b - y1) * (y2 - y1)) / ((x2 - x1) ** 2 + (y2 - y1) ** 2)))
            d = Math.min(d, Math.hypot(a - x1 - k * (x2 - x1), b - y1 - k * (y2 - y1)))
            if (y1 > b !== y2 > b && a < ((x2 - x1) * (b - y1)) / (y2 - y1) + x1) inside = !inside
          })
          return inside ? -d : d
        }
        // Two overlapping see-through halves, so an edge between them would show as well.
        const faint = svg('<path d="M10 10h20v60h50v20H10z" opacity=".4"/><path d="M10 40h20v50H10z" fill="#fff" opacity=".7"/>')
        for (const [size, drawing] of [[60, ELL], [240, faint]] as const) {
          await show({ shape: 'custom', svg: drawing, svgAspect: 70 / 80, size, ...MOVED }, 'distance')
          const spots = await page.evaluate((s) => {
            const r = [...document.querySelectorAll('canvas')].map((c) => c.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0]
            const m = document.querySelector<SVGPathElement>('.fixed.z-\\[55\\] path')!.getScreenCTM()!.inverse()
            return Array.from({ length: 2400 }, (_, i) => {
              // Middle of a screen pixel, clear of the preview's buttons.
              const x = Math.floor(r.x + ((i % 40) + 0.5) / 40 * r.width) + 0.5, y = Math.floor(r.y + 70 + (Math.floor(i / 40) + 0.5) / 60 * (r.height - 80)) + 0.5
              const q = new DOMPoint(x, y).matrixTransform(m)
              return { x, y, a: q.x / s, b: q.y / s }
            })
          }, size)
          const got = await brightness(page, spots)
          if (SHOTS) await page.screenshot({ path: `${SHOTS}/distance-${size}-${backend}.png` })
          let worst = 0, seen = 0, where = ''
          spots.forEach((s, i) => {
            const want = Math.min(255, Math.max(0, (exact(s.a, s.b) * size / 512) * 255))
            if (want > 0 && want < 255) seen++
            if (Math.abs(want - got[i]) > worst) { worst = Math.abs(want - got[i]); where = `at ${s.x},${s.y}: ${got[i]}, not ${want.toFixed(1)}` }
          })
          assert(seen > 1200, `control: only ${seen} places are outside the drawing`)
          // 1 of 255 is 2 px. Far out from a small drawing the wide map is allowed 1.5% of the distance.
          assert(worst <= 4, `size ${size}: off by up to ${worst.toFixed(1)} of 255 (${where})`)
        }
      })
      test(`${backend}: a drawing stands upright, unmirrored, and its Size handle works`, async () => {
        await show({ shape: 'custom', svg: ELL, svgAspect: 70 / 80, size: 240 })
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/custom-${backend}.png` })
        const h = (await handles()).Size
        const c = await page.evaluate(() => { const m = document.querySelector<SVGPathElement>('.fixed.z-\\[55\\] path')!.getScreenCTM()!; return { x: m.e, y: m.f } })
        const w = h.x - c.x, t = h.y - c.y
        const at = (fx: number, fy: number) => ({ x: c.x + w * fx, y: c.y + t * fy })
        const v = await brightness(page, [at(-0.9, -0.9), at(-0.9, 0.9), at(0.9, 0.9), at(0.9, -0.9), at(1.05, 0.9), at(0.9, 1.05), at(0.97, 0.97)])
        assert(v[0] > 250 && v[1] > 250 && v[2] > 250 && v[3] < 5 && v[4] < 5 && v[5] < 5 && v[6] > 250, `corners tl,bl,br,tr,past,past,edge = ${v.join()}`)
        const to = { x: c.x + w * 1.3, y: c.y + t * 1.3 }
        await page.mouse.move(h.x, h.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up()
        await page.waitForTimeout(250)
        assert(Math.abs((await params()).size as number - 312) <= 2, `size is ${(await params()).size}`)
      })
      test(`${backend}: pick a file, refuse a bad one, survive a reload, clear`, async () => {
        await show({ shape: 'custom' })
        const input = page.locator('input[accept*=".svg"]').last()
        const lit = async () => (await brightness(page, await page.evaluate(() => {
          const r = [...document.querySelectorAll('canvas')].map((c) => c.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0]
          return Array.from({ length: 400 }, (_, i) => ({ x: r.x + r.width * (0.2 + 0.6 * ((i % 20) / 20)), y: r.y + r.height * (0.2 + 0.6 * (Math.floor(i / 20) / 20)) }))
        }))).filter((b) => b > 200).length
        assert(await lit() === 0, 'an empty Custom shape draws something')
        await input.setInputFiles({ name: 'broken.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg><p') })
        await page.getByRole('alert').filter({ hasText: 'not a readable SVG' }).waitFor({ timeout: 5000 })
        await input.setInputFiles({ name: 'empty.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg('')) })
        await page.getByRole('alert').filter({ hasText: 'draws nothing visible' }).waitFor({ timeout: 5000 })
        assert(!(await params()).svg, 'a bad file was stored')
        await input.setInputFiles({ name: 'ell.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(ELL) })
        await page.getByText('ell.svg').waitFor({ timeout: 5000 })
        await page.waitForTimeout(1200)
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/picker-${backend}.png` })
        const before = await lit()
        assert(before > 10, 'the uploaded drawing is not shown')
        assert(Math.abs(((await params()).svgAspect as number) - 70 / 80) < 0.01, `aspect ${(await params()).svgAspect}`)
        await open()
        await page.waitForTimeout(2000)
        const after = await lit()
        assert(Math.abs(after - before) <= 2, `after a reload ${after} of 400 places are lit, before ${before}`)
      })
      test(`${backend}: an embed carries the drawing, and there are no console errors`, async () => {
        await show({ shape: 'custom', svg: ELL, svgAspect: 70 / 80, size: 240 })
        const r = await page.evaluate(async () => {
          const at = (p: string) => import(/* @vite-ignore */ p)
          const { textureUrls } = await at('/src/utils/node-textures.ts')
          const { publishScene } = await at('/src/embed/publish.ts')
          const { nodes, edges } = (window as Any).__sombra.stores.graph.getState()
          let refused = false
          try { publishScene(nodes, edges) } catch { refused = true }
          const pictures = await textureUrls(nodes)
          return { refused, pictures: pictures.size, kb: [...pictures.values()].map((u) => (u as string).length / 1024), file: publishScene(nodes, edges, undefined, pictures).fileBytes / 1024 }
        })
        console.log(`    embed file ${r.file.toFixed(0)} KB, distance picture ${r.kb.map((k) => k.toFixed(0)).join()} KB`)
        assert(r.refused && r.pictures === 1, JSON.stringify(r))
        assert(r.file > r.kb[0] / 2, 'the picture is not in the embed')
        assert(errors.length === 0, errors.slice(0, 3).join(' | '))
      })
    }
    await run('shape-ui')
  } finally {
    // Closing sometimes hangs after everything has run, so it gets three seconds.
    await Promise.race([Promise.all([browser?.close(), server?.close()]), new Promise((r) => setTimeout(r, 3000))])
  }
}

main().then(() => process.exit(process.exitCode ?? 0), (e) => { console.error(e); process.exit(1) })
