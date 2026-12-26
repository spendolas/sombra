/**
 * Every modal looks and closes the same — measured in the live editor (Chrome):
 * same dim, panel colour, corner radius and shadow; the canvas stays visible
 * behind; the scrim and Escape close it; a drag out of the panel does not.
 *
 * Run: npm run verify:modal-shell-ui   (needs Google Chrome; starts its own server)
 */
import { chromium, type Page } from 'playwright-core'
import { createServer } from 'vite'
import { test, run, assert } from './blur-bakeoff/lib/test-util'

const server = await createServer({ server: { port: 0 }, logLevel: 'error' })
await server.listen()
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page: Page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
const pageErrors: string[] = []
page.on('pageerror', (e) => pageErrors.push(e.message))
await page.goto(server.resolvedUrls!.local[0])
await page.waitForFunction(() => !!(window as unknown as { __sombra?: { renderer?: unknown } }).__sombra?.renderer, null, { timeout: 30000 })
const graph = await page.evaluate(() => {
  const g = (window as unknown as { __sombra: { exportGraph(): unknown } }).__sombra.exportGraph()
  return typeof g === 'string' ? g : JSON.stringify(g)
})

const click = (title: string) => () => page.locator(`button[title^="${title}"]`).click()
const MODALS: Record<string, () => Promise<void>> = {
  'Embed shader': click('Embed on a website'),
  'Export': click('Export video / image sequence'),
  'Open file': async () => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), click('Open graph (.sombra)')()])
    await chooser.setFiles({ name: 'a.sombra', mimeType: 'application/json', buffer: Buffer.from(graph) })
  },
  'Node search': () => page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k'),
}
const DIALOG = '[data-covers-canvas] [role="dialog"][aria-modal="true"]'
const gone = () => page.waitForSelector(DIALOG, { state: 'detached', timeout: 2000 })
const looks = new Map<string, string>()

for (const [name, open] of Object.entries(MODALS)) {
  test(`${name}: opens on the shared shell; scrim and Escape close it, a drag out does not`, async () => {
    await open()
    const panel = page.locator(DIALOG)
    await panel.waitFor()
    const look = await panel.evaluate((el) => {
      const p = getComputedStyle(el), s = getComputedStyle(el.closest('[data-covers-canvas]')!)
      return { scrim: s.backgroundColor, z: s.zIndex, panel: p.backgroundColor, radius: p.borderRadius, shadow: p.boxShadow, border: p.borderTopWidth }
    })
    looks.set(name, JSON.stringify(look))
    const box = (await panel.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 4)
    await page.mouse.down(); await page.mouse.move(5, 5, { steps: 4 }); await page.mouse.up()
    assert(await panel.isVisible(), 'a drag that started in the panel closed it')
    await page.mouse.click(5, 795)
    await gone()
    await open()
    await panel.waitFor()
    await page.keyboard.press('Escape')
    await gone()
  })
}

test('all of them share one look, with the canvas showing through the dim', () => {
  assert(looks.size === Object.keys(MODALS).length, `only measured ${[...looks.keys()].join()}`)
  assert(new Set(looks.values()).size === 1, [...looks].map(([k, v]) => `${k} ${v}`).join('\n    '))
  const { scrim, shadow } = JSON.parse([...looks.values()][0])
  assert(/\/ 0\.\d|, 0\.\d+\)/.test(scrim), `the scrim is not see-through: ${scrim}`)
  assert(shadow !== 'none', 'no shadow')
  assert(pageErrors.length === 0, pageErrors.join('; '))
})

process.on('exit', () => { void browser.close() })
await run('modal-shell')
await browser.close(); await server.close()
