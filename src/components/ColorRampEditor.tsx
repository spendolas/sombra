/**
 * ColorRampEditor - the gradient control of the Color Ramp and Gradient nodes. The bar is drawn with
 * the shader's own maths. Press it to add a stop, drag a pin to move it, off the bar to remove it.
 * The row under the bar belongs to what is selected: one stop, or else the whole gradient.
 *
 * What an edit does to the list of stops is in nodes/color/ramp-edit.ts, text in ramp-text.ts.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Select as SelectPrimitive } from 'radix-ui'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { useGraphStore } from '@/stores/graphStore'
import { useParamPreview, useParamPreviewStore } from '@/stores/paramPreviewStore'
import { CHECKER_STYLE } from '@/components/ColorSwatch'
import { CopyPasteField } from '@/components/CopyPasteField'
import { RgbaColorPicker, type Rgba } from '@/components/RgbaColorPicker'
import { icons } from '@/components/icons'
import { INTERPOLATIONS, normalizeStops, rampColor, sortStops, type Interpolation, type RampStop } from '@/nodes/color/ramp-stops'
import { addStop, leaveCopy, moveStop, pinPlaces, removeStop, reverseStops, spaceEvenly, withMid } from '@/nodes/color/ramp-edit'
import { RAMP_PRESETS, rampPreset, rampPresetName } from '@/nodes/color/ramp-presets'
import { MAX_STOPS, colorHex, makeStops, parseRamp, percent, rampCss, rampText } from '@/nodes/color/ramp-text'
import { arrowSteps } from '@/utils/arrow-step'
import { cssColor } from '@/utils/css-color'
import { evalMath } from '@/utils/eval-math'
import { cn } from '@/lib/utils'
import { ds } from '@/generated/ds'

/** All in the track's own px, whatever the canvas zoom. */
const PIN_GAP = 11.5
const OVERHANG = 3
/** A stop this close to another joins it, a midpoint this close to the middle centres. */
const MAGNET = 2.5
/** A stop dragged past these heights is off the bar. */
const OFF_ABOVE = -22, OFF_BELOW = 64
/** Shorter pieces have no room for a midpoint to grab. */
const MID_ROOM = 24
const DOUBLE_TAP_MS = 350

const MODES: Record<Interpolation, { label: string; icon: string }> = {
  smooth: { label: 'Smooth', icon: 'M1 12C9 12 17 1 25 1' },
  linear: { label: 'Linear', icon: 'M1 12L25 1' },
  constant: { label: 'Constant', icon: 'M1 12H9V6.5H17V1H25' },
}

const rgba = ([r, g, b, a]: Rgba) => `rgba(${[r, g, b].map((v) => Math.round(v * 255)).join(', ')}, ${a})`
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const pickerOpen = () => document.querySelector('[data-slot="color-picker"]') !== null

/** The gradient as the shader gives it, over a checker. */
function RampBar({ stops, mode, detail, className }: { stops: readonly RampStop[]; mode: Interpolation; detail: number; className: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const g = ref.current?.getContext('2d')
    if (!g) return
    const img = g.createImageData(detail, 1)
    for (let i = 0; i < detail; i++) img.data.set(rampColor(stops, mode, (i + 0.5) / detail).map((v) => Math.round(v * 255)), i * 4)
    g.putImageData(img, 0, 0)
  }, [stops, mode, detail])
  return (
    <span className={className} style={CHECKER_STYLE}>
      <canvas ref={ref} width={detail} height={1} className="block w-full h-full" />
    </span>
  )
}

/** A stop's place, typed as a percentage. */
function PlaceField({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const read = () => (draft === null ? null : evalMath(draft.replace(/%/g, ''), value * 100))
  const commit = () => {
    const n = read()
    if (n !== null) onChange(clamp01(n / 100))
    setDraft(null)
  }
  return (
    <input
      type="text"
      inputMode="decimal"
      spellCheck={false}
      autoComplete="off"
      aria-label="Position"
      value={draft ?? percent(value)}
      className={ds.gradientEditor.position}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') setDraft(null)
        const steps = arrowSteps(e)
        if (steps === 0) return
        e.preventDefault()
        onChange(clamp01(Math.round((read() ?? value * 100) + steps) / 100))
        setDraft(null)
      }}
    />
  )
}

function RowButton({ icon, label, ...props }: { icon: 'reverse' | 'spaceEvenly' | 'trash'; label: string; onClick: () => void; disabled?: boolean }) {
  const Icon = icons[icon]
  return (
    <button type="button" title={label} aria-label={label} className={cn(ds.segmented.segment, 'flex-none w-select-h disabled:opacity-40')} {...props}>
      <Icon className="w-3.5 h-3.5" />
    </button>
  )
}

/** What is under the pointer: a stop, the midpoint after a stop, or a free place on the bar. */
type Target = { stop: string } | { mid: string } | { free: number }

export function ColorRampEditor({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useGraphStore((s) => s.updateNodeData)
  const preview = useParamPreview(nodeId)
  const tried = useParamPreviewStore((s) => (s.preview?.nodeId === nodeId ? s.preview.params : null))
  const stops = useMemo(() => sortStops(normalizeStops(data.stops)), [data.stops])
  const mode = (data.interpolation as Interpolation) || 'smooth'

  const root = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const [hover, setHover] = useState<Target | null>(null)
  /** The drag going on. `lift` is how far a stop is pulled off the bar; it is out of the gradient then. */
  const [held, setHeld] = useState<{ stop: RampStop; lift: number | null } | { mid: string } | null>(null)
  const lastTap = useRef({ mid: '', time: 0 })
  /** The preset menu opens on its first item. That is not trying it, until the pointer or the keys are used. */
  const browsing = useRef(false)

  // The stops as they are now, also from inside a drag that outlives a render.
  const params = () => useGraphStore.getState().nodes.find((n) => n.id === nodeId)?.data.params ?? {}
  const read = () => sortStops(normalizeStops(params().stops))
  const write = (next: readonly RampStop[]) => updateNodeData(nodeId, { params: { ...params(), stops: next } })
  const replace = (id: string, change: (s: RampStop) => RampStop) => write(read().map((s) => (s.id === id ? change(s) : s)))

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(track.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => () => preview('stops', null), [preview])

  const sel = stops.find((s) => s.id === selected) ?? null
  useEffect(() => {
    if (selected === null) return
    const press = (e: PointerEvent) => {
      const at = e.target as Element
      if (!root.current?.contains(at) && !at.closest?.('[data-slot="color-picker"]')) setSelected(null)
    }
    window.addEventListener('pointerdown', press, true)
    return () => window.removeEventListener('pointerdown', press, true)
  }, [selected])

  // ── What shows ──
  const triedStops = tried?.stops as RampStop[] | undefined
  const shownStops = triedStops ?? stops
  const shownMode = (tried?.interpolation as Interpolation | undefined) ?? mode
  const heldStop = held && 'stop' in held ? held : null
  const lift = heldStop?.lift ?? null
  const pins = heldStop && lift !== null ? moveStop([...stops.filter((s) => s.id !== heldStop.stop.id), heldStop.stop], heldStop.stop.id, heldStop.stop.position) : stops
  const heldAt = heldStop ? pins.findIndex((s) => s.id === heldStop.stop.id) : -1
  const places = pinPlaces(pins, width, PIN_GAP, OVERHANG, heldAt)
  const selectedAt = stops.findIndex((s) => s.id === selected)
  const mids = mode === 'constant' || triedStops || lift !== null ? [] : stops.flatMap((s, i) => {
    const next = stops[i + 1]
    if (!next || (next.position - s.position) * width <= MID_ROOM) return []
    if (stops.length > 2 && (selectedAt < 0 || (i !== selectedAt && i !== selectedAt - 1))) return []
    return [{ stop: s, x: (s.position + (next.position - s.position) * (s.mid ?? 0.5)) * width }]
  })
  const heldMid = held && 'mid' in held ? mids.find((m) => m.stop.id === held.mid) : undefined

  // ── Pointer ──
  const at = (e: { clientX: number; clientY: number }) => {
    const r = track.current!.getBoundingClientRect(), zoom = r.width / track.current!.offsetWidth
    return { x: (e.clientX - r.left) / zoom, y: (e.clientY - r.top) / zoom }
  }
  const targetAt = (e: React.PointerEvent): Target => {
    const p = at(e), mouse = e.pointerType === 'mouse'
    const near = [
      ...pins.map((s, i) => ({ to: { stop: s.id }, d: Math.abs(places[i] - p.x), reach: mouse ? 8 : 15 })),
      ...mids.filter(() => p.y > 20).map((m) => ({ to: { mid: m.stop.id }, d: Math.abs(m.x - p.x), reach: mouse ? 7 : 14 })),
    ].filter((n) => n.d <= n.reach).sort((a, b) => a.d - b.d)
    return near[0]?.to ?? { free: clamp01(p.x / width) }
  }
  const openPicker = () => root.current?.querySelector<HTMLElement>('[data-slot="ramp-color"] button')?.click()

  /** Follows the pointer until it is let go. */
  const follow = (move: (e: PointerEvent) => void, end: (cancelled: boolean) => void) => {
    const up = (e: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      setHeld(null)
      end(e.type === 'pointercancel')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const dragMid = (id: string, grip: number) => {
    setHeld({ mid: id })
    follow((e) => {
      const list = read(), i = list.findIndex((s) => s.id === id), a = list[i], b = list[i + 1]
      if (!a || !b) return
      const length = b.position - a.position
      const m = ((at(e).x - grip) / width - a.position) / length
      const centred = Math.abs(m - 0.5) * length * width < MAGNET
      replace(id, (s) => withMid(s, e.shiftKey ? Math.round(m * 20) / 20 : centred ? 0.5 : m))
    }, () => {})
  }

  const dragStop = (id: string, grip: number, start: { clientX: number; clientY: number }, onTap?: () => void) => {
    let own = read().find((s) => s.id === id), moved = false, off = false
    if (!own) return
    follow((e) => {
      if (!moved && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 3) return
      moved = true
      const p = at(e), raw = clamp01((p.x - grip) / width)
      const others = read().filter((s) => s.id !== id)
      const [closest] = [...others].sort((a, b) => Math.abs(a.position - raw) - Math.abs(b.position - raw))
      const joins = Math.abs(closest.position - raw) * width < MAGNET
      const list = moveStop([...others, own!], id, e.shiftKey ? Math.round(raw * 20) / 20 : joins ? closest.position : raw, raw)
      own = list.find((s) => s.id === id)!
      off = others.length >= 2 && (p.y < OFF_ABOVE || p.y > OFF_BELOW)
      write(off ? others : list)
      setHeld({ stop: own, lift: off ? p.y - 21 : null })
    }, (cancelled) => {
      if (off && cancelled) write(moveStop([...read(), own!], id, own!.position))
      else if (off) setSelected(null)
      else if (!moved && !cancelled) onTap?.()
    })
  }

  const press = (e: React.PointerEvent) => {
    if (e.button !== 0 || !e.isPrimary || width === 0) return
    // Keys go to the track, so Delete removes the stop and never the node.
    track.current?.focus({ preventScroll: true })
    setHover(null)
    const target = targetAt(e), x = at(e).x
    if ('mid' in target) {
      const { mid } = target, twice = lastTap.current.mid === mid && e.timeStamp - lastTap.current.time < DOUBLE_TAP_MS
      lastTap.current = { mid: twice ? '' : mid, time: e.timeStamp }
      if (twice) replace(mid, (s) => withMid(s, 0.5))
      else dragMid(mid, x - mids.find((m) => m.stop.id === mid)!.x)
    } else if ('stop' in target) {
      const id = target.stop, again = id === selected && !e.altKey && !pickerOpen()
      if (e.altKey) write(leaveCopy(read(), id))
      setSelected(id)
      dragStop(id, x - places[pins.findIndex((s) => s.id === id)], e, again ? openPicker : undefined)
    } else {
      const added = addStop(read(), mode, target.free)
      setSelected(added?.id ?? null)
      if (!added) return
      write(added.stops)
      dragStop(added.id, 0, e)
    }
  }

  // ── Keyboard, for the selected stop ──
  const remove = (id: string) => {
    write(removeStop(read(), id))
    setSelected(null)
    track.current?.focus({ preventScroll: true })
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || (e.key === 'Escape' && pickerOpen())) return
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]
    const isDelete = e.key === 'Delete' || e.key === 'Backspace'
    if (!step && !isDelete && !['Enter', ' ', 'Escape'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    if (!sel) return
    if (step) {
      // Passing another stop reorders the pins, which drops the focus.
      const onPin = document.activeElement !== track.current
      flushSync(() => write(moveStop(read(), sel.id, clamp01(sel.position + step * (e.shiftKey ? 0.1 : 0.01)), sel.position)))
      if (onPin) track.current?.querySelector<HTMLElement>(`[data-stop="${sel.id}"]`)?.focus({ preventScroll: true })
    } else if (isDelete) {
      if (stops.length > 2) remove(sel.id)
    } else if (e.key === 'Escape') setSelected(null)
    else openPicker()
  }

  const hoverStop = hover && 'stop' in hover ? hover.stop : null
  const cursor = heldStop ? 'cursor-grabbing' : heldMid || (hover && 'mid' in hover) ? 'cursor-ew-resize' : hoverStop ? 'cursor-grab' : 'cursor-crosshair'
  const tip = heldStop ? { x: places[heldAt], text: lift === null ? percent(heldStop.stop.position) : 'Release to remove' }
    : heldMid ? { x: heldMid.x, text: percent(heldMid.stop.mid ?? 0.5) } : null
  const name = rampPresetName(stops)

  return (
    <div className="px-handle-offset">
      <div ref={root} className={ds.gradientEditor.root} data-slot="gradient-editor">
        <Select
          value={name ?? ''}
          onOpenChange={(open) => { browsing.current = false; if (open) setSelected(null) }}
          onValueChange={(n) => { const p = rampPreset(n); if (p) write(makeStops(p.stops.map(({ position, color }) => ({ position, color })), read())) }}
          onPreview={(n) => { if (n === null || browsing.current) preview('stops', n === null ? null : rampPreset(n)?.stops) }}
        >
          <SelectTrigger aria-label="Gradient preset">{name ?? 'Custom'}</SelectTrigger>
          <SelectContent position="popper" align="start" className="max-w-[calc(100vw-16px)]" onKeyDownCapture={() => { browsing.current = true }} onPointerMoveCapture={() => { browsing.current = true }}>
            {RAMP_PRESETS.map((g) => (
              <SelectPrimitive.Group key={g.group}>
                <SelectPrimitive.Label className={ds.gradientEditor.presetGroup}>{g.group}</SelectPrimitive.Label>
                <div className="grid grid-cols-2 gap-xs">
                  {g.items.map((p) => (
                    <SelectItem
                      key={p.name}
                      value={p.name}
                      textValue={p.name}
                      onPointerMove={(e) => { if (e.pointerType === 'mouse' && tried?.stops !== p.stops) preview('stops', p.stops) }}
                    >
                      <RampBar stops={p.stops} mode={mode} detail={320} className="block w-40 h-6 rounded-sm overflow-hidden" />
                      <span className="block pt-xs">{p.name}</span>
                    </SelectItem>
                  ))}
                </div>
              </SelectPrimitive.Group>
            ))}
          </SelectContent>
        </Select>

        <div
          ref={track}
          role="group"
          aria-label="Gradient stops"
          tabIndex={-1}
          className={cn(ds.gradientEditor.track, 'nokey', cursor)}
          onPointerDown={press}
          onMouseDown={(e) => e.preventDefault()}
          onPointerMove={(e) => { if (!held && e.pointerType === 'mouse') setHover(targetAt(e)) }}
          onPointerLeave={() => setHover(null)}
          onDoubleClick={(e) => e.stopPropagation()}
          onKeyDown={onKeyDown}
        >
          <RampBar stops={shownStops} mode={shownMode} detail={1024} className={ds.gradientEditor.bar} />
          {!triedStops && pins.map((s, i) => (
            <button
              key={s.id}
              type="button"
              role="slider"
              data-stop={s.id}
              aria-label={`Stop ${i + 1}, ${colorHex(s.color)}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(s.position * 100)}
              className={cn(s.id === selected ? ds.gradientEditor.pinSelected : ds.gradientEditor.pin, hoverStop === s.id && 'brightness-110', i === heldAt && lift !== null && 'opacity-60')}
              style={{ ...CHECKER_STYLE, left: places[i], ...(i === heldAt && lift !== null && { top: lift }) }}
              onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setSelected(s.id) }}
            >
              <span className="absolute inset-0" style={{ background: rgba(s.color) }} />
            </button>
          ))}
          {hover && 'free' in hover && !held && !triedStops && stops.length < MAX_STOPS && (
            <span className={ds.gradientEditor.pinGhost} style={{ left: hover.free * width, background: rgba(rampColor(stops, mode, hover.free)) }} data-slot="ramp-ghost" />
          )}
          {mids.map((m) => <span key={m.stop.id} data-mid={m.stop.id} className={ds.gradientEditor.mid} style={{ left: m.x }} />)}
          {tip && <span className={ds.gradientEditor.tip} style={{ left: tip.x }}>{tip.text}</span>}
        </div>

        {sel || heldStop ? (
          <div className={ds.gradientEditor.row} data-slot="ramp-stop-tools">
            <div className="flex flex-1 min-w-0" data-slot="ramp-color">
              <RgbaColorPicker
                key={selected}
                triggerHex
                keepClear={track}
                label="Stop colour"
                value={(sel ?? heldStop!.stop).color}
                onChange={(color) => { if (selected) replace(selected, (s) => ({ ...s, color })) }}
              />
            </div>
            <PlaceField
              value={(sel ?? heldStop!.stop).position}
              onChange={(v) => { if (sel) write(moveStop(read(), sel.id, v, sel.position)) }}
            />
            <RowButton icon="trash" label="Delete stop" disabled={stops.length <= 2} onClick={() => { if (sel) remove(sel.id) }} />
          </div>
        ) : (
          <CopyPasteField
            data-slot="ramp-text"
            text={rampText(stops)}
            copyText={rampCss(stops, mode)}
            label="Colours as text"
            copyLabel="Copy as CSS"
            title="Paste a CSS gradient, a list of colours, a Coolors link or SVG stops."
            copyInside
            onCommit={(text) => write(parseRamp(text, cssColor, mode, read()))}
          >
            <RowButton icon="reverse" label="Reverse" onClick={() => write(reverseStops(read(), mode))} />
            <RowButton icon="spaceEvenly" label="Space evenly" onClick={() => write(spaceEvenly(read(), mode))} />
          </CopyPasteField>
        )}

        <div className={ds.gradientEditor.labelRow}>
          <span>Interpolation</span>
          <span className={ds.gradientEditor.labelValue}>{MODES[shownMode].label}</span>
        </div>
        <div className={ds.segmented.group} role="radiogroup" aria-label="Interpolation" onPointerLeave={() => preview('interpolation', null)}>
          {INTERPOLATIONS.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              aria-label={MODES[m].label}
              title={MODES[m].label}
              className={mode === m ? ds.segmented.segmentActive : ds.segmented.segment}
              onPointerEnter={(e) => { if (e.pointerType === 'mouse') preview('interpolation', m) }}
              onClick={() => { preview('interpolation', null); updateNodeData(nodeId, { params: { ...params(), interpolation: m } }) }}
            >
              <svg width={26} height={13} viewBox="0 0 26 13" className="fill-none stroke-current" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"><path d={MODES[m].icon} /></svg>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
