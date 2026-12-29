/**
 * Dev-only host page for the pointer + host-supplied image demo (docs/embed-inputs/).
 * It plays the part of a third-party site: it mounts the published scene and FEEDS it —
 * a smoothed pointer (position, velocity, active) and a changing source (canvas / file /
 * webcam). Everything visual is built in the scene; this page only supplies values.
 * Run: `npm run dev`, open /embed-inputs-demo.html. Build the scene first with
 * `npx tsx scripts/build-pointer-demo.ts` if docs/embed-inputs/ is missing.
 */
import { mount, type SceneHandle } from './embed/player'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const box = $<HTMLDivElement>('box')
const msg = $<HTMLSpanElement>('msg')

const h: SceneHandle = await mount(box, { src: '/docs/embed-inputs/pointer-warp.ombra', debug: true })

let stopSource: (() => void) | null = null

// ── pointer: raw position → smoothed position + velocity, decaying to 0 when still ──
let target = { x: 0.5, y: 0.5 }, pos = { x: 0.5, y: 0.5 }, vel = { x: 0, y: 0 }
let active = false, last = performance.now()
const setTarget = (e: PointerEvent) => {
  const r = box.getBoundingClientRect()
  target = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  active = true
}
box.addEventListener('pointerdown', setTarget)
box.addEventListener('pointermove', setTarget)
const leave = () => { active = false }
box.addEventListener('pointerleave', leave)
box.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') leave() })   // a touch ends: not "hovering" any more
box.addEventListener('pointercancel', leave)

function frame(now: number) {
  const dt = Math.max(1e-3, (now - last) / 1000); last = now
  const k = 1 - Math.exp(-dt * 14)
  const px = pos.x, py = pos.y
  pos = { x: pos.x + (target.x - pos.x) * k, y: pos.y + (target.y - pos.y) * k }
  const vx = (pos.x - px) / dt, vy = (pos.y - py) / dt
  vel = { x: vel.x + (vx - vel.x) * 0.3, y: vel.y + (vy - vel.y) * 0.3 }   // low-pass; decays to 0 when still
  h.setPointer({ x: pos.x, y: pos.y, vx: vel.x, vy: vel.y, active })
  requestAnimationFrame(frame)
}

// ── sources ──
function showSource(label: string, src: Parameters<SceneHandle['setImage']>[1], stop?: () => void) {
  stopSource?.(); stopSource = stop ?? null
  msg.textContent = `${label} → setImage('source')`
  h.setImage('source', src)
}
function animatedCanvas() {
  const c = document.createElement('canvas'); c.width = 640; c.height = 360
  const x = c.getContext('2d')!
  let raf = 0
  const draw = (t: number) => {
    const g = x.createLinearGradient(0, 0, 640, 360)
    g.addColorStop(0, `hsl(${(t / 30) % 360} 80% 55%)`); g.addColorStop(1, `hsl(${(t / 30 + 120) % 360} 80% 45%)`)
    x.fillStyle = g; x.fillRect(0, 0, 640, 360)
    x.fillStyle = '#fff'; x.font = 'bold 120px sans-serif'; x.textAlign = 'center'; x.fillText('SOMBRA', 320, 220)
    h.setImage('source', c)          // a canvas is copied at call time: call again per redraw
    raf = requestAnimationFrame(draw)
  }
  raf = requestAnimationFrame(draw)
  stopSource?.(); stopSource = () => cancelAnimationFrame(raf)
  msg.textContent = "animated canvas → setImage('source', canvas) every frame"
}

msg.textContent = h.ok ? `host images: ${h.hostImages().map((i) => i.name).join(', ')}` : `failed: ${h.error?.message}`
requestAnimationFrame(frame)
animatedCanvas()

$('b-canvas').onclick = animatedCanvas
$('b-ph').onclick = () => { stopSource?.(); stopSource = null; h.setImage('source', null); msg.textContent = 'placeholder restored' }
$<HTMLInputElement>('file').onchange = (e) => {
  const f = (e.target as HTMLInputElement).files?.[0]; if (!f) return
  const url = URL.createObjectURL(f)
  if (f.type.startsWith('video/')) {
    const v = document.createElement('video'); v.src = url; v.loop = true; v.muted = true; v.playsInline = true
    void v.play(); showSource('video file', v, () => { v.pause(); URL.revokeObjectURL(url) })
  } else {
    const i = new Image(); i.src = url; showSource('image file', i, () => URL.revokeObjectURL(url))
  }
}
$('b-cam').onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true })
    const v = document.createElement('video'); v.srcObject = stream; v.muted = true; v.playsInline = true
    await v.play(); showSource('webcam', v, () => stream.getTracks().forEach((t) => t.stop()))
  } catch (e) { msg.textContent = `webcam: ${(e as Error).message}` }
}
