/**
 * Making your own nodes in the LIVE editor: real mouse and keyboard in headless Chrome.
 *
 * Fold, name, open, pin, one slider for two settings, copies with their own
 * values, Make separate, My nodes and Update, unpack, undo, reload. The picture
 * is compared as pixels: folding, opening and unpacking must not change it, and
 * an outside slider must.
 *
 * BACKEND=webgpu runs it on WebGPU, which needs a real GPU.
 * Screenshots: MADE_SHOTS=<dir> npm run verify:made-nodes-ui
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.MADE_SHOTS
const BACKEND = process.env.BACKEND ?? 'webgl2'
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
    page.setDefaultTimeout(5000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const ready = async () => {
      await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
      await page.waitForTimeout(1500)
    }
    await page.goto(BACKEND === 'webgl2' ? `${url}?backend=webgl2` : url)
    await ready()
    // A coloured gradient pushed about by a noise, then pixelated: every pixel is still.
    const ids = await page.evaluate(() => {
      const s = (window as Any).__sombra
      s.clearGraph()
      const grad = s.createNode('gradient', { x: 0, y: -160 })
      const noise = s.createNode('noise', { x: 0, y: 420 })
      const push = s.createNode('displace', { x: 300, y: 0 })
      const pix = s.createNode('pixelate', { x: 560, y: 0 })
      const out = s.createNode('fragment_output', { x: 860, y: 0 })
      s.connect(grad, push, 'color', 'source')
      s.connect(noise, push, 'value', 'map')
      s.connect(push, pix, 'color', 'source')
      s.connect(pix, out, 'color', 'color')
      return { grad, noise, push, pix, out }
    })
    await page.reload() // re-frames the whole graph
    await ready()
    errors.length = 0 // the reload tears down a live WebGPU device mid-compile

    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
    const handle = (id: string, port: string) => node(id).locator(`.react-flow__handle[data-handleid="${port}"]`)
    const pill = page.locator('[data-slot="selection-pill"]')
    const settle = async () => {
      await page.waitForTimeout(450)
      // A level that is still opening or closing is drawn twice.
      await page.waitForFunction(() => !document.querySelector('[data-slot="made-still"]'))
    }
    const press = async (key: string) => { await page.keyboard.press(key); await settle() }
    const shot = async (name: string) => { if (SHOTS) await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }) }
    const state = () => page.evaluate(() => {
      const s = (window as Any).__sombra.stores.graph.getState()
      return {
        nodes: s.nodes.map((n: Any) => ({ id: n.id, type: n.data.type, params: n.data.params, sel: !!n.selected })),
        edges: s.edges.map((e: Any) => `${e.source}.${e.sourceHandle}>${e.target}.${e.targetHandle}`),
        path: s.path as string[], made: s.made as Record<string, Any>, past: s._past.length as number,
      }
    })
    const madeNodes = async () => (await state()).nodes.filter((n: Any) => n.type.startsWith('made:'))
    /** The live picture, as the screen shows it. */
    const picture = async () => {
      await page.waitForTimeout(700)
      const box = await page.evaluate(() => {
        const c = [...document.querySelectorAll('canvas')].map((el) => el.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0]
        return { x: c.x, y: c.y, width: c.width, height: c.height }
      })
      await page.mouse.move(1000, 940)
      return (await page.screenshot({ clip: { x: box.x + 10, y: box.y + 100, width: box.width - 20, height: box.height - 110 } })).toString('base64')
    }
    const select = async (...pick: string[]) => {
      await page.evaluate((pick) => {
        const g = (window as Any).__sombra.stores.graph.getState()
        g.setNodes(g.nodes.map((n: Any) => ({ ...n, selected: pick.includes(n.id) })))
      }, pick)
      await settle()
    }
    const centre = async (l: ReturnType<typeof handle>) => {
      const b = await l.boundingBox()
      if (!b) throw new Error('not on screen')
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    }
    const wire = async (from: ReturnType<typeof handle>, to: ReturnType<typeof handle>) => {
      const a = await centre(from), b = await centre(to)
      await page.mouse.move(a.x, a.y)
      await page.mouse.down()
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 })
      await page.mouse.move(b.x, b.y, { steps: 5 })
      await page.mouse.up()
      await settle()
    }
    const rename = async (name: string) => { await page.keyboard.type(name); await press('Enter') }

    let loose = ''
    let first = ''

    test(`the picture comes from ${BACKEND}`, async () => {
      const backend = await page.evaluate(() => (window as Any).__sombra.renderer.backend)
      assert(backend === BACKEND, `it comes from ${backend}`)
      loose = await picture()
    })

    test('the button above a selection makes one node, named on the spot, with the same picture', async () => {
      await select(ids.noise, ids.push, ids.pix)
      await shot('1-selection')
      await pill.getByText('Make node').click()
      await settle()
      await rename('Melt')
      const s = await state()
      const made = await madeNodes()
      assert(made.length === 1 && s.nodes.length === 3, `${s.nodes.length} nodes on the canvas, ${made.length} made`)
      first = made[0].id
      assert(Object.values(s.made)[0].name === 'Melt', `it is called ${Object.values(s.made)[0].name}`)
      assert(await node(first).locator('[data-slot="node-title-name"]').textContent() === 'Melt', 'the title does not show the name')
      assert(s.edges.length === 2, `wires: ${s.edges}`)
      assert(await picture() === loose, 'the picture changed')
    })

    test('its thumbnail is the thumbnail of what comes out of it', async () => {
      const shown = await page.evaluate((id) => {
        const c = document.querySelector<HTMLCanvasElement>(`.react-flow__node[data-id="${id}"] canvas`)
        if (!c) return 0
        const t = document.createElement('canvas'); t.width = t.height = 32
        const x = t.getContext('2d')!; x.drawImage(c, 0, 0, 32, 32)
        return new Set(x.getImageData(0, 0, 32, 32).data.filter((_, i) => i % 4 === 0)).size
      }, first)
      assert(shown > 3, `it has ${shown} different greys`)
    })

    test('the selection ring is drawn over the stacked cards', async () => {
      await select(first)
      const order = await node(first).evaluate((el) => {
        const stack = el.querySelector('[data-slot="made-stack"]')!
        const card = el.querySelector('header')!.parentElement!
        const r = card.getBoundingClientRect()
        const edge = document.elementsFromPoint(r.x + r.width / 2, r.bottom - 1)
        return { after: !!(stack.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING), stackZ: getComputedStyle(stack).zIndex, top: card.contains(edge[0]), below: stack.lastElementChild!.getBoundingClientRect().bottom > r.bottom }
      })
      assert(order.after && order.stackZ === 'auto' && order.top && order.below, JSON.stringify(order))
      await shot('2-made')
    })

    test('double-click on its picture opens it; the main picture stays', async () => {
      await select()
      await node(first).locator('canvas').first().dblclick()
      await settle()
      const s = await state()
      assert(s.path.length === 1, 'it did not open')
      assert(s.nodes.length === 5, `${s.nodes.length} nodes inside`)
      assert(await page.locator('[data-slot="made-frame"]').count() === 1, 'no frame')
      const card = (await page.locator('[data-slot~="made-card"]').boundingBox())!
      const room = (await page.locator('[data-slot~="made-card"]').locator('..').boundingBox())!
      assert(Math.abs(card.x - room.x - 16) < 0.5 && Math.abs(room.height - card.height - 32) < 0.5, 'the canvas does not float 16 px in')
      for (const b of await page.locator('.react-flow__node').evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom } }))) {
        assert(b.l >= card.x && b.t >= card.y && b.r <= card.x + card.width && b.b <= card.y + card.height, `a node is outside the card: ${JSON.stringify(b)}`)
      }
      assert((await page.locator('[data-slot="made-breadcrumb"]').textContent())!.includes('Melt'), 'no breadcrumb')
      assert(await picture() === loose, 'the picture changed')
    })

    const pin = (id: string, label: string) => node(id).locator(`[data-slot="pin"][aria-label="Show ${label} outside"]`)
    const inputs = () => page.locator('.react-flow__node', { has: page.locator('[data-slot="made-end"]') }).first()

    test('a pin puts a slider outside, and a wire from Inputs is the same thing', async () => {
      await pin(ids.pix, 'Pixel Size').click()
      await pin(ids.push, 'Strength X').click()
      await settle()
      const def = () => state().then((s) => Object.values(s.made)[0])
      const strength = (await def()).inputs.find((i: Any) => i.label === 'Strength X')
      assert(!!strength && (await def()).inputs.length === 3, JSON.stringify((await def()).inputs.map((i: Any) => i.label)))
      await wire(inputs().locator(`.react-flow__handle[data-handleid="${strength.id}"]`), handle(ids.push, 'strengthY'))
      assert(await pin(ids.push, 'Strength Y').getAttribute('aria-pressed') === 'true', 'the wired slider does not show as pinned')
      assert((await def()).inputs.length === 3, 'the second slider got an input of its own')
      assert(await picture() === loose, 'pinning changed the picture')
      await shot('3-inside')
    })

    test('dragging from the empty circle adds an input, and it can be renamed and removed', async () => {
      await wire(inputs().locator('.react-flow__handle[data-handleid="new_port"]'), handle(ids.pix, 'field'))
      const row = inputs().locator('[data-slot="made-end"]', { hasText: 'Field' })
      assert(await row.count() === 1, 'no Field row on Inputs')
      await row.locator('[data-slot="made-end-label"]').dblclick()
      await rename('Where')
      const labels = async () => Object.values((await state()).made)[0].inputs.map((i: Any) => i.label).join()
      assert((await labels()).includes('Where'), await labels())
      await inputs().locator('[data-slot="made-end"]', { hasText: 'Where' }).hover()
      await inputs().getByLabel('Remove Where').click()
      await settle()
      assert(!(await labels()).includes('Where'), 'it is still there')
      assert(!(await state()).edges.some((e: string) => e.endsWith(`${ids.pix}.field`)), 'its wire is still there')
    })

    test('an input can be renamed on Inputs when it is a slider, without resetting it', async () => {
      const row = inputs().locator('[data-slot="made-end"]', { hasText: 'Strength X' })
      await row.getByText('Strength X').dblclick()
      await rename('Melt')
      assert(Object.values((await state()).made)[0].inputs.some((i: Any) => i.label === 'Melt'), 'not renamed')
    })

    test('Escape closes an open menu first, then goes back out', async () => {
      await node(ids.push).getByRole('combobox').first().click()
      await settle()
      assert(await page.locator('[role="listbox"]').count() === 1, 'the menu did not open')
      await press('Escape')
      assert((await state()).path.length === 1, 'Escape left the node with a menu open')
      await press('Escape')
      assert((await state()).path.length === 0, 'Escape did not go back')
      assert(await page.locator('[data-slot~="made-card"]').count() === 0, 'the canvas still floats')
      await shot('4-outside')
    })

    for (const mode of ['docked', 'background']) test(`opening grows out of the node and closing goes back to it, with nothing out of place (${mode})`, async () => {
      await page.evaluate((m) => (window as Any).__sombra.stores.settings.getState().setPreviewMode(m), mode)
      await settle()
      await press('Shift+Digit1')
      /** What every frame showed, read after it was painted. */
      const watch = (act: 'open' | 'close') => page.evaluate(async ([id, act]) => {
        const graph = (window as Any).__sombra.stores.graph.getState()
        const plane = document.querySelector('.react-flow__viewport') as HTMLElement
        const live = document.querySelector('[data-slot~="canvas-live"]') as HTMLElement
        const box = (el: Element | null) => { const r = el?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height] : null }
        const from = box(document.querySelector(`.react-flow__node[data-id="${id}"] header`)?.parentElement ?? live)!
        const sizes = () => [...document.querySelectorAll('canvas')].filter((c) => !c.closest('.react-flow, [data-slot="made-edge"]')).map((c) => `${c.width}x${c.height}`).join()
        const shown = new Set<string>(), picture = new Set([sizes()]), edges: number[][] = []
        let blank = 0
        if (act === 'open') graph.openNode(id); else graph.closeTo(0)
        const end = performance.now() + 1500
        while (performance.now() < end) {
          await new Promise((next) => requestAnimationFrame(() => setTimeout(next)))
          const visible = live.style.opacity !== '0'
          if (visible) shown.add(plane.style.transform)
          else if (!document.querySelector('[data-slot="made-still"]')) blank++
          picture.add(sizes())
          const edge = box(document.querySelector('[data-slot="made-edge"]'))
          if (edge) edges.push(edge)
        }
        const to = box(document.querySelector(`.react-flow__node[data-id="${id}"] header`)?.parentElement ?? live)!
        return { from, to, shown: [...shown], picture: [...picture], edges, blank, left: document.querySelectorAll('[data-slot="made-still"], [data-slot="made-edge"]').length }
      }, [first, act] as const)
      const before = await page.evaluate(() => (document.querySelector('.react-flow__viewport') as HTMLElement).style.transform)
      for (const act of ['open', 'close'] as const) {
        const r = await watch(act)
        assert(r.edges.length >= 4, `${act}: only ${r.edges.length} frames of movement`)
        const widths = r.edges.map((e) => e[2])
        assert(widths.every((w, i) => i === 0 || (act === 'open' ? w >= widths[i - 1] - 0.5 : w <= widths[i - 1] + 0.5)), `${act}: it does not ${act === 'open' ? 'grow' : 'shrink'} steadily: ${widths.map(Math.round)}`)
        const [small, big] = act === 'open' ? [r.from, r.to] : [r.to, r.from]
        assert(r.edges.every((e) => e[0] >= big[0] - 1 && e[0] <= small[0] + 1 && e[2] >= small[2] - 1 && e[2] <= big[2] + 1), `${act}: it left the way between the node and the card`)
        assert(r.shown.length === 1, `${act}: the nodes were shown in ${r.shown.length} places: ${r.shown}`)
        assert(r.picture.length === 1, `${act}: the picture changed size: ${r.picture}`)
        assert(r.blank === 0 && r.left === 0, `${act}: ${r.blank} empty frames, ${r.left} leftovers`)
        if (act === 'close') assert(r.shown[0] === before, `back at ${r.shown[0]}, was ${before}`)
      }
      await page.evaluate(() => (window as Any).__sombra.stores.settings.getState().setPreviewMode('docked'))
      await settle()
    })

    /** Press the slider with this label at a fraction of its width, and drag a little. */
    const slide = async (id: string, label: string, to: number) => {
      const text = await node(id).getByText(label, { exact: true }).boundingBox()
      const card = await node(id).boundingBox()
      if (!text || !card) throw new Error(`no ${label} slider on ${id}`)
      const left = text.x, width = card.x + card.width - 2 * (left - card.x) - left + (left - card.x)
      const y = text.y + text.height + 5
      await page.mouse.move(left + width * (to - 0.1), y)
      await page.mouse.down()
      await page.mouse.move(left + width * to, y, { steps: 4 })
      await page.mouse.up()
      await settle()
    }

    let coarse = ''
    test('the outside slider changes the picture without a recompile, in one undo step', async () => {
      const shaderOf = () => page.evaluate(() => (window as Any).__sombra.getFragmentShader())
      const before = await shaderOf(), past = (await state()).past
      await slide(first, 'Pixel Size', 0.6)
      coarse = await picture()
      assert(coarse !== loose, 'the picture did not change')
      assert(await shaderOf() === before, 'the shader was compiled again')
      assert((await state()).past === past + 1, `${(await state()).past - past} undo steps`)
      await press(`${MOD}+z`)
      assert(await picture() === loose, 'undo did not bring the picture back')
      await press(`${MOD}+Shift+z`)
      assert(await picture() === coarse, 'redo did not')
    })

    let second = ''
    test('a copy has its own values but shares the insides', async () => {
      await select(first)
      await press(`${MOD}+d`)
      const all = await madeNodes()
      assert(all.length === 2, `${all.length} copies`)
      second = all.find((n: Any) => n.id !== first)!.id
      await page.evaluate((id) => {
        const g = (window as Any).__sombra.stores.graph.getState()
        g.setNodes(g.nodes.map((n: Any) => (n.id === id ? { ...n, position: { x: 560, y: 420 } } : n)))
      }, second)
      await settle()
      await slide(second, 'Pixel Size', 0.9)
      assert(await picture() === coarse, 'moving the copy’s slider changed the first one')
      const [a, b] = await madeNodes()
      assert(JSON.stringify(a.params) !== JSON.stringify(b.params), 'they have the same values')
      await select(second)
      await pill.getByText('Open', { exact: true }).click()
      await settle()
      await pin(ids.push, 'Edge').click()
      await settle()
      assert((await page.locator('[data-slot="made-breadcrumb"]').textContent())!.includes('2 copies change together'), 'it does not say there are two')
      await press('Escape')
      for (const id of [first, second]) assert(await node(id).getByText('Edge', { exact: true }).count() === 1, `${id} did not get the Edge menu`)
      assert(await picture() === coarse, 'the picture changed')
      await shot('5-copies')
    })

    test('Save to My nodes, change it, and the other copy offers Update', async () => {
      await select(second)
      await pill.getByText('Save to My nodes').click()
      await settle()
      assert(await pill.getByText('Saved in My nodes').count() === 1, 'it does not say it is saved')
      // Another shader: the saved node is there to drag in, and comes with the insides.
      const doc = await page.evaluate(() => (window as Any).__sombra.exportGraph())
      await page.evaluate(() => (window as Any).__sombra.clearGraph())
      await page.getByTitle('Toggle nodes panel').click()
      await settle()
      await shot('6-my-nodes')
      await page.locator('[data-slot="my-nodes"]').getByText('Melt').dragTo(page.locator('.react-flow__pane'), { targetPosition: { x: 420, y: 200 } })
      await settle()
      const placed = await madeNodes()
      assert(placed.length === 1, 'dragging it in did nothing')
      await select(placed[0].id)
      await pill.getByText('Open', { exact: true }).click()
      await settle()
      await page.locator('[data-slot="made-breadcrumb"]').getByText('Melt').dblclick()
      await rename('Melt 2')
      await page.getByText('Save changes to My nodes').click()
      await settle()
      // Back in the first shader, which still has the older one.
      await page.evaluate((d) => (window as Any).__sombra.importGraph(d), doc)
      await settle()
      await page.getByTitle('Toggle nodes panel').click()
      await settle()
      const update = page.locator('[data-slot="made-update"]')
      assert(await update.count() === 2, `${await update.count()} nodes offer Update`)
      assert(Object.values((await state()).made)[0].name === 'Melt', 'it updated by itself')
      await press('Shift+Digit1')
      await shot('7-update')
      await update.first().click()
      await settle()
      assert(Object.values((await state()).made)[0].name === 'Melt 2', 'Update did nothing')
      assert(await update.count() === 0, 'it still offers Update')
      assert(await picture() === coarse, 'Update changed the picture or the values')
    })

    test('Make separate gives one copy its own insides', async () => {
      await select(second)
      await pill.getByText('Make separate').click()
      await settle()
      assert(Object.keys((await state()).made).length === 2, 'there is still one')
      assert(await picture() === coarse, 'the picture changed')
      await page.keyboard.press('Backspace')
      await settle()
      assert(Object.keys((await state()).made).length === 1, 'the insides of the deleted one were kept')
    })

    test('a node made from a made node opens level by level', async () => {
      await select(first)
      await press(`${MOD}+g`)
      await press('Escape') // keep the name it offers
      const [outer] = await madeNodes()
      assert(Object.keys((await state()).made).length === 2, 'it is not nested')
      assert(await picture() === coarse, 'the picture changed')
      await node(outer.id).locator('[data-slot="made-open"]').click()
      await settle()
      const [inner] = await madeNodes()
      await node(inner.id).locator('[data-slot="made-open"]').click()
      await settle()
      assert((await state()).path.length === 2, `path ${(await state()).path}`)
      assert(await picture() === coarse, 'the picture changed inside')
      await shot('8-nested')
      await page.locator('[data-slot="made-breadcrumb"]').getByText('Shader').click()
      await settle()
      assert((await state()).path.length === 0, 'Shader did not go to the top')
      await select(outer.id)
      await press(`${MOD}+Shift+g`)
      assert((await madeNodes()).length === 1, 'unpacking the outer one did not leave the inner one')
      assert(await picture() === coarse, 'unpacking changed the picture')
    })

    test('a reload keeps it, and comes back to the main canvas', async () => {
      const [m] = await madeNodes()
      await node(m.id).locator('[data-slot="made-open"]').click()
      await settle()
      const had = errors.length
      await page.reload()
      await ready()
      errors.length = had
      assert((await state()).path.length === 0 && (await madeNodes()).length === 1, 'it did not come back')
      assert(await picture() === coarse, 'the picture changed')
    })

    test('Unpack brings the loose nodes back, with the values that were outside', async () => {
      const [m] = await madeNodes()
      await select(m.id)
      await pill.getByText('Unpack').click()
      await settle()
      const s = await state()
      assert((await madeNodes()).length === 0 && Object.keys(s.made).length === 0 && s.nodes.length === 5, `${s.nodes.length} nodes left`)
      assert(await picture() === coarse, 'the picture changed')
    })

    test('no page errors', () => assert(errors.length === 0, errors.join('\n')))

    await run(`made-nodes-ui (${BACKEND})`)
  } finally {
    await browser?.close()
    await server?.close()
  }
}

await main()
