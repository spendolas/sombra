/**
 * Opening an old graph offers to convert its FBM nodes, in the LIVE editor.
 *
 * Opens a real .sombra file through the toolbar and by dropping it on the canvas. Convert leaves
 * the picture exactly as it was, wires included, and is one undo step; keeping it
 * is remembered for the graph the browser saved; a graph without FBM asks nothing.
 *
 * Run: npm run verify:convert-fbm-ui   (needs Chrome)
 * One of your own files: CONVERT_FILE=<path> CONVERT_SHOTS=<dir> npm run verify:convert-fbm-ui
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
const SHOTS = process.env.CONVERT_SHOTS
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const node = (id: string, type: string, x: number, params: Any = {}) => ({ id, type: 'shaderNode', position: { x, y: 0 }, data: { type, params } })
const wire = (source: string, sh: string, target: string, th: string) => ({ id: `${source}-${target}-${th}`, source, sourceHandle: sh, target, targetHandle: th, type: 'typed', data: { sourcePort: sh, targetPort: th } })
/** Two FBM nodes, one wired into the other; Value noise, whose scale the two node types treat differently. */
const project = (fbm: string) => JSON.stringify({
  sombra: 3,
  nodes: [
    node('oct', 'float_constant', -300, { value: 3 }),
    node('a', fbm, 0, { noiseType: 'value', fractalMode: 'ridged', octaves: 5, srt_scale: 0.2 }),
    node('b', fbm, 300, { noiseType: 'value', fractalMode: 'standard', srt_scale: 0.1 }),
    node('out', 'fragment_output', 600),
  ],
  edges: [wire('oct', 'value', 'b', 'octaves'), wire('a', 'value', 'b', 'phase'), wire('b', 'value', 'out', 'color')],
})
const FILES = { old: project('fbm'), current: project('noise') }

async function main() {
  let server: ViteDevServer | undefined
  let browser: Browser | undefined
  try {
    server = await createServer({ configFile: resolve(ROOT, 'vite.config.ts'), root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (!url) throw new Error('vite gave no local URL')
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] })
    const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 })
    await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' })
    const ready = async () => {
      await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
      await page.waitForTimeout(700)
    }
    await page.goto(url)
    await ready()

    const dialog = page.locator('[role="dialog"]')
    const offer = page.getByRole('button', { name: 'Convert to Noise' })
    const keep = page.getByRole('button', { name: 'Keep as is' })
    const graph = () => page.evaluate(() => {
      const s = (window as Any).__sombra.stores.graph.getState()
      return {
        types: s.nodes.map((n: Any) => n.data.type).sort().join(), fbm: s.nodes.filter((n: Any) => n.data.type === 'fbm').length,
        noise: s.nodes.filter((n: Any) => n.data.type === 'noise').length, wires: s.edges.length, past: s._past.length,
      }
    })
    /** Through the Open button and its file chooser. */
    const open = async (body: string | Buffer, key?: string) => {
      const chooser = page.waitForEvent('filechooser')
      await page.locator('button[title^="Open graph"]').click()
      await (await chooser).setFiles({ name: 'old.sombra', mimeType: 'application/json', buffer: Buffer.from(body) })
      await page.getByRole('button', { name: 'Open project' }).waitFor()
      if (key) await page.keyboard.press(key)
      else await page.getByRole('button', { name: 'Open project' }).click()
      await page.waitForTimeout(700)
    }
    const picture = async () => {
      await page.waitForTimeout(900)
      const box = await page.evaluate(() => {
        const all = [...document.querySelectorAll('canvas')].filter((c) => !c.closest('.react-flow')).map((c) => c.getBoundingClientRect())
        const r = all.sort((a, b) => b.width * b.height - a.width * a.height)[0]
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      })
      // The lower part: clear of the buttons above the picture.
      return (await page.screenshot({ clip: { x: box.x + 10, y: box.y + 100, width: box.width - 20, height: box.height - 110 } })).toString('base64')
    }

    test('opening an old file asks; Convert keeps picture and wires; one undo brings FBM back', async () => {
      await open(FILES.old)
      assert(/Convert 2 old FBM nodes/.test(await dialog.innerText()), `the dialog says: ${await dialog.innerText()}`)
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/convert-offer.png` })
      await keep.click()
      const kept = await graph(), before = await picture()
      assert(kept.fbm === 2 && await dialog.count() === 0, 'Keep as is changed the nodes or left the dialog')
      await open(FILES.old)
      const past = (await graph()).past
      await offer.click()
      const now = await graph()
      assert(now.fbm === 0 && now.noise === 2 && now.wires === kept.wires, `after converting: ${JSON.stringify(now)}`)
      assert(now.past === past + 1, `${now.past - past} undo steps`)
      const after = await picture()
      assert(after === before, 'the picture changed')
      await page.evaluate(() => { const s = (window as Any).__sombra.stores.graph; const n = s.getState().nodes.find((x: Any) => x.id === 'b'); s.getState().updateNodeData('b', { params: { ...n.data.params, fractalMode: 'none' } }) })
      assert(await picture() !== before, 'the picture cannot show a change, so the check above proves nothing')
      await page.keyboard.press(`${MOD}+z`); await page.keyboard.press(`${MOD}+z`)
      assert((await graph()).fbm === 2, 'undo did not bring the FBM nodes back')
      assert(await dialog.count() === 0, 'undo asked again')
    })

    test('Escape keeps the nodes; the saved graph does not ask again, opening the file does', async () => {
      await open(FILES.old)
      await page.keyboard.press('Escape')
      assert((await graph()).fbm === 2, 'Escape converted the nodes')
      await page.reload(); await ready()
      assert((await graph()).fbm === 2 && await dialog.count() === 0, 'the saved graph asked again')
      await open(FILES.old)
      assert(await offer.count() === 1, 'opening the file again did not ask')
      await keep.click()
    })

    test('a saved graph with FBM nodes nobody was asked about asks once at start', async () => {
      await page.evaluate(() => (window as Any).__sombra.stores.settings.setState({ keptFbmNodes: [] }))
      await page.reload(); await ready()
      assert(await offer.count() === 1, 'no offer')
      await offer.click()
      await page.reload(); await ready()
      assert((await graph()).fbm === 0 && await dialog.count() === 0, 'the converted graph was not saved, or asked again')
    })

    test('dropping an old file on the canvas asks too', async () => {
      const files = await page.evaluateHandle((text) => { const d = new DataTransfer(); d.items.add(new File([text], 'old.sombra', { type: 'application/json' })); return d }, FILES.old)
      const pane = page.locator('.react-flow__pane')
      for (const type of ['dragenter', 'dragover', 'drop']) await pane.dispatchEvent(type, { dataTransfer: files })
      await page.getByRole('button', { name: 'Open project' }).click()
      await offer.click()
      assert((await graph()).fbm === 0, 'not converted')
    })

    test('a current file asks nothing', async () => {
      await open(FILES.current)
      const g = await graph()
      assert(g.noise === 2 && await dialog.count() === 0, `asked, or did not open: ${JSON.stringify(g)}`)
    })

    if (process.env.CONVERT_FILE) {
      test(`${process.env.CONVERT_FILE}: converts and still compiles`, async () => {
        await open(readFileSync(process.env.CONVERT_FILE!))
        await keep.click(); await page.waitForTimeout(1500)
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/convert-before.png` })
        const wires = (await graph()).wires
        await open(readFileSync(process.env.CONVERT_FILE!))
        await offer.click(); await page.waitForTimeout(1500)
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/convert-after.png` })
        const g = await graph()
        assert(g.fbm === 0 && g.wires === wires, JSON.stringify(g))
        const errors = await page.evaluate(() => (window as Any).__sombra.stores.compiler.getState().errors)
        assert(errors.length === 0, JSON.stringify(errors))
      })
    }

    await run('convert-fbm-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

main().then(() => process.exit(process.exitCode ?? 0), (e) => { console.error(e); process.exit(1) })
