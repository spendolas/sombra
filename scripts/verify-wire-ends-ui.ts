/**
 * Every wire ends on its input circle, in the LIVE editor.
 *
 * React Flow measures a node's handles when the node changes size. A param row
 * keeps its height when a wire arrives but moves its circle, so the wire used to
 * end 9 px above it. This wires every connectable input of every node after the
 * node has settled, and compares where the wire ends with where the circle is.
 *
 *  1. Every input of every node, from a source without a fixed value.
 *  2. The same input when its source switches between a fixed and a live value,
 *     and when it is unwired and wired again.
 *
 * Run: npm run verify:wire-ends-ui   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const ROOT = resolve(import.meta.dirname, '..')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
interface End { port: string; dy: number; circleTop: number }

async function main() {
  let server: ViteDevServer | undefined
  let browser: Browser | undefined
  try {
    server = await createServer({ configFile: resolve(ROOT, 'vite.config.ts'), root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null } })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (!url) throw new Error('vite gave no local URL')
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] })
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
    await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f);' })
    await page.goto(url)
    await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })
    await page.waitForTimeout(1000)

    /** For each wire into `id`: how far its end is from its circle's centre line, in canvas px. */
    const ends = (id: string): Promise<End[]> => page.evaluate((nodeId) => {
      const g = (window as Any).__sombra.stores.graph.getState()
      const node = document.querySelector(`.react-flow__node[data-id="${nodeId}"]`)!
      const zoom = new DOMMatrix(getComputedStyle(document.querySelector('.react-flow__viewport')!).transform).a
      return g.edges.filter((e: Any) => e.target === nodeId).map((e: Any) => {
        const path = document.querySelector<SVGPathElement>(`.react-flow__edge[data-id="${CSS.escape(e.id)}"] .react-flow__edge-path`)
        const handle = node.querySelector<HTMLElement>(`.react-flow__handle[data-handleid="${CSS.escape(e.targetHandle)}"]`)
        if (!path || !handle) return { port: e.targetHandle, dy: NaN, circleTop: NaN }
        const p = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM()!)
        const c = handle.getBoundingClientRect()
        return { port: e.targetHandle, dy: (p.y - c.y - c.height / 2) / zoom, circleTop: handle.offsetTop }
      })
    }, id)
    const onCircle = (list: End[]) => list.length > 0 && list.every((e) => Math.abs(e.dy) < 1)

    test('every input of every node: the wire ends level with its circle', async () => {
      const cases: Array<{ type: string; label: string; params: Record<string, unknown>; port: string; source: string }> = await page.evaluate(() => {
        const s = (window as Any).__sombra
        return s.registry.getAll().flatMap((d: Any) => {
          const seen = new Set<string>()
          const add = (port: string, params: Any) => seen.has(port) ? [] : (seen.add(port), [{ type: d.type, label: d.label, params, port, source: d.inputs.find((p: Any) => p.id === port)?.type === 'curve' ? 'curve' : 'noise' }])
          // A param behind a choice: make that choice, so its row is on the node.
          const shown = (p: Any): Any => Object.fromEntries(Object.entries(p.showWhen ?? {}).flatMap(([k, v]: Any) => {
            const parent = d.params.find((q: Any) => q.id === k)
            return [[k, Array.isArray(v) ? v[0] : v], ...Object.entries(parent ? shown(parent) : {})]
          }))
          const params = (d.params ?? []).filter((p: Any) => p.connectable && !p.hidden)
          const ports = (d.dynamicInputs ? d.dynamicInputs({}) : d.inputs).filter((p: Any) => !p.internal && !params.some((q: Any) => q.id === p.id))
          return [...params.flatMap((p: Any) => add(p.id, shown(p))), ...ports.flatMap((p: Any) => add(p.id, {}))]
        })
      })
      const wrong: string[] = []
      let moved = 0
      // One node per input, a screenful at a time; React Flow draws them all.
      for (let i = 0; i < cases.length; i += 24) {
        const made: Array<[string, string]> = await page.evaluate((batch) => {
          const s = (window as Any).__sombra
          s.clearGraph()
          return batch.map((c: Any, n: number) => {
            const at = { x: (n % 8) * 600, y: Math.floor(n / 8) * 1400 }
            const src = s.createNode(c.source, at)
            const id = s.createNode(c.type, { x: at.x + 300, y: at.y }, c.params)
            s.stores.graph.getState().setSectionCollapsed(id, 'transform', false)
            return [src, id]
          })
        }, cases.slice(i, i + 24))
        await page.waitForTimeout(700)
        const before = await page.evaluate((list) => list.map(([id, port]) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"] .react-flow__handle[data-handleid="${port}"]`)?.offsetTop), made.map(([, id], n) => [id, cases[i + n].port]))
        await page.evaluate((list) => { for (const [src, id, port, source] of list) (window as Any).__sombra.connect(src, id, source === 'curve' ? 'curve' : 'value', port) }, made.map(([src, id], n) => [src, id, cases[i + n].port, cases[i + n].source]))
        await page.waitForTimeout(900)
        for (const [n, [, id]] of made.entries()) {
          const c = cases[i + n], list = await ends(id)
          if (list[0] && before[n] !== undefined && list[0].circleTop !== before[n]) moved++
          if (!onCircle(list)) wrong.push(`${c.label}.${c.port} (${list[0] ? list[0].dy.toFixed(1) : 'no wire'})`)
        }
      }
      assert(cases.length > 150, `only ${cases.length} inputs found`)
      // Without this the check would pass on rows that never move their circle.
      assert(moved > 40, `only ${moved} circles moved when wired, so the case under test did not happen`)
      assert(wrong.length === 0, `${wrong.length} of ${cases.length} wires miss: ${wrong.slice(0, 12).join(', ')}`)
      console.log(`  ${cases.length} inputs, ${moved} of them move their circle when wired`)
    })

    test('the wire follows when its source turns fixed or live, and after unwiring', async () => {
      const g = await page.evaluate(() => {
        const s = (window as Any).__sombra
        s.clearGraph()
        const time = s.createNode('time', { x: -400, y: 0 }), num = s.createNode('float_constant', { x: 0, y: 0 }), noise = s.createNode('noise', { x: 0, y: 300 }), dither = s.createNode('dither', { x: 400, y: 0 })
        return { time, num, noise, dither }
      })
      await page.waitForTimeout(500)
      const wire = async (from: string, out: string) => {
        await page.evaluate(([f, o, d]) => {
          const s = (window as Any).__sombra
          for (const e of s.stores.graph.getState().edges.filter((x: Any) => x.target === d)) s.removeEdge(e.id)
          if (f) s.connect(f, d, o, 'threshold')
        }, [from, out, g.dither])
        await page.waitForTimeout(400)
        return ends(g.dither)
      }
      const fixed = await wire(g.num, 'value'), live = await wire(g.noise, 'value'), again = await wire(g.num, 'value')
      assert(fixed[0].circleTop !== live[0].circleTop, 'setup: the circle does not move between a fixed and a live source')
      for (const [name, list] of Object.entries({ fixed, live, again })) assert(onCircle(list), `${name}: ${JSON.stringify(list)}`)
      await wire('', '')
      assert(onCircle(await wire(g.noise, 'value')), 'the wire misses after unwiring and wiring again')
    })

    await run('verify-wire-ends-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

main().then(() => process.exit(process.exitCode ?? 0), (e) => { console.error(e); process.exit(1) })
