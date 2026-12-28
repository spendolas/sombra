/**
 * Turns mouse, finger and pen events into the eased PointerState the Pointer node reads.
 *
 * Presence: a mouse or pen counts while it hovers the canvas; a finger counts only while it is
 * down, since touch has no hover. Pressure: real for a pen, otherwise equal to presence.
 * Position, presence and pressure all ease by `smoothing` (0 = immediate). The frame loop runs
 * only while something still moves.
 */
import type { PointerState } from './types'

export interface PointerFeedOptions {
  /** Where to listen: the canvas's element, or window when overlays cover the canvas. */
  target: Window | HTMLElement
  rect: () => DOMRect | undefined
  /** Returns false when the scene does not read the pointer. */
  send: (p: PointerState) => boolean
  /** 0-1, read every frame. */
  smoothing: () => number
}

/** Slowest easing time constant, in seconds, at smoothing 1. */
const MAX_TAU = 0.8

export function createPointerFeed({ target, rect, send, smoothing }: PointerFeedOptions): () => void {
  const goal = { x: 0.5, y: 0.5, presence: 0, pressure: 0 }
  const now = { x: 0.5, y: 0.5, presence: 0, pressure: 0 }
  let touchId: number | null = null
  let raf = 0
  let last = 0

  const frame = (t: number) => {
    const dt = Math.min(0.1, Math.max(0.001, (t - last) / 1000))
    last = t
    const s = Math.min(1, Math.max(0, smoothing()))
    const k = s === 0 ? 1 : 1 - Math.exp(-dt / (MAX_TAU * s * s))
    const px = now.x, py = now.y
    let moving = false
    for (const key of ['x', 'y', 'presence', 'pressure'] as const) {
      const d = goal[key] - now[key]
      if (Math.abs(d) < 0.0005) now[key] = goal[key]
      else { now[key] += d * k; moving = true }
    }
    const vx = (now.x - px) / dt, vy = (now.y - py) / dt
    const read = send({ x: now.x, y: now.y, vx, vy, active: goal.presence > 0, presence: now.presence, pressure: now.pressure })
    // One more frame after the last move, so speed is sent as 0.
    raf = read && (moving || vx !== 0 || vy !== 0) ? requestAnimationFrame(frame) : 0
  }
  const wake = () => {
    if (raf) return
    last = performance.now()
    raf = requestAnimationFrame(frame)
  }

  const leave = () => {
    if (goal.presence === 0 && goal.pressure === 0) return
    goal.presence = goal.pressure = 0 // position stays, so the effect fades out where it was
    wake()
  }
  const place = (e: PointerEvent) => {
    const r = rect()
    if (!r || r.width === 0 || r.height === 0) return
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height
    const touching = e.pointerType === 'touch' && e.pointerId === touchId
    if (!touching && (x < 0 || x > 1 || y < 0 || y > 1)) return leave()
    goal.x = x
    goal.y = y
    // Arriving: start here instead of gliding in from the last place.
    if (goal.presence === 0 && now.presence < 0.02) { now.x = x; now.y = y }
    goal.presence = 1
    // Some tablet drivers report a pen as a mouse; a value other than the fixed 0 / 0.5 / 1 gives it away.
    const pen = e.pointerType === 'pen' || (e.pointerType === 'mouse' && ![0, 0.5, 1].includes(e.pressure))
    goal.pressure = pen ? (e.buttons ? e.pressure : 0) : 1
    wake()
  }

  const down = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      const r = rect()
      if (touchId !== null || !r) return
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return
      touchId = e.pointerId
    }
    place(e)
  }
  const move = (e: PointerEvent) => { if (e.pointerType !== 'touch' || e.pointerId === touchId) place(e) }
  const end = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') { if (e.type === 'pointercancel') leave(); else place(e); return }
    if (e.pointerId !== touchId) return
    touchId = null
    leave()
  }
  /** The mouse or pen left the page or the element. */
  const out = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return
    const to = e.relatedTarget as Node | null
    if (!to || (target instanceof HTMLElement && !target.contains(to))) leave()
  }

  const on = [['pointerdown', down], ['pointermove', move], ['pointerup', end], ['pointercancel', end], ['pointerout', out]] as const
  for (const [type, fn] of on) target.addEventListener(type, fn as EventListener, true)
  return () => {
    cancelAnimationFrame(raf)
    for (const [type, fn] of on) target.removeEventListener(type, fn as EventListener, true)
  }
}
