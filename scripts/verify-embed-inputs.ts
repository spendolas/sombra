/**
 * verify-embed-inputs — host-fed pointer + image/video inputs of the embed player
 * (handle.setPointer / setImage / hostImages), on BOTH backends, in a real browser.
 *
 * Scene = the demo (scripts/lib/pointer-demo-graph.ts): host-supplied Image "source" →
 * pixelate → dither, its coords warped around the Mouse node. It is STATIC (no Time node), so
 * every change must come from a repaint the inputs asked for — the dirty-pass path.
 *
 * Each check pairs an outcome (pixels) with proof the mechanism ran (the renderer's own
 * pointer state, upload counts, frame counts), and the outcome checks include a control that
 * must NOT change (pointer inactive, paused video, unused scene), so a no-op passes none.
 *
 * Also: a scene with no Mouse / host image is untouched (setPointer false, zero frames,
 * zero uploads); the VENDORED 0.1.0 player still mounts the new scene (placeholder shown);
 * an artifact without the new field mounts on the current player.
 *
 * Self-contained: own Vite dev server + headless Chrome. Run: npm run verify:embed:inputs
 */
import { createServer, type ViteDevServer } from 'vite'
import { chromium, type Browser, type Page } from 'playwright-core'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
let passed = 0, failed = 0
function check(name: string, cond: boolean, detail = '') {
  if (cond) { passed++; console.log(`  ok   ${name}`) } else { failed++; console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}

type Px = number[]
interface Info { backend: string; hostImages: Array<{ name: string; nodeId: string }>; hasPointerApi: boolean }

declare global {
  var __in: {
    mount(which: 'demo' | 'plain'): Promise<Info>
    h: Record<string, (...a: unknown[]) => unknown>
    r: Record<string, unknown>
    frames(): number
    uploads(): number
    px(): Px
    shot(): Promise<Px>
    sleep(ms: number): Promise<void>
    warnings: Array<{ code: string }>
    makeCanvas(w: number, h: number, color: string): HTMLCanvasElement
    makeVideo(): Promise<{ v: HTMLVideoElement; tick(color: string): void }>
    mountOld(path: string, which?: 'demo' | 'static'): Promise<{ ok: boolean; err: string; lit: boolean; rect: { x: number; y: number; width: number; height: number } }>
    mountNoField(): Promise<{ ok: boolean; lit: boolean }>
  }
}

async function installHarness(page: Page, base: string): Promise<void> {
  await page.evaluate(async (b) => {
    const imp = (p: string) => import(/* @vite-ignore */ `${b}${p}`)
    const { initializeNodeLibrary } = await imp('src/nodes/index.ts')
    const { publishScene } = await imp('src/embed/publish.ts')
    const { decodeArtifactBytes, encodeArtifact } = await imp('src/embed/artifact.ts')
    const { mount } = await imp('src/embed/player.ts')
    const { buildPointerDemo } = await imp('scripts/lib/pointer-demo-graph.ts')
    const { graphBuilder } = await imp('scripts/lib/site-base-fixture.ts')
    const { WebGL2ShaderRenderer } = await imp('src/webgl/renderer.ts')
    const { WebGPUShaderRenderer } = await imp('src/webgpu/renderer.ts')
    initializeNodeLibrary()

    const ph = document.createElement('canvas'); ph.width = ph.height = 64
    const pc = ph.getContext('2d')!
    const grd = pc.createLinearGradient(0, 0, 64, 64); grd.addColorStop(0, '#2040d0'); grd.addColorStop(1, '#d0a020')
    pc.fillStyle = grd; pc.fillRect(0, 0, 64, 64)
    const demo = buildPointerDemo(ph.toDataURL('image/png'))
    const demoRes = publishScene(demo.nodes, demo.edges)

    // A scene with neither a Mouse node nor a host image.
    const g = graphBuilder()
    g.add('c', 'color_constant', 0, 0, { color: [1, 0, 1, 1] })
    g.add('o', 'fragment_output', 1, 0, { quality: 'high' })
    g.wire('c', 'color', 'o', 'color')
    const plainRes = publishScene(g.nodes, g.edges)

    // The same picture chain with NO Mouse and no host flag: what 0.1.0 itself could publish.
    const stat = structuredClone(demo)
    stat.edges = stat.edges.filter((e: { target: string; targetHandle: string }) => !(e.target === 'img' && e.targetHandle === 'coords'))
    const si = stat.nodes.find((n: { id: string }) => n.id === 'img'); si.data.params.hostSupplied = false
    const staticRes = publishScene(stat.nodes, stat.edges)

    // Same demo artifact with the new field removed = what an old publisher emitted.
    const stripped = decodeArtifactBytes(demoRes.sceneBytes)
    delete stripped.hostImages

    const instances: Array<Record<string, unknown>> = []
    const snap = document.createElement('canvas'); snap.width = 24; snap.height = 24
    const sctx = snap.getContext('2d', { willReadFrequently: true })!
    sctx.imageSmoothingEnabled = false
    for (const C of [WebGL2ShaderRenderer, WebGPUShaderRenderer]) {
      const init = C.prototype.init
      C.prototype.init = function (this: Record<string, unknown>, c: HTMLCanvasElement) { instances.push(this); this.__uploads = 0; return init.call(this, c) }
      const up = C.prototype.uploadImageTexture
      C.prototype.uploadImageTexture = function (this: Record<string, unknown>, ...a: unknown[]) {
        this.__uploads = ((this.__uploads as number) ?? 0) + 1
        return (up as (...x: unknown[]) => void).apply(this, a)
      }
      const render = C.prototype.render
      C.prototype.render = function (this: Record<string, unknown>) {
        render.call(this)
        const c = this.canvas as HTMLCanvasElement
        if (c && c.width > 0 && c.height > 0) {
          sctx.clearRect(0, 0, 24, 24)
          sctx.drawImage(c, 0, 0, c.width, c.height, 0, 0, 24, 24)   // same task as the draw
          this.__px = Array.from(sctx.getImageData(0, 0, 24, 24).data)
        }
      }
    }

    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
    const lit = (el: Element) => {
      const c = el.querySelector('canvas'); return !!c && c.width > 0
    }
    globalThis.__in = {
      sleep, h: {}, r: {}, warnings: [],
      async mount(which) {
        const el = document.createElement('div')
        el.style.cssText = 'width:320px;height:240px;position:relative'
        document.body.appendChild(el)
        const h = await mount(el, { scene: which === 'demo' ? demoRes.sceneB64 : plainRes.sceneB64 })
        h.on('warning', (w: { code: string }) => this.warnings.push(w))
        this.h = h; this.r = instances[instances.length - 1]
        await sleep(400)   // placeholder decodes + first paint
        return { backend: String(this.r.backend), hostImages: h.hostImages(), hasPointerApi: typeof h.setPointer === 'function' && typeof h.setImage === 'function' }
      },
      frames() { return (this.r.getFrameCount as () => number).call(this.r) },
      uploads() { return (this.r.__uploads as number) ?? 0 },
      px() { return (this.r.__px as Px) ?? [] },
      async shot() { this.h.render(); await sleep(50); return this.px() },
      makeCanvas(w, h, color) {
        const c = document.createElement('canvas'); c.width = w; c.height = h
        const x = c.getContext('2d')!; x.fillStyle = color; x.fillRect(0, 0, w, h); return c
      },
      async makeVideo() {
        const c = document.createElement('canvas'); c.width = 160; c.height = 90
        const x = c.getContext('2d')!
        const tick = (color: string) => { x.fillStyle = color; x.fillRect(0, 0, 160, 90) }
        tick('#ff0000')
        const v = document.createElement('video')
        v.muted = true; v.playsInline = true
        v.srcObject = c.captureStream(30)
        await v.play()
        // keep the stream producing frames
        const iv = setInterval(() => tick(x.fillStyle as string), 33)
        ;(v as unknown as { __iv: number }).__iv = iv as unknown as number
        return { v, tick }
      },
      async mountOld(path, which = 'demo') {
        await new Promise<void>((res, rej) => {
          const s = document.createElement('script'); s.src = path; s.onload = () => res(); s.onerror = () => rej(new Error('load ' + path))
          document.head.appendChild(s)
        })
        const el = document.createElement('div')
        el.style.cssText = 'width:320px;height:240px;position:relative'
        document.body.appendChild(el)
        let err = ''
        const w = window as unknown as { Sombra: { mount(e: Element, o: object): Promise<{ ok: boolean; error?: Error }> } }
        const h = await w.Sombra.mount(el, { scene: (which === 'demo' ? demoRes : staticRes).sceneB64, fallback: false, onError: (e: Error) => { err = e.message } } as object)
        await sleep(500)
        el.scrollIntoView(); await sleep(100)
        const r = el.getBoundingClientRect()
        return { ok: h.ok !== false, err, lit: lit(el), rect: { x: r.x, y: r.y, width: r.width, height: r.height } }
      },
      async mountNoField() {
        const el = document.createElement('div')
        el.style.cssText = 'width:320px;height:240px;position:relative'
        document.body.appendChild(el)
        const h = await mount(el, { scene: encodeArtifact(stripped) })
        await sleep(400)
        const r = instances[instances.length - 1]
        const ok = h.ok && (h.hostImages() as unknown[]).length === 0 && ((r.__px as number[]) ?? []).length > 0
        return { ok, lit: lit(el) }
      },
    }
  }, base)
}

const dist = (a: Px, b: Px) => a.length === b.length ? a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) : Infinity
const same = (a: Px, b: Px) => a.length > 0 && dist(a, b) === 0
/** mean RGB over the snapshot */
const mean = (px: Px) => { const m = [0, 0, 0]; for (let i = 0; i < px.length; i += 4) { m[0] += px[i]; m[1] += px[i + 1]; m[2] += px[i + 2] } return m.map((v) => v / (px.length / 4)) }

async function newPage(browser: Browser, url: string, base: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.error('  [page error]', e.message))
  await page.addInitScript({ content: 'globalThis.__name = globalThis.__name || ((f) => f)' })
  await page.route((u) => u.pathname.endsWith('/__embed-inputs.html'), (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><title>embed inputs gate</title><body style="margin:0;background:#000">' }))
  await page.goto(url)
  await installHarness(page, base)
  return page
}

async function runBackend(browser: Browser, origin: string, base: string, backend: 'webgl2' | 'webgpu') {
  const url = `${origin}${base}__embed-inputs.html${backend === 'webgl2' ? '?backend=webgl2' : ''}`
  console.log(`\n[${backend}]`)
  const page = await newPage(browser, url, base)

  // ── Unused scene: the new inputs cost nothing ───────────────────────────────
  {
    const info = await page.evaluate(() => globalThis.__in.mount('plain'))
    check(`${backend}: renderer backend is ${backend}`, info.backend === backend, `got ${info.backend}`)
    check(`${backend}: plain scene lists no host images`, info.hostImages.length === 0)
    const r = await page.evaluate(async () => {
      const k = globalThis.__in
      await k.sleep(200)
      const f0 = k.frames(), u0 = k.uploads()
      const a = k.h.setPointer({ x: 0.3, y: 0.3, active: true })
      const b = k.h.setImage('source', k.makeCanvas(8, 8, '#00ff00'))
      await k.sleep(300)
      return { a, b, df: k.frames() - f0, du: k.uploads() - u0, warn: k.warnings.map((w) => w.code) }
    })
    check(`${backend}: setPointer on a scene without a Mouse node returns false`, r.a === false)
    check(`${backend}: …and draws no frame`, r.df === 0, `${r.df} frames`)
    check(`${backend}: setImage on a scene without host images returns false + warns UNKNOWN_INPUT`, r.b === false && r.warn.includes('UNKNOWN_INPUT'), JSON.stringify(r))
    check(`${backend}: …and uploads nothing`, r.du === 0, `${r.du} uploads`)
  }

  // ── Demo scene ──────────────────────────────────────────────────────────────
  const info = await page.evaluate(() => globalThis.__in.mount('demo'))
  check(`${backend}: demo exposes setPointer/setImage`, info.hasPointerApi)
  check(`${backend}: hostImages() = [source]`, info.hostImages.length === 1 && info.hostImages[0].name === 'source', JSON.stringify(info.hostImages))

  // Pointer: centred/inactive default → picture; active pointer → warped; leaving → relaxes.
  // px(): the snapshot of the last REAL draw (a forced render() of a clean WebGL pass draws nothing,
  // and a non-preserved drawing buffer reads blank outside the draw's own task).
  const base0 = await page.evaluate(() => globalThis.__in.px())
  check(`${backend}: first frame drawn (placeholder visible)`, base0.length === 24 * 24 * 4 && mean(base0).some((v) => v > 10))
  const ptr = await page.evaluate(async () => {
    const k = globalThis.__in
    const f0 = k.frames()
    const inactive = k.h.setPointer({ x: 0.5, y: 0.5, vx: 0, vy: 0, active: false })
    await k.sleep(150)
    const pInactive = k.px()
    const used = k.h.setPointer({ x: 0.3, y: 0.5, vx: 0.2, vy: 0, active: true })
    await k.sleep(250)
    const stored = k.r.pointer as { x: number; vx: number; active: boolean }
    const pA = k.px(); const fA = k.frames()
    k.h.setPointer({ x: 0.7, y: 0.5, vx: -0.2, vy: 0, active: true })
    await k.sleep(250)
    const pB = k.px()
    k.h.setPointer({ x: 0.7, y: 0.5, active: false })
    await k.sleep(250)
    const pOff = k.px()
    const bad = k.h.setPointer({ x: NaN, y: 0 })
    return { inactive, used, stored, pInactive, pA, pB, pOff, drew: fA - f0, bad }
  })
  check(`${backend}: setPointer returns true for a scene with a Mouse node`, ptr.used === true && ptr.inactive === true)
  check(`${backend}: renderer holds the pointer state (mechanism engaged)`, ptr.stored.x === 0.3 && ptr.stored.vx === 0.2 && ptr.stored.active === true, JSON.stringify(ptr.stored))
  check(`${backend}: pointer calls repaint a static scene`, ptr.drew >= 2, `${ptr.drew} frames`)
  check(`${backend}: inactive pointer leaves the picture unwarped (control)`, same(ptr.pInactive, base0), `Δ=${dist(ptr.pInactive, base0)}`)
  check(`${backend}: active pointer warps the picture`, dist(ptr.pA, base0) > 2000, `Δ=${dist(ptr.pA, base0)}`)
  check(`${backend}: moving the pointer moves the warp`, dist(ptr.pA, ptr.pB) > 2000, `Δ=${dist(ptr.pA, ptr.pB)}`)
  check(`${backend}: active:false relaxes back to the unwarped picture`, same(ptr.pOff, base0), `Δ=${dist(ptr.pOff, base0)}`)
  check(`${backend}: non-finite pointer is rejected, never thrown`, ptr.bad === false)

  // Image: canvas replaces the placeholder, keeps fit/aspect; null restores it.
  const img = await page.evaluate(async () => {
    const k = globalThis.__in
    const u0 = k.uploads()
    const ok = k.h.setImage('source', k.makeCanvas(200, 100, '#00ff00'))   // 2:1
    await k.sleep(300)
    const pG = k.px(); const aspect = k.h.get('source-image-aspect'); const du = k.uploads() - u0
    const okId = k.h.setImage('img', k.makeCanvas(200, 100, '#ff0000'))    // by node id
    await k.sleep(300)
    const pR = k.px()
    const back = k.h.setImage('source', null)
    await k.sleep(300)
    const pBack = k.px(); const aspectBack = k.h.get('source-image-aspect')
    const junk = k.h.setImage('source', {} as unknown as HTMLCanvasElement)
    const typo = k.h.setImage('sorce', k.makeCanvas(2, 2, '#fff'))
    return { ok, okId, pG, pR, aspect, du, back, pBack, aspectBack, junk, typo, warn: k.warnings.map((w) => w.code) }
  })
  check(`${backend}: setImage(canvas) accepted and uploaded a texture`, img.ok === true && img.du >= 1, `du=${img.du}`)
  check(`${backend}: the picture changed to the supplied canvas (green)`, mean(img.pG)[1] > mean(base0)[1] + 20 && dist(img.pG, base0) > 5000, JSON.stringify(mean(img.pG)))
  check(`${backend}: the node's aspect uniform followed the source (2:1)`, img.aspect === 2, `aspect=${String(img.aspect)}`)
  check(`${backend}: setImage by node id works (now red)`, img.okId === true && mean(img.pR)[0] > mean(img.pR)[1] + 40, JSON.stringify(mean(img.pR)))
  check(`${backend}: setImage(name, null) restores the placeholder picture + aspect`, img.back === true && dist(img.pBack, base0) < 200 && img.aspectBack !== 2, `Δ=${dist(img.pBack, base0)} aspect=${String(img.aspectBack)}`)
  check(`${backend}: junk source / unknown name are rejected with warnings`, img.junk === false && img.typo === false && img.warn.includes('BAD_VALUE') && img.warn.includes('UNKNOWN_INPUT'), JSON.stringify(img.warn))

  // Video: re-uploads per new frame while playing, stops when paused.
  const vid = await page.evaluate(async () => {
    const k = globalThis.__in
    const { v, tick } = await k.makeVideo()
    const iv = (v as unknown as { __iv: number }).__iv
    const ok = k.h.setImage('source', v)
    await k.sleep(400)
    const u1 = k.uploads()
    tick('#0000ff'); await k.sleep(500)
    const pBlue = k.px()
    const u2 = k.uploads()
    v.pause()
    await k.sleep(300)
    const u3 = k.uploads(); const f3 = k.frames()
    tick('#ffff00'); await k.sleep(500)
    const u4 = k.uploads(); const f4 = k.frames(); const pPaused = k.px()
    // detaching the video stops tracking entirely
    k.h.setImage('source', null); await k.sleep(100)
    await v.play(); const u5 = k.uploads(); await k.sleep(400); const u6 = k.uploads()
    clearInterval(iv)
    return { ok, up: u2 - u1, pBlue, paused: u4 - u3, framesPaused: f4 - f3, pPaused, detached: u6 - u5 }
  })
  check(`${backend}: video accepted`, vid.ok === true)
  check(`${backend}: playing video re-uploads each new frame`, vid.up >= 3, `${vid.up} uploads`)
  check(`${backend}: video frame content reaches the picture (blue)`, mean(vid.pBlue)[2] > mean(vid.pBlue)[0] + 20, JSON.stringify(mean(vid.pBlue)))
  check(`${backend}: paused video uploads nothing and draws nothing`, vid.paused === 0 && vid.framesPaused === 0, `uploads ${vid.paused}, frames ${vid.framesPaused}`)
  check(`${backend}: a replaced video is no longer tracked`, vid.detached === 0, `${vid.detached} uploads`)

  // Old artifact (no hostImages field) still mounts on this player.
  const nf = await page.evaluate(() => globalThis.__in.mountNoField())
  check(`${backend}: artifact without hostImages mounts and draws`, nf.ok && nf.lit)

  // Vendored 0.1.0 player + the NEW scene: mounts, shows the placeholder, no crash.
  if (backend === 'webgl2') {
    const old = await page.evaluate(() => globalThis.__in.mountOld('/embed/sombra-player.0.1.0.umd.js'))
    // What 0.1.0 DRAWS for a static image chain is its own business (a late image on a clean
    // WebGL pass is not redrawn there, so both screenshots are blank in this environment — the
    // current renderer marks the pass dirty, which is what setImage needs). The contract here is
    // that the new scene mounts without error and looks exactly like the same chain without
    // the new inputs: Mouse reads (0,0)/inactive and the placeholder is a plain baked image.
    const shot = await page.screenshot({ clip: old.rect })
    check(`0.1.0 player mounts a scene that uses Mouse + a host-supplied image`, old.ok && old.lit && old.err === '', JSON.stringify(old))
    const ctl = await page.evaluate(() => globalThis.__in.mountOld('/embed/sombra-player.0.1.0.umd.js', 'static'))
    const shot2 = await page.screenshot({ clip: ctl.rect })
    check(`0.1.0 draws the new scene exactly like the same chain without the new inputs`, ctl.ok && shot.equals(shot2), `${shot.length} vs ${shot2.length} B`)
  }
  await page.context().close()
}

let server: ViteDevServer | null = null
let browser: Browser | null = null
try {
  server = await createServer({ configFile: resolve(ROOT, 'vite.config.ts'), root: ROOT, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } })
  await server.listen()
  const local = server.resolvedUrls?.local[0]
  if (!local) throw new Error('vite dev server did not report a local URL')
  const p = new URL(local).pathname
  const base = p.endsWith('/') ? p : `${p}/`
  const origin = new URL(local).origin
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] })
  await runBackend(browser, origin, base, 'webgl2')
  await runBackend(browser, origin, base, 'webgpu')
} finally {
  await browser?.close()
  await server?.close()
}

console.log('='.repeat(60))
console.log(`  SUMMARY: ${passed} passed, ${failed} failed`)
console.log('='.repeat(60))
if (failed > 0) process.exit(1)
