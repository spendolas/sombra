/**
 * SombraSlider — purpose-built slider for shader parameter tweaking
 *
 * Features:
 * - Blender-style label scrub (drag anywhere on label row)
 * - Shift+drag fine control (10x smaller step) — shift can be pressed anytime during drag
 * - Double-click to reset to default
 * - Sums while editing a value (eval-math.ts): "3*1.5", or "*2" for twice as much
 * - Up / Down while editing a value: one step, Shift for ten; Esc restores
 * - Filled track with no visible thumb
 * - Dual-thumb range mode for [min, max] pairs
 * - Track shows param range; scrub/text entry allow values beyond range. Such a
 *   value turns amber and an amber cap marks the end of the track it went past.
 * - Window-level pointer listeners for reliable drag across React re-renders
 */

import { useRef, useState, useCallback, useEffect } from 'react'
import { cn } from '@/lib/utils'
import { ds } from '@/generated/ds'
import { arrowSteps } from '@/utils/arrow-step'
import { evalMath } from '@/utils/eval-math'

interface SombraSliderProps {
  label: string | [string, string]
  value: number | [number, number]
  onChange: (value: number | [number, number]) => void
  min?: number
  max?: number
  step?: number
  /** Show and type the value as a percentage: 1 is "100%". */
  percent?: boolean
  defaultValue?: number | [number, number]
  disabled?: boolean
  className?: string
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(Math.max(v, lo), hi)
}

function snap(v: number, step: number, min: number) {
  return Math.round((v - min) / step) * step + min
}

function frac(v: number, min: number, max: number) {
  return max === min ? 0 : (v - min) / (max - min)
}

/** Which side of [min, max] `v` is on. Half a fine step of slack absorbs snapping noise. */
function outOfRange(v: number, min: number, max: number, step: number): 'under' | 'over' | null {
  const slack = step * 0.05
  if (v > max + slack) return 'over'
  if (v < min - slack) return 'under'
  return null
}

function formatValue(v: number, step: number) {
  if (step >= 1) return String(Math.round(v))
  const decimals = Math.max(0, -Math.floor(Math.log10(step)))
  return v.toFixed(decimals)
}

function SombraSlider({
  label,
  value,
  onChange,
  min = 0,
  max = 1,
  step = 0.01,
  percent = false,
  defaultValue,
  disabled = false,
  className,
}: SombraSliderProps) {
  const isRange = Array.isArray(value)
  const trackRef = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState<null | 'single' | 'lo' | 'hi'>(null)
  const [scrubbing, setScrubbing] = useState(false)
  const [editingField, setEditingField] = useState<null | 'single' | 'lo' | 'hi'>(null)
  const [editText, setEditText] = useState('')
  /** Value before the first arrow-key step of this edit, for Esc; null = not stepped. */
  const preStepValue = useRef<number | [number, number] | null>(null)

  // The value as its field shows it, and back. A percentage is typed with or without the %.
  const fieldText = useCallback(
    (v: number) => (percent ? formatValue(v * 100, step * 100) : formatValue(v, step)),
    [percent, step]
  )
  const shownText = (v: number) => fieldText(v) + (percent ? '%' : '')
  const readField = useCallback(
    (text: string, current: number) => {
      const n = percent ? evalMath(text.replace(/%/g, ''), current * 100) : evalMath(text, current)
      return n === null ? null : percent ? n / 100 : n
    },
    [percent]
  )

  // Refs for latest values (accessed in window listeners without stale closures)
  const valueRef = useRef(value)
  valueRef.current = value
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const isRangeRef = useRef(isRange)
  isRangeRef.current = isRange
  const draggingRef = useRef(dragging)
  draggingRef.current = dragging

  const valueToX = useCallback(
    (v: number) => clamp(frac(v, min, max), 0, 1),
    [min, max]
  )

  const xToValue = useCallback(
    (x: number, fineMode: boolean) => {
      const raw = min + x * (max - min)
      const s = fineMode ? step * 0.1 : step
      return clamp(snap(raw, s, min), min, max)
    },
    [min, max, step]
  )

  // -- Track drag: pointerDown on element, move/up on window ---
  const handleTrackPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (disabled || editingField) return
      e.preventDefault()
      e.stopPropagation()
      // Bind the drag to the track (survives cursor excursions / cross-origin iframes).
      // Safe: the track is a plain div (not a native range) and isn't restyled per-frame.
      try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) } catch { /* pointer already released */ }
      const rect = trackRef.current?.getBoundingClientRect()
      if (!rect) return

      const x = clamp((e.clientX - rect.left) / rect.width, 0, 1)
      const clickedVal = xToValue(x, false)

      let which: 'single' | 'lo' | 'hi' = 'single'
      if (isRange) {
        const [lo, hi] = value as [number, number]
        const dLo = Math.abs(clickedVal - lo)
        const dHi = Math.abs(clickedVal - hi)
        which = dLo <= dHi ? 'lo' : 'hi'
      }

      if (isRange) {
        const [lo, hi] = value as [number, number]
        if (which === 'lo') onChange([Math.min(clickedVal, hi), hi])
        else onChange([lo, Math.max(clickedVal, lo)])
      } else {
        onChange(clickedVal)
      }

      setDragging(which)
    },
    [disabled, editingField, isRange, value, onChange, xToValue]
  )

  // Window-level listeners for track drag
  useEffect(() => {
    if (!dragging) return

    const onMove = (e: PointerEvent) => {
      const rect = trackRef.current?.getBoundingClientRect()
      if (!rect) return
      const x = clamp((e.clientX - rect.left) / rect.width, 0, 1)
      const newVal = xToValue(x, e.shiftKey)
      const val = valueRef.current
      const ir = isRangeRef.current
      const d = draggingRef.current

      if (ir) {
        const [lo, hi] = val as [number, number]
        if (d === 'lo') onChangeRef.current([Math.min(newVal, hi), hi])
        else onChangeRef.current([lo, Math.max(newVal, lo)])
      } else {
        onChangeRef.current(newVal)
      }
    }

    const onUp = () => setDragging(null)

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [dragging, xToValue])

  // -- Label scrub: pointerDown on element, move/up on window ---
  const scrubState = useRef({
    startX: 0,
    startValue: 0,
    which: 'single' as 'single' | 'lo' | 'hi',
    moved: false,
  })

  const handleLabelPointerDown = useCallback(
    (e: React.PointerEvent, which: 'single' | 'lo' | 'hi' = 'single') => {
      if (disabled || editingField) return
      e.preventDefault()
      e.stopPropagation()

      const currentVal = isRange
        ? (which === 'lo' ? (value as [number, number])[0] : (value as [number, number])[1])
        : (value as number)

      scrubState.current = {
        startX: e.clientX,
        startValue: currentVal,
        which,
        moved: false,
      }
      setScrubbing(true)
    },
    [disabled, editingField, isRange, value]
  )

  // Window-level listeners for label scrub
  useEffect(() => {
    if (!scrubbing) return

    const onMove = (e: PointerEvent) => {
      const s = scrubState.current
      const dx = e.clientX - s.startX
      if (!s.moved && Math.abs(dx) <= 2) return
      s.moved = true

      const range = max - min
      const sensitivity = e.shiftKey ? 0.0005 : 0.003
      const raw = s.startValue + dx * range * sensitivity
      const newVal = snap(raw, e.shiftKey ? step * 0.1 : step, min)

      const val = valueRef.current
      const ir = isRangeRef.current
      if (ir) {
        const [lo, hi] = val as [number, number]
        if (s.which === 'lo') onChangeRef.current([Math.min(newVal, hi), hi])
        else onChangeRef.current([lo, Math.max(newVal, lo)])
      } else {
        onChangeRef.current(newVal)
      }
    }

    const onUp = () => setScrubbing(false)

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [scrubbing, min, max, step])

  // -- Double-click to reset ---
  const handleDoubleClick = useCallback(
    (which: 'single' | 'lo' | 'hi' = 'single') => {
      if (disabled) return
      if (defaultValue === undefined) return
      if (isRange && Array.isArray(defaultValue)) {
        const [lo, hi] = value as [number, number]
        if (which === 'lo') onChange([defaultValue[0], hi])
        else onChange([lo, defaultValue[1]])
      } else if (!isRange && typeof defaultValue === 'number') {
        onChange(defaultValue)
      }
    },
    [disabled, defaultValue, isRange, value, onChange]
  )

  // -- Click value to enter text edit mode ---
  const handleValueClick = useCallback(
    (e: React.MouseEvent, which: 'single' | 'lo' | 'hi') => {
      if (disabled) return
      if (scrubState.current.moved) return
      e.stopPropagation()
      const v = isRange
        ? (which === 'lo' ? (value as [number, number])[0] : (value as [number, number])[1])
        : (value as number)
      preStepValue.current = null
      setEditText(fieldText(v))
      setEditingField(which)
    },
    [disabled, isRange, value, fieldText]
  )

  /** Store `v` in the edited field, keeping lo <= hi. Returns what was stored. */
  const applyEdit = useCallback(
    (which: 'single' | 'lo' | 'hi', v: number) => {
      if (!isRange) {
        onChange(v)
        return v
      }
      const [lo, hi] = value as [number, number]
      const next = which === 'lo' ? Math.min(v, hi) : Math.max(v, lo)
      onChange(which === 'lo' ? [next, hi] : [lo, next])
      return next
    },
    [isRange, value, onChange]
  )

  const commitEdit = useCallback(
    (which: 'single' | 'lo' | 'hi') => {
      const current = isRange ? (value as [number, number])[which === 'lo' ? 0 : 1] : (value as number)
      const parsed = readField(editText, current)
      // Untouched text (or text the arrow keys already applied) is not an edit.
      if (parsed !== null && editText !== fieldText(current)) {
        applyEdit(which, snap(parsed, step, min))
      }
      setEditingField(null)
    },
    [editText, min, step, isRange, value, applyEdit, fieldText, readField]
  )

  const handleEditKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>, which: 'single' | 'lo' | 'hi') => {
      if (e.key === 'Enter') commitEdit(which)
      if (e.key === 'Escape') {
        if (preStepValue.current !== null) onChange(preStepValue.current)
        setEditingField(null)
      }
      const steps = arrowSteps(e)
      if (steps === 0) return
      e.preventDefault() // the caret jumping to the start / end
      const current = isRange ? (value as [number, number])[which === 'lo' ? 0 : 1] : (value as number)
      // Step from the exact value unless the text was changed: it shows fewer digits.
      const typed = readField(editText, current)
      const from = typed === null || editText === fieldText(current) ? current : typed
      preStepValue.current ??= value
      setEditText(fieldText(applyEdit(which, snap(from + steps * step, step, min))))
    },
    [commitEdit, applyEdit, editText, isRange, value, onChange, step, min, fieldText, readField]
  )

  // Sync dragging cursor style on body
  useEffect(() => {
    if (dragging || scrubbing) {
      document.body.style.cursor = 'ew-resize'
      return () => { document.body.style.cursor = '' }
    }
  }, [dragging, scrubbing])

  // -- Render ---
  const labels = Array.isArray(label) ? label : [label]
  const vals = isRange ? (value as [number, number]) : [value as number]
  const sides = vals.map((v) => outOfRange(v, min, max, step))
  const over = sides.includes('over')
  const under = sides.includes('under')
  const valueClass = (i: number) => (sides[i] ? ds.floatSlider.valueOut : ds.floatSlider.value)
  const rangeHint = over || under
    ? `Outside the slider's range (${shownText(min)} to ${shownText(max)})`
    : undefined

  return (
    <div
      className={cn(
        ds.floatSlider.root,
        // touch-action:none here covers the whole widget (track + label scrub) via
        // ancestor intersection, so a pen/touch drag can't be claimed as a pan/scroll.
        'touch-none',
        disabled && 'opacity-[var(--disabled-opacity)] pointer-events-none',
        className
      )}
    >
      {/* Label + value row */}
      <div
        className={cn(ds.floatSlider.labelRow, isRange && 'justify-between')}
        title={rangeHint}
        onDoubleClick={() => handleDoubleClick(isRange ? 'lo' : 'single')}
      >
        {isRange ? (
          <>
            {/* Lo label + value */}
            <div
              className="flex items-center gap-xs"
              onPointerDown={(e) => handleLabelPointerDown(e, 'lo')}
            >
              <span className={ds.floatSlider.label}>{labels[0]}</span>
              {editingField === 'lo' ? (
                <input
                  autoFocus
                  className={cn("w-10", ds.floatSlider.input)}
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  onBlur={() => commitEdit('lo')}
                  onKeyDown={(e) => handleEditKeyDown(e, 'lo')}
                  onFocus={(e) => e.target.select()}
                />
              ) : (
                <span
                  className={valueClass(0)}
                  onClick={(e) => handleValueClick(e, 'lo')}
                >
                  {shownText(vals[0])}
                </span>
              )}
            </div>
            {/* Hi label + value */}
            <div
              className="flex items-center gap-xs"
              onPointerDown={(e) => handleLabelPointerDown(e, 'hi')}
              onDoubleClick={(e) => { e.stopPropagation(); handleDoubleClick('hi') }}
            >
              {editingField === 'hi' ? (
                <input
                  autoFocus
                  className={cn("w-10", ds.floatSlider.input)}
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  onBlur={() => commitEdit('hi')}
                  onKeyDown={(e) => handleEditKeyDown(e, 'hi')}
                  onFocus={(e) => e.target.select()}
                />
              ) : (
                <span
                  className={valueClass(1)}
                  onClick={(e) => handleValueClick(e, 'hi')}
                >
                  {shownText(vals[isRange ? 1 : 0])}
                </span>
              )}
              <span className={ds.floatSlider.label}>{labels[1] || labels[0]}</span>
            </div>
          </>
        ) : (
          <div
            className="flex justify-between items-center w-full"
            onPointerDown={(e) => handleLabelPointerDown(e, 'single')}
          >
            <span className={ds.floatSlider.label}>{labels[0]}</span>
            {editingField === 'single' ? (
              <input
                autoFocus
                className={cn("w-12", ds.floatSlider.input)}
                value={editText}
                onChange={(e) => setEditText(e.target.value)}
                onBlur={() => commitEdit('single')}
                onKeyDown={(e) => handleEditKeyDown(e, 'single')}
                onFocus={(e) => e.target.select()}
              />
            ) : (
              <span
                className={valueClass(0)}
                onClick={(e) => handleValueClick(e, 'single')}
              >
                {shownText(vals[0])}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Track, inside Figma's 16 px slider area (106:281): the area takes the
          press, so the hit target is 16 px tall while the track stays 6 px. */}
      <div className={ds.floatSlider.trackArea} title={rangeHint} onPointerDown={handleTrackPointerDown}>
      <div
        ref={trackRef}
        className={cn(ds.sliderTrack.track, "cursor-ew-resize overflow-hidden")}
      >
        {isRange ? (
          <div
            className={ds.sliderTrack.fill}
            style={{
              left: `${valueToX(vals[0]) * 100}%`,
              width: `${(valueToX(vals[1]) - valueToX(vals[0])) * 100}%`,
            }}
          />
        ) : (
          <div
            className={cn(ds.sliderTrack.fill, "left-0")}
            style={{ width: `${valueToX(vals[0]) * 100}%` }}
          />
        )}
        {under && <div className={ds.sliderTrack.capUnder} data-part="cap-under" />}
        {over && <div className={ds.sliderTrack.capOver} data-part="cap-over" />}
      </div>
      </div>
    </div>
  )
}

export { SombraSlider }
export type { SombraSliderProps }
