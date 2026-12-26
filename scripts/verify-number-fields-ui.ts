/**
 * Number fields in the LIVE editor: sums, and Scale shown as a percentage.
 *
 *  1. evalMath: precedence, parentheses, signs, %, and what is refused.
 *  2. A slider's field takes "3*4" and "*2"; nonsense leaves the value alone.
 *  3. Scale reads "100%", takes 150, 150% and "*2", and stores a plain factor.
 *  4. Colour channels and the export fields take sums too, and stay in range.
 *
 * Run: npm run verify:number-fields-ui   (needs Chrome)
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser } from 'playwright-core'
import { resolve } from 'node:path'
import { test, run, assert } from './blur-bakeoff/lib/test-util'
import { evalMath } from '../src/utils/eval-math'

const ROOT = resolve(import.meta.dirname, '..')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

test('evalMath: sums, signs, percent, and refusals', () => {
  const cases: [string, number | undefined, number | null][] = [
    ['1+2*3', undefined, 7], ['(1+2)*3', undefined, 9], ['-4/2', undefined, -2], ['2--3', undefined, 5],
    ['6×2÷3−1', undefined, 3], ['50%', undefined, 0.5], ['.5', undefined, 0.5],
    ['*2', 21, 42], ['/2', -3, -1.5], ['-5', 10, -5], ['+5', 10, 5],
    ['', undefined, null], ['1/0', undefined, null], ['2+', undefined, null], ['(1', undefined, null],
    ['1 2', undefined, null], ['1.2.3', undefined, null], ['alert(1)', undefined, null], ['*2', undefined, null],
  ]
  for (const [text, current, want] of cases) {
    const got = evalMath(text, current)
    assert(got === want, `"${text}" (current ${current}) gave ${got}, expected ${want}`)
  }
})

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
    const pageErrors: string[] = []
    page.on('pageerror', (e) => pageErrors.push(e.message))
    await page.goto(url)
    await page.waitForFunction(() => !!(window as Any).__sombra?.renderer, null, { timeout: 30000 })

    const ids = await page.evaluate(() => {
      const s = (window as Any).__sombra
      s.clearGraph()
      const nz = s.createNode('noise', { x: 0, y: 0 })
      const col = s.createNode('color_constant', { x: 320, y: 0 })
      s.stores.graph.getState().setSectionCollapsed(nz, 'transform', false)
      return { nz, col }
    })
    await page.waitForTimeout(500)
    await page.keyboard.press('Shift+Digit1')
    await page.waitForTimeout(600)

    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`)
    const row = (label: string) => node(ids.nz).locator('div', { has: page.locator(`:scope > span:text-is("${label}")`) }).last()
    const shown = (label: string) => row(label).locator('span').last().innerText()
    const param = (key: string): Promise<number> => page.evaluate(([id, k]) =>
      (window as Any).__sombra.stores.graph.getState().nodes.find((n: Any) => n.id === id).data.params[k], [ids.nz, key])
    /** Type into a slider's number and press Enter. Returns what the field held on opening. */
    const enter = async (label: string, text: string) => {
      await row(label).locator('span').last().click()
      const input = row(label).locator('input')
      const before = await input.inputValue()
      await input.fill(text)
      await input.press('Enter')
      return before
    }

    test('a slider field takes a sum, a sum on its own value, and ignores nonsense', async () => {
      await enter('Seed', '3*4+1')
      assert(await param('seed') === 13, `3*4+1 stored ${await param('seed')}`)
      await enter('Seed', '*2')
      assert(await param('seed') === 26, `*2 stored ${await param('seed')}`)
      await enter('Seed', '5+')
      assert(await param('seed') === 26 && await shown('Seed') === '26', `"5+" left ${await param('seed')}`)
    })

    test('Scale shows a percentage and stores a factor', async () => {
      assert(await shown('Scale') === '100%', `Scale shows ${await shown('Scale')}`)
      assert(await enter('Scale', '150') === '100', 'the field does not open on 100')
      assert(Math.abs(await param('srt_scale') - 1.5) < 1e-6 && await shown('Scale') === '150%', `150 stored ${await param('srt_scale')}`)
      await enter('Scale', '80%')
      assert(Math.abs(await param('srt_scale') - 0.8) < 1e-6, `80% stored ${await param('srt_scale')}`)
      await enter('Scale', '*2')
      assert(Math.abs(await param('srt_scale') - 1.6) < 1e-6 && await shown('Scale') === '160%', `*2 stored ${await param('srt_scale')}`)
    })

    test('colour channels take sums, clamped', async () => {
      await node(ids.col).locator('button[aria-haspopup="true"]').click()
      await page.getByRole('button', { name: 'RGB', exact: true }).click()
      const red = node(ids.col).locator('input[aria-label="Red"]')
      const put = async (text: string) => { await red.fill(text); await red.press('Enter'); return red.inputValue() }
      assert(await put('100+20') === '120', `100+20 → ${await red.inputValue()}`)
      assert(await put('/2') === '60', `/2 → ${await red.inputValue()}`)
      assert(await put('60*10') === '255', `60*10 → ${await red.inputValue()}`)
      assert(await put('x') === '255', `nonsense → ${await red.inputValue()}`)
    })

    test('export size and duration take sums', async () => {
      await page.mouse.click(700, 900)
      await page.locator('button[title^="Export video / image sequence"]').click()
      for (const [label, text, want] of [['Width', '1920/2', '960'], ['Duration', '2*4', '8s']]) {
        const f = page.locator(`input[aria-label="${label}"]`)
        await f.click(); await f.fill(text); await f.press('Enter')
        assert(await f.inputValue() === want, `${label}: ${text} → ${await f.inputValue()}`)
      }
    })

    test('no page errors', () => { assert(pageErrors.length === 0, pageErrors.join(' | ')) })

    await run('verify-number-fields-ui')
  } finally {
    await browser?.close()
    await server?.close()
  }
}

await main()
