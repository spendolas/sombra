/**
 * Opening a made node grows it into the canvas; closing shrinks it back.
 *
 * The real canvas swaps levels underneath a still copy of what was on screen.
 * Only once its nodes are measured and in their final place does anything move,
 * and then the canvas itself does not: a window onto it grows or shrinks
 * (clip-path), so nothing is laid out, panned or resized on the way.
 *
 * Plain DOM on purpose: the copies must be taken before React draws the new level.
 */
import { useGraphStore } from '@/stores/graphStore'

/** Keep in step with CanvasCard. */
export const CARD_INSET = 16
export const CARD_RADIUS = 24
const NODE_RADIUS = 8
const OPEN_MS = 380
const CLOSE_MS = 300
const EASING = 'cubic-bezier(0.3, 0, 0.1, 1)'
/** Give up on a level that never gets measured. */
const MAX_WAIT_MS = 1500

const ring = (shown: number) => `0 2px 6px rgb(0 0 0 / ${0.55 * shown}), 0 6px 16px rgb(0 0 0 / ${0.45 * shown}), 0 0 0 9999px color-mix(in srgb, var(--surface-elevated) ${shown * 100}%, transparent)`

interface Box { x: number; y: number; w: number; h: number }
interface Parts { root: HTMLElement; live: HTMLElement; frame: HTMLElement }
interface Pending {
  open: boolean
  /** The copy of the made node that is opened or closed, on the outer level. */
  nodeId: string
  /** A still copy of the level just left. */
  still: HTMLElement
  /** Opening: the node itself, before it goes off screen. */
  node: { copy: HTMLElement; box: Box; width: number } | null
}

let parts: Parts | null = null
let pending: Pending | null = null
let stop: (() => void) | null = null
let giveUp: ReturnType<typeof setTimeout> | undefined
let serial = 0

const boxOf = (el: Element, root: Element): Box => {
  const a = el.getBoundingClientRect(), b = root.getBoundingClientRect()
  return { x: a.x - b.x, y: a.y - b.y, w: a.width, h: a.height }
}

/** A copy that looks the same and can be neither clicked, found nor focused. */
function stillCopy(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement
  // cloneNode leaves canvases empty.
  const from = el.querySelectorAll('canvas')
  copy.querySelectorAll('canvas').forEach((c, i) => {
    try { c.getContext('2d')?.drawImage(from[i], 0, 0) } catch { /* an empty canvas has nothing to copy */ }
  })
  // Patterns and masks are found by id: two of the same would both show the live one.
  const tag = `-still${++serial}`
  const ids = new Set([...copy.querySelectorAll('svg [id]')].map((n) => n.id))
  for (const n of copy.querySelectorAll('*')) {
    for (const a of ['fill', 'mask', 'clip-path', 'marker-start', 'marker-end', 'filter']) {
      const ref = /^url\(["']?#(.+?)["']?\)$/.exec(n.getAttribute(a) ?? '')?.[1]
      if (ref && ids.has(ref)) n.setAttribute(a, `url(#${ref}${tag})`)
    }
    if (ids.has(n.id)) n.id += tag
    else n.removeAttribute('id')
    for (const a of ['data-id', 'data-testid', 'data-slot']) n.removeAttribute(a)
  }
  copy.removeAttribute('data-slot')
  copy.style.cssText += ';pointer-events:none;opacity:1;clip-path:none'
  copy.inert = true
  copy.setAttribute('aria-hidden', 'true')
  return copy
}

const cardOf = (nodeId: string) => parts?.live.querySelector<HTMLElement>(`.react-flow__node[data-id="${nodeId}"] header`)?.parentElement ?? null

function copyNode(nodeId: string): Pending['node'] {
  const card = cardOf(nodeId)
  return card && parts && { copy: stillCopy(card), box: boxOf(card, parts.root), width: card.offsetWidth }
}

/** Runs when the store changes level, before React draws it. */
function leave(open: boolean, nodeId: string): void {
  if (!parts) return
  stop?.()
  const still = document.createElement('div')
  still.dataset.slot = 'made-still'
  still.className = 'absolute inset-0 pointer-events-none'
  still.append(stillCopy(parts.live))
  if (!parts.frame.hidden) still.append(stillCopy(parts.frame))
  pending = { open, nodeId, still, node: open ? copyNode(nodeId) : null }
  parts.root.append(still)
  parts.live.style.opacity = '0'
  giveUp = setTimeout(() => stop?.(), MAX_WAIT_MS)
  stop = () => {
    clearTimeout(giveUp)
    still.remove()
    pending = stop = null
    if (parts) parts.live.style.opacity = parts.frame.style.opacity = ''
  }
}

/** The new level is on screen, measured and in its place: show it. */
export function showLevel(): void {
  if (!pending || !parts || !stop) return
  clearTimeout(giveUp) // it only guards the wait, not the movement
  const { open, still } = pending
  const { root, live, frame } = parts
  const node = pending.node ?? copyNode(pending.nodeId)
  const clear = stop
  if (!node || matchMedia('(prefers-reduced-motion: reduce)').matches) { clear(); return }

  const timing: KeyframeAnimationOptions = { duration: open ? OPEN_MS : CLOSE_MS, easing: EASING, fill: 'both' }
  const room = root.getBoundingClientRect()
  const full: Box = { x: CARD_INSET, y: CARD_INSET, w: room.width - 2 * CARD_INSET, h: room.height - 2 * CARD_INSET }
  const [from, to] = open ? [node.box, full] : [full, node.box]
  const radius = (b: Box) => (b === full ? CARD_RADIUS : NODE_RADIUS)

  // The edge, shadow and backdrop that travel with the window.
  const edge = document.createElement('div')
  edge.dataset.slot = 'made-edge'
  edge.className = 'absolute z-20 overflow-hidden pointer-events-none'
  const look = (b: Box) => ({ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px`, borderRadius: `${radius(b)}px`, boxShadow: ring(b === full ? 1 : 0) })
  // The node grows with it, and gives way to its insides.
  const scaled = (b: Box) => ({ transform: `scale(${b.w / node.width})` })
  node.copy.style.cssText += `;position:absolute;left:0;top:0;width:${node.width}px;transform-origin:0 0`
  edge.append(node.copy)

  // The window itself, onto the level inside: live when opening, the still copy when closing.
  const inner = open ? live : still.firstElementChild as HTMLElement
  const clip = (b: Box) => ({
    clipPath: `inset(${b.y - full.y}px ${full.x + full.w - b.x - b.w}px ${full.y + full.h - b.y - b.h}px ${b.x - full.x}px round ${radius(b)}px)`,
  })
  const running: Animation[] = []
  const play = (el: Element, keyframes: Keyframe[], more: KeyframeAnimationOptions = {}) => running.push(el.animate(keyframes, { ...timing, ...more }))

  live.style.opacity = ''
  if (open) {
    root.insertBefore(still, live)
    frame.style.opacity = '0' // the travelling edge becomes it
    play(still, [{ opacity: 1 }, { opacity: 0 }], { duration: OPEN_MS * 0.6 })
  } else {
    while (still.childElementCount > 1) still.lastElementChild!.remove()
    // One after the other, or both levels show through each other.
    play(still, [{ opacity: 1 }, { opacity: 0, offset: 0.35 }, { opacity: 0 }])
    play(live, [{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1, offset: 0.8 }, { opacity: 1 }])
  }
  root.append(edge)
  play(inner, [clip(from), clip(to)])
  play(edge, [look(from), look(to)])
  play(node.copy, [scaled(from), scaled(to)])
  play(node.copy, open ? [{ opacity: 1 }, { opacity: 0, offset: 0.5 }, { opacity: 0 }] : [{ opacity: 0 }, { opacity: 1, offset: 0.35 }, { opacity: 1 }])

  stop = () => {
    for (const a of running) a.cancel()
    edge.remove()
    clear()
  }
  const mine = stop
  running[1 + Number(!open)].finished.then(() => { if (stop === mine) mine() }, () => {})
}

/** Follow the open level for as long as the canvas is mounted. */
export function watchLevels(next: Parts): () => void {
  parts = next
  const off = useGraphStore.subscribe((s, was) => {
    if (s.path === was.path || s.path.join() === was.path.join()) return
    const open = s.path.length > was.path.length
    const [outer, inner] = open ? [was.path, s.path] : [s.path, was.path]
    leave(open, inner[outer.length])
  })
  return () => { off(); stop?.(); parts = null }
}
