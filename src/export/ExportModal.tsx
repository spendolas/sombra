/**
 * ExportModal — the user-facing entry point to client-side video / image-sequence
 * export. Wires together the pieces built in Tasks 2-6:
 *   - getAvailableSinks (T3, registry)     → the Format list
 *   - targetSize / computeFraming /
 *     describeResult (T6, framing)         → Size + Framing → export-frame params
 *   - runExport (T4, export-engine)        → the offline render/encode loop
 *
 * Shell/portal mirrors EmbedModal. Layout, controls, copy and behavior reproduce
 * the approved mockup at docs/superpowers/specs/2026-08-07-export-modal-mockup.html,
 * translated from its raw CSS/hex into Sombra design-system token classes.
 *
 * v1 is WebGPU-only: the export engine acquires its own GPUDevice and throws when
 * WebGPU is unavailable, so the whole Format list is gated on the active renderer
 * backend being 'webgpu'.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'
import { ds } from '@/generated/ds'
import { RgbaColorPicker, type Rgba } from '@/components/RgbaColorPicker'
import { ActionButton } from '@/components/ActionButton'
import { actionButtonClass } from '@/components/action-button-class'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { icons } from '@/components/icons'
import { arrowSteps } from '@/utils/arrow-step'
import { previewCanvasSize } from '@/utils/preview-canvas-size'
import { useCompilerStore } from '@/stores/compilerStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { isWebGL2Forced } from '@/renderer/create-renderer'
import { getAvailableSinks } from './registry'
import { runExport, type ExportJob } from './export-engine'
import { createExportDestination, ExportCancelled, sweepOpfsExportTemps } from './export-destination'
import { useExportPreview, type ExportPreviewState } from './use-export-preview'
import {
  targetSize,
  computeFraming,
  describeResult,
  type SizeSource,
  type FramingMode,
  type ViewInfo,
} from './framing'
import type { FrameSink } from './frame-sink'
// Side effect: registers the 3 built-in sinks so getAvailableSinks returns them.
import './sinks/index'

type SizeSrc = 'match' | '2x' | '4x' | 'preset' | 'custom'
type Phase = 'config' | 'running' | 'done'


const QUALITY_LABELS = ['Draft', 'Good', 'High', 'Max'] as const

const PRESETS: { value: string; label: string }[] = [
  { value: '1280x720', label: '720p · 1280 × 720' },
  { value: '1920x1080', label: '1080p · 1920 × 1080' },
  { value: '3840x2160', label: '4K · 3840 × 2160' },
  { value: '1080x1920', label: 'Vertical · 1080 × 1920' },
  { value: '1080x1080', label: 'Square · 1080 × 1080' },
]

// Matte presets expressed in rgb() (never hex literals — CLAUDE.md "no raw hex").
// The custom <input type="color"> yields a runtime hex value, which is fine.
const MATTES: { key: string; label: string; color: string }[] = [
  { key: 'black', label: 'Black', color: 'rgb(0, 0, 0)' },
  { key: 'white', label: 'White', color: 'rgb(255, 255, 255)' },
  { key: 'grey', label: 'Grey', color: 'rgb(128, 128, 128)' },
  { key: 'chroma', label: 'Chroma green', color: 'rgb(0, 177, 64)' },
]
// The background is a choice between swatches. Presets have fixed colours; the
// 'custom' swatch is a *dynamic preset* whose colour resolves live to the user's
// override, or the preview-window background when there's no override.
type MatteKey = 'black' | 'white' | 'grey' | 'chroma' | 'custom'

// Transparency checker — decorative rgba-over-token-surface pattern (no hex).
const CHECKER: React.CSSProperties = {
  backgroundImage:
    'conic-gradient(rgba(255,255,255,0.06) 0.25turn, transparent 0 0.5turn, rgba(255,255,255,0.06) 0 0.75turn, transparent 0)',
  backgroundSize: '14px 14px',
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
const aspectStr = (w: number, h: number) => {
  const g = gcd(Math.round(w), Math.round(h)) || 1
  const rw = Math.round(w / g)
  const rh = Math.round(h / g)
  // Clean ratios read as "16:9"; odd sizes reduce to ugly numbers (508:135) —
  // show a decimal "3.76:1" instead.
  if (rw > 21 || rh > 21) return `${(w / h).toFixed(2)}:1`
  return `${rw}:${rh}`
}
// Video codecs need even dimensions. Round UP to even (never down) so an odd
// source size can't silently crop a pixel row/column — Match stays lossless.
const evenDim = (n: number) => Math.max(16, (Math.round(n) + 1) & ~1)

// Sanitise a typed core name into a safe, readable filename token (lowercase,
// dashes for spaces, no filesystem-illegal characters). Empty → caller default.
const sanitizeCore = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[/\\:*?"<>|]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/^[-_.]+|[-_.]+$/g, '')

// YYYYMMDD stamp (no separators) baked into export names, so repeated exports
// version cleanly without cluttering the filename with dashes.
const dateStamp = (): string => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
}

// Map the Size controls to a SizeSource. Module-level so the codec-size probe
// (which must run in a hook before the modal's early return) and the render body
// resolve the export dimensions the SAME way.
function toSizeSource(sizeSrc: SizeSrc, preset: string, customW: number, customH: number): SizeSource {
  switch (sizeSrc) {
    case 'match':
      return { kind: 'match' }
    case '2x':
      return { kind: 'mul', factor: 2 }
    case '4x':
      return { kind: 'mul', factor: 4 }
    case 'preset': {
      const [w, h] = preset.split('x').map(Number)
      return { kind: 'preset', w, h }
    }
    case 'custom':
      return { kind: 'custom', w: Math.max(16, customW || 16), h: Math.max(16, customH || 16) }
  }
}

// The matte is a CSS colour string in the same `rgb(r, g, b)` shape as the
// presets (MATTES), so preset equality checks and the export job both work.
// Sombra's picker speaks normalized Rgba floats, so the custom colour lives in
// its own Rgba state (below) and only projects into the matte through this.
const to255 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255)
const rgbaToCss = ([r, g, b]: Rgba): string => `rgb(${to255(r)}, ${to255(g)}, ${to255(b)})`

// Parse the preview-window background colour (hex or rgb()/rgba()) into the
// picker's Rgba so the export matte can be seeded from it on launch. Alpha is
// dropped (an opaque matte); unknown formats fall back to white.
function cssToRgba(css: string): Rgba {
  const s = css.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s)
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].replace(/./g, (c) => c + c) : hex[1]
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255, 1]
  }
  const m = /^rgba?\(\s*([\d.]+)\D+([\d.]+)\D+([\d.]+)/i.exec(s)
  if (m) return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255, 1]
  return [1, 1, 1, 1]
}

/** The app exposes the active renderer instance (and its `.backend`) on the dev bridge. */
function readBackend(): 'webgpu' | 'webgl2' | 'unknown' {
  const w = window as unknown as { __sombra?: { renderer?: { backend?: 'webgpu' | 'webgl2' } } }
  const b = w.__sombra?.renderer?.backend
  return b === 'webgpu' || b === 'webgl2' ? b : 'unknown'
}

// Remembers the tallest export-modal height measured this session so reopening
// (and any settings change) starts at the tallest and never jumps. Reset on reload.
let rememberedModalH = 0

const LABEL = 'text-param font-semibold uppercase tracking-wider text-fg-subtle'
// text-balance evens the line lengths of these short hints so no lone word hangs
// on the last line (orphan).
const HINT = 'text-param text-fg-muted text-balance'
// One field shape/height for every input & select, so they align (DS tokens only).
const FIELD =
  'h-select-h rounded-sm border border-edge bg-surface-raised px-md text-mono-value text-fg outline-none transition-colors focus:border-active'
// Consistent selectable states — bg fills only, no stroke (DS buttons are borderless).
const SEG_ON = 'bg-indigo text-fg'
const SEG_OFF = 'bg-surface-raised text-fg-dim hover:bg-highlight'
const CARD_ON = 'bg-indigo text-fg'
const CARD_OFF = 'bg-surface-raised text-fg-dim hover:bg-highlight'
// ── small internal segmented control ───────────────────────────────────────
function Seg({
  options,
  value,
  onChange,
  disabled,
}: {
  options: { v: string; label: string; title?: string }[]
  value: string
  onChange: (v: string) => void
  disabled?: boolean
}) {
  return (
    <div className="flex gap-sm">
      {options.map((o) => (
        <button
          key={o.v}
          type="button"
          title={o.title}
          disabled={disabled}
          onClick={() => onChange(o.v)}
          className={cn(
            'flex h-select-h flex-1 items-center justify-center rounded-sm text-mono-value transition-colors',
            o.v === value ? SEG_ON : SEG_OFF,
            disabled && 'cursor-not-allowed opacity-40',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

// Sentence-case the first character (framing/format descriptions).
const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)

// Human-readable duration with the unit inside the field: "5s", "1m 10s".
function formatDur(s: number): string {
  const n = Math.max(1, Math.round(s))
  if (n < 60) return `${n}s`
  const m = Math.floor(n / 60)
  const r = n % 60
  return r ? `${m}m ${r}s` : `${m}m`
}

const clampInt = (v: number, min: number, max: number, fallback: number) =>
  Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback

// Evaluate a basic arithmetic expression (+ − × ÷ and parentheses) so the size
// fields accept things like "1920/2" or "1080*2". Hand-rolled recursive descent
// — never eval()/Function() (CSP-safe). Returns null on any malformed input.
function evalMath(input: string): number | null {
  const s = input.trim()
  if (s === '' || !/^[\d+\-*/(). ]+$/.test(s)) return null
  let i = 0
  const skip = () => {
    while (s[i] === ' ') i++
  }
  const factor = (): number => {
    skip()
    if (s[i] === '(') {
      i++
      const v = expr()
      skip()
      if (s[i] === ')') i++
      return v
    }
    if (s[i] === '-') {
      i++
      return -factor()
    }
    if (s[i] === '+') {
      i++
      return factor()
    }
    let num = ''
    while (i < s.length && /[\d.]/.test(s[i])) num += s[i++]
    return num === '' ? NaN : parseFloat(num)
  }
  const term = (): number => {
    let v = factor()
    skip()
    while (s[i] === '*' || s[i] === '/') {
      const op = s[i++]
      const r = factor()
      v = op === '*' ? v * r : v / r
      skip()
    }
    return v
  }
  function expr(): number {
    let v = term()
    skip()
    while (s[i] === '+' || s[i] === '-') {
      const op = s[i++]
      const r = term()
      v = op === '+' ? v + r : v - r
      skip()
    }
    return v
  }
  const result = expr()
  skip()
  return i === s.length && Number.isFinite(result) ? result : null
}

// A number field that never fights the typist: it shows raw text while focused
// and only validates (round + clamp) on blur / Enter. type=text + inputMode
// avoids the native spin arrows entirely.
function NumberField({
  value,
  onCommit,
  ariaLabel,
  min,
  max,
  className,
  allowMath,
}: {
  value: number
  onCommit: (n: number) => void
  ariaLabel: string
  min: number
  max: number
  className?: string
  /** Accept arithmetic expressions ("1920/2") — evaluated on commit. */
  allowMath?: boolean
}) {
  const [text, setText] = useState<string | null>(null)
  const commit = () => {
    if (text === null) return
    const parsed = allowMath ? evalMath(text) : Number(text)
    onCommit(clampInt(parsed ?? NaN, min, max, value))
    setText(null)
  }
  return (
    <input
      type="text"
      inputMode="numeric"
      aria-label={ariaLabel}
      value={text !== null ? text : String(value)}
      onFocus={() => setText(String(value))}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          setText(null)
          e.currentTarget.blur()
        }
        const steps = arrowSteps(e)
        if (steps !== 0) {
          e.preventDefault()
          const typed = allowMath ? evalMath(text ?? '') : Number(text)
          setText(String(clampInt((typed ?? value) + steps, min, max, value)))
        }
      }}
      className={cn(FIELD, className)}
    />
  )
}

// Duration stepper: − / value / +, with the unit shown inside and durations over
// a minute rendered human-readable ("1m 10s"). Validates on blur like NumberField.
function DurationField({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [text, setText] = useState<string | null>(null)
  const step = (d: number) => {
    setText(null)
    onChange(clampInt(Math.round(value) + d, 1, 3600, value))
  }
  const commit = () => {
    if (text === null) return
    onChange(clampInt(Number(text), 1, 3600, value))
    setText(null)
  }
  const stepBtn =
    'flex h-full flex-none items-center justify-center px-sm text-fg-subtle transition-colors hover:text-fg'
  return (
    <div className={cn(FIELD, 'flex items-center gap-0 px-0')}>
      <button type="button" aria-label="Decrease duration" onClick={() => step(-1)} className={stepBtn}>
        <icons.minus className="size-3.5" />
      </button>
      <input
        aria-label="Duration"
        value={text !== null ? text : formatDur(value)}
        onFocus={() => setText(String(Math.round(value)))}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            setText(null)
            e.currentTarget.blur()
          }
          const steps = arrowSteps(e)
          if (steps !== 0) {
            e.preventDefault()
            setText(String(clampInt(Number(text) + steps, 1, 3600, value)))
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-center text-mono-value text-fg outline-none"
      />
      <button type="button" aria-label="Increase duration" onClick={() => step(1)} className={stepBtn}>
        <icons.plus className="size-3.5" />
      </button>
    </div>
  )
}

// Persisted export choices — restored on next launch (localStorage). The
// background stores the *selected swatch* + the custom override (not a resolved
// colour), so the custom swatch keeps tracking the preview whenever it has no
// override, while an explicit pick still persists. No conflict either way.
const SETTINGS_KEY = 'sombra.export.settings.v1'
type SavedSettings = {
  quality: number
  sizeSrc: SizeSrc
  preset: string
  customW: number
  customH: number
  framing: FramingMode
  fpsChoice: string
  dur: number
  sinkId: string | null
  selectedMatte: MatteKey
  customOverride: Rgba | null
  core: string
  nameParts: NameParts
}
// Which auto-appendices are baked onto the file name. The per-frame _NNNNN index
// is NOT here — it's not a choice: PNG sequences always need it (unique frame
// names) and single-file formats never have it.
type NameParts = { res: boolean; fps: boolean; date: boolean }
// First-time default: all optional appendices OFF — a clean bare name. Users opt
// in to resolution/fps/date per taste; the choice then persists.
const DEFAULT_NAME_PARTS: NameParts = { res: false, fps: false, date: false }
function loadExportSettings(): Partial<SavedSettings> {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    return raw ? (JSON.parse(raw) as Partial<SavedSettings>) : {}
  } catch {
    return {}
  }
}

export function ExportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [initial] = useState(loadExportSettings)
  // Format
  const [sinks, setSinks] = useState<FrameSink[]>([])
  const [sinkId, setSinkId] = useState<string | null>(null)
  // Controls
  const [quality, setQuality] = useState(initial.quality ?? 2) // High
  const [sizeSrc, setSizeSrc] = useState<SizeSrc>(initial.sizeSrc ?? 'match')
  const [preset, setPreset] = useState(initial.preset ?? '1920x1080')
  const [customW, setCustomW] = useState(initial.customW ?? 1600)
  const [customH, setCustomH] = useState(initial.customH ?? 900)
  const [framing, setFraming] = useState<FramingMode>(initial.framing ?? 'fill')
  const [fpsChoice, setFpsChoice] = useState(initial.fpsChoice ?? '30')
  const [dur, setDur] = useState(initial.dur ?? 5)
  // Background = which swatch is selected + the custom swatch's override colour
  // (null = track the preview). See the "dynamic preset" note above.
  const [selectedMatte, setSelectedMatte] = useState<MatteKey>(initial.selectedMatte ?? 'black')
  const [customOverride, setCustomOverride] = useState<Rgba | null>(initial.customOverride ?? null)
  // Editable core file name. Baked postfixes (resolution·fps·date) + extension are
  // appended automatically and shown as a ghost suffix that tracks the typed text.
  const [core, setCore] = useState(initial.core ?? 'sombra')
  const [nameParts, setNameParts] = useState<NameParts>(initial.nameParts ?? DEFAULT_NAME_PARTS)
  const coreInputRef = useRef<HTMLInputElement>(null)
  const coreGhostRef = useRef<HTMLSpanElement>(null)
  const coreMirrorRef = useRef<HTMLSpanElement>(null)
  // Dynamic modal height: measured, not hard-coded. Locked to the TALLEST content
  // state seen (never shrinks) so switching settings never jumps the layout, and
  // the square left panel follows this height. Measured via `modalRef` (the shell);
  // see the grow effect below.
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [modalH, setModalH] = useState(rememberedModalH)
  // Runtime / gates
  const [backend, setBackend] = useState<'webgpu' | 'webgl2' | 'unknown'>('unknown')
  const hasErrors = useCompilerStore((s) => s.hasErrors)
  const fragmentShader = useCompilerStore((s) => s.fragmentShader)
  const previewBgColor = useSettingsStore((s) => s.previewBackground.color)
  // The custom swatch's live colour, and the resolved active matte (CSS string).
  const customRgba: Rgba = customOverride ?? cssToRgba(previewBgColor)
  const matte =
    selectedMatte === 'custom'
      ? rgbaToCss(customRgba)
      : (MATTES.find((m) => m.key === selectedMatte)?.color ?? MATTES[0].color)
  // Export flow
  const [phase, setPhase] = useState<Phase>('config')
  // Sub-phase within `running`: the frame loop ('rendering') then the mux flush /
  // PNG zip ('finalizing'), so the UI can show a distinct "Finalizing…/Zipping…".
  const [exportPhase, setExportPhase] = useState<'rendering' | 'finalizing'>('rendering')
  const [progress, setProgress] = useState({ frame: 0, total: 0 })
  const [error, setError] = useState<string | null>(null)
  // Done state. On the disk-stream path there's no Blob (savedToDisk) — the file
  // is already written, so no url/sizeLabel/download button; the fallback path
  // keeps the object-URL download.
  const [done, setDone] = useState<
    { savedToDisk: boolean; url?: string; filename: string; sizeLabel?: string; label: string } | null
  >(null)
  // Sampled PNG bytes-per-pixel (from the live preview's real readback) — drives
  // the PNG size estimate. null until the first sample lands (constant fallback).
  const [pngBytesPerPixel, setPngBytesPerPixel] = useState<number | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const urlRef = useRef<string | null>(null)
  // The OPFS export tier hands back a `cleanup()` that drops the disk temp file
  // and terminates its writer worker. Hold it so the modal can fire it when the
  // user is DONE with this result (Close / new export / unmount) — NEVER right
  // after triggering the download, whose read may still be in flight and reads
  // straight from that temp. Nulled before firing so a re-entrant close/unmount
  // can't double-run it (the destination's own teardown is guarded too). Absent
  // (null) on the FSA + in-memory tiers — there's nothing to clean up there.
  const destCleanupRef = useRef<(() => Promise<void>) | null>(null)

  // Load the available sinks once per open, and pick a default (prefer MP4).
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setBackend(readBackend())
    // Reclaim any OPFS export temp left behind by a PRIOR completed export. Post-
    // finalize the temp lingers (so an in-flight download isn't truncated) and is
    // normally swept at the NEXT export — but a user who exports once (multi-GB)
    // and never re-exports would keep it on disk across reloads. Safe here: on
    // modal open no export is in flight, so any lingering temp is from a completed
    // one. Best-effort / feature-detected inside; never blocks the modal.
    void sweepOpfsExportTemps()
    void getAvailableSinks({ pro: false }).then((list) => {
      if (cancelled) return
      setSinks(list)
      setSinkId((prev) => {
        if (prev) return prev
        if (initial.sinkId && list.some((s) => s.id === initial.sinkId)) return initial.sinkId
        return list.find((s) => s.fileExt === 'mp4')?.id ?? list[0]?.id ?? null
      })
    })
    return () => {
      cancelled = true
    }
  }, [open, initial.sinkId])

  // Persist the export choices so they're re-applied next launch.
  useEffect(() => {
    try {
      localStorage.setItem(
        SETTINGS_KEY,
        JSON.stringify({
          quality,
          sizeSrc,
          preset,
          customW,
          customH,
          framing,
          fpsChoice,
          dur,
          sinkId,
          selectedMatte,
          customOverride,
          core,
          nameParts,
        } satisfies SavedSettings),
      )
    } catch {
      /* storage unavailable / quota — non-fatal */
    }
  }, [quality, sizeSrc, preset, customW, customH, framing, fpsChoice, dur, sinkId, selectedMatte, customOverride, core, nameParts])

  // Reset transient state + revoke any object URL whenever the modal closes.
  useEffect(() => {
    if (open) return
    setPhase('config')
    setExportPhase('rendering')
    setError(null)
    setDone(null)
    abortRef.current?.abort()
    abortRef.current = null
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current)
      urlRef.current = null
    }
    // The download has been read (or the user closed without downloading) —
    // safe to drop the OPFS temp now. Null the ref first so a re-entrant close
    // can't double-fire; the destination teardown is itself idempotent.
    const cleanup = destCleanupRef.current
    destCleanupRef.current = null
    void cleanup?.().catch(() => {})
  }, [open])

  // Final safety net: revoke on unmount + drop any lingering OPFS temp.
  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
      const cleanup = destCleanupRef.current
      destCleanupRef.current = null
      void cleanup?.().catch(() => {})
    },
    [],
  )

  // Esc closes the modal — unless a field is mid-edit (there Esc cancels the
  // edit via the field's own handler) so a stray Esc while typing won't bail.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // An open colour-picker popover owns Escape (it closes itself) — don't also
      // tear down the whole modal on the same keypress.
      if (document.querySelector('[data-color-popover]')) return
      // Read the event's own target, not document.activeElement: a focused
      // field's Esc handler blur()s first, which would otherwise move focus to
      // <body> before this runs and defeat the guard.
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // Live WYSIWYG export preview — renders an actual export frame into the canvas.
  // Ref-driven so these hooks stay above the `if (!open)` early return; the ref
  // is updated with current size/framing/active below (after they're derived).
  const previewCanvasRef = useRef<HTMLCanvasElement>(null)
  const previewStateRef = useRef<ExportPreviewState>({
    active: false,
    outW: 1,
    outH: 1,
    framing: { frameScale: 1, dpr: 1, anchor: [0.5, 0.5] },
    exportW: 1,
  })
  // Whether the shader's output is ever translucent — read straight off the
  // preview frames we already render (a colour-typed source like hsv_to_rgb or
  // blur can't be told apart from a transparent one without the actual pixels).
  // Default hidden so the common opaque case never flashes the matte control.
  const [shaderHasAlpha, setShaderHasAlpha] = useState(false)
  useExportPreview(previewCanvasRef, previewStateRef, setShaderHasAlpha, setPngBytesPerPixel)

  // Draggable panel — offset from the centred position. Window listeners so the
  // drag survives pointer-capture loss (per the repo's pointer-drag rule).
  const modalRef = useRef<HTMLDivElement>(null)
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const dragOrigin = useRef({ px: 0, py: 0, ox: 0, oy: 0 })
  useEffect(() => {
    if (!dragging) return
    const move = (e: PointerEvent) => {
      const o = dragOrigin.current
      let x = o.ox + (e.clientX - o.px)
      let y = o.oy + (e.clientY - o.py)
      // Clamp so the centred modal never leaves the viewport. Max travel each
      // axis is (viewport − modalSize)/2 (0 if the modal is larger than the
      // viewport there — never push a too-big modal further off-screen).
      const el = modalRef.current
      if (el) {
        const r = el.getBoundingClientRect()
        const maxX = Math.max(0, (window.innerWidth - r.width) / 2)
        const maxY = Math.max(0, (window.innerHeight - r.height) / 2)
        x = Math.min(maxX, Math.max(-maxX, x))
        y = Math.min(maxY, Math.max(-maxY, y))
      }
      setDragOffset({ x, y })
    }
    const up = () => setDragging(false)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [dragging])
  const startDrag = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return // let header buttons work
    e.preventDefault()
    dragOrigin.current = { px: e.clientX, py: e.clientY, ox: dragOffset.x, oy: dragOffset.y }
    setDragging(true)
  }
  // Re-clamp on window resize: pointermove only clamps while dragging, so
  // shrinking the window could otherwise strand a dragged modal partly
  // offscreen. Same bounds as the drag clamp: (viewport − modalRect)/2, floored
  // at 0 for an oversized modal. Listener lives only while the modal is open.
  useEffect(() => {
    if (!open) return
    const reclamp = () => {
      const el = modalRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const maxX = Math.max(0, (window.innerWidth - r.width) / 2)
      const maxY = Math.max(0, (window.innerHeight - r.height) / 2)
      setDragOffset((o) => {
        const x = Math.min(maxX, Math.max(-maxX, o.x))
        const y = Math.min(maxY, Math.max(-maxY, o.y))
        return x === o.x && y === o.y ? o : { x, y }
      })
    }
    window.addEventListener('resize', reclamp)
    return () => window.removeEventListener('resize', reclamp)
  }, [open])

  // ── file-name ghost positioning (hooks — must run before any early return) ──
  // Positions the ghost suffix to begin right after the typed text and slide with
  // the field's scroll (tracks the title); only its own tail clips at the edge.
  // Depends on the TYPED text width, not the suffix content, so the suffix
  // changing (toggles/format) needs no reposition.
  const positionCoreGhost = useCallback(() => {
    const inp = coreInputRef.current
    const gh = coreGhostRef.current
    const mir = coreMirrorRef.current
    if (!inp || !gh || !mir) return
    const cs = getComputedStyle(inp)
    mir.style.fontFamily = cs.fontFamily
    mir.style.fontSize = cs.fontSize
    mir.style.fontWeight = cs.fontWeight
    mir.style.letterSpacing = cs.letterSpacing
    mir.style.fontVariantNumeric = cs.fontVariantNumeric
    mir.style.fontFeatureSettings = cs.fontFeatureSettings
    mir.textContent = inp.value
    const padL = parseFloat(cs.paddingLeft) || 0
    const padR = parseFloat(cs.paddingRight) || 0
    const left = padL + mir.getBoundingClientRect().width - inp.scrollLeft
    const innerRight = inp.clientWidth - padR
    gh.style.left = `${left}px`
    gh.style.maxWidth = `${Math.max(0, innerRight - left)}px`
  }, [])
  // Callback ref: fires on every mount AND remount (the config view unmounts during
  // export and remounts on return), so the ghost is repositioned against the fresh
  // input each time — the self-healing fix for the overlap after export.
  const setCoreInput = useCallback(
    (node: HTMLInputElement | null) => {
      coreInputRef.current = node
      if (node) requestAnimationFrame(() => positionCoreGhost())
    },
    [positionCoreGhost],
  )
  useLayoutEffect(() => {
    positionCoreGhost()
    // `phase` is a dep because the config view (with the field) unmounts during
    // export and remounts on return — the freshly-mounted input needs repositioning.
  }, [positionCoreGhost, core, open, phase])
  useEffect(() => {
    const inp = coreInputRef.current
    if (!inp) return
    const on = () => positionCoreGhost()
    inp.addEventListener('scroll', on)
    window.addEventListener('resize', on)
    // A ResizeObserver fires once the field is actually laid out — the fix for the
    // ghost landing at the wrong offset (over the typed text) when the modal opens
    // and the first layout pass measured a not-yet-laid-out (width 0) field.
    const ro = new ResizeObserver(on)
    ro.observe(inp)
    const raf = requestAnimationFrame(on)
    // Web-font load can shift glyph metrics after first paint → re-measure.
    document.fonts?.ready.then(on).catch(() => {})
    return () => {
      inp.removeEventListener('scroll', on)
      window.removeEventListener('resize', on)
      ro.disconnect()
      cancelAnimationFrame(raf)
    }
    // Re-attach on `phase` change: the field unmounts during export and remounts on
    // return, so the observer must bind to the NEW input, not the detached old one.
  }, [positionCoreGhost, open, phase])

  // Codec size gate. Video encoders (H.265/H.264, VP9/AV1) can accept 1080p yet
  // reject a much larger export (e.g. a 4× upscale beyond their max dimension),
  // which otherwise only surfaces as a mid-export failure. Probe the SELECTED sink
  // at the REAL export size so the modal can gate up front. PNG has no probeSize,
  // so it stays encodable at any size.
  const [sizeEncodable, setSizeEncodable] = useState(true)
  useEffect(() => {
    const sink = sinks.find((s) => s.id === sinkId) ?? null
    if (!open || !sink?.probeSize) {
      setSizeEncodable(true)
      return
    }
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    const probeView: ViewInfo = {
      cssW: previewCanvasSize.width || 1280,
      cssH: previewCanvasSize.height || 720,
      deviceDpr: dpr,
    }
    const dims = targetSize(toSizeSource(sizeSrc, preset, customW, customH), probeView)
    const w = evenDim(dims.width)
    const h = evenDim(dims.height)
    let cancelled = false
    setSizeEncodable(true) // optimistic while the async probe runs
    void sink.probeSize(w, h).then((ok) => {
      if (!cancelled) setSizeEncodable(ok)
    })
    return () => {
      cancelled = true
    }
  }, [open, sinks, sinkId, sizeSrc, preset, customW, customH])

  // Grow the modal to fit the tallest content state, measured live. `needed` is the
  // natural height of ALL content (scroll area's full scrollHeight + the fixed
  // header/footer chrome), computed the same whether the shell is auto or fixed.
  // Math.max never shrinks → no downward jumps; a ResizeObserver on the content
  // catches sections/messages appearing so it settles on the tallest.
  useLayoutEffect(() => {
    if (!open) return
    const shell = modalRef.current
    const scroll = scrollAreaRef.current
    const content = contentRef.current
    if (!shell || !scroll || !content) return
    const measure = () => {
      const needed = scroll.scrollHeight + (shell.clientHeight - scroll.clientHeight)
      if (needed > rememberedModalH) rememberedModalH = needed
      setModalH((m) => (needed > m ? needed : m))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(content)
    return () => ro.disconnect()
  }, [open, modalH, phase])

  if (!open) return null

  // ── derived values ────────────────────────────────────────────────────────
  const selectedSink = sinks.find((s) => s.id === sinkId) ?? null
  const isZip = selectedSink?.output === 'zip'
  const isWebm = selectedSink?.fileExt === 'webm'
  const lossless = !!isZip

  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  const cssW = previewCanvasSize.width || 1280
  const cssH = previewCanvasSize.height || 720
  const view: ViewInfo = { cssW, cssH, deviceDpr: dpr }

  const fps = Number(fpsChoice)

  const src = toSizeSource(sizeSrc, preset, customW, customH)
  const raw = targetSize(src, view)
  const outW = evenDim(raw.width)
  const outH = evenDim(raw.height)

  // File name: editable core + baked postfixes, each toggleable below the field.
  // The extension is implied by the format and NOT shown.
  const today = dateStamp()
  const cleanCore = sanitizeCore(core) || 'sombra'
  // Archive/file name suffix — resolution·fps·date (whichever are enabled). The
  // per-frame _NNNNN index is NOT part of this (the zip name omits it); it only
  // shows in the field ghost + names the PNG frames inside.
  const baked =
    (nameParts.res ? `_${outW}x${outH}` : '') +
    (nameParts.fps ? `_${fps}fps` : '') +
    (nameParts.date ? `_${today}` : '')
  // PNG sequences always carry the per-frame _NNNNN index (not optional); videos
  // never do. Shown in the field ghost; the archive/.zip name itself omits it.
  const ghostSuffix = baked + (isZip ? '_00000' : '')
  // Toggle-chips shown below the field, one per optional auto-appendix.
  const nameChips: { key: keyof NameParts; label: string }[] = [
    { key: 'res', label: 'Resolution' },
    { key: 'fps', label: 'Frame rate' },
    { key: 'date', label: 'Date' },
  ]
  const toggleNamePart = (k: keyof NameParts) => setNameParts((p) => ({ ...p, [k]: !p[k] }))

  const { framingHidden } = describeResult(src, framing, view)
  // Compare export size against the view's LOGICAL area (matches targetSize's
  // Match = logical). Using device px here made a 1080p preset read as "smaller"
  // than a retina view → the Reveal button mislabeled itself "Crop".
  const viewArea = cssW * cssH
  const bigger = outW * outH >= viewArea
  // When the export aspect matches the view's, Fit and Fill are identical (both
  // just scale the same composition) — so Fit is redundant. Disable it, and
  // treat a stale 'fit' selection as 'fill' for rendering.
  const aspectMatches = Math.abs(outW / outH - cssW / cssH) < 0.01
  const effFraming: FramingMode = aspectMatches && framing === 'fit' ? 'fill' : framing

  // Per-mode framing card copy (title + short body; the mode-name prefix is
  // stripped so the card title doesn't repeat it).
  const framingModes = (['fill', 'fit', 'reveal'] as const).map((m) => {
    const label = m === 'reveal' ? (bigger ? 'Reveal' : 'Crop') : m === 'fill' ? 'Fill' : 'Fit'
    // Fit is disabled when it equals Fill (aspect already matches); say why instead
    // of showing its normal description.
    const body =
      m === 'fit' && aspectMatches ? 'Same as Fill at this aspect ratio.' : describeResult(src, m, view).text
    return { v: m, label, body }
  })

  const frames = Math.max(1, Math.round(dur * fps))
  const areaK = (outW * outH) / 1000
  let sizeMB: number
  let timeS: number
  if (isZip) {
    // PNG size is content-dependent (compressibility varies wildly with the
    // shader), so a flat per-pixel constant is a poor guess. When the live
    // preview has sampled a REAL frame's PNG, use its measured bytes/pixel scaled
    // to the export resolution: sizeMB = frames · bpp · outW · outH / 1e6. Until
    // the first sample lands, fall back to a calibrated constant (~0.0016 MB per
    // 1000 px/frame). See useExportPreview's onSamplePng.
    sizeMB =
      pngBytesPerPixel != null
        ? (frames * pngBytesPerPixel * outW * outH) / 1e6
        : frames * areaK * 0.0016
    timeS = frames * (areaK / 900)
  } else {
    // Mbps@1080p per quality step — MUST match MBPS_AT_1080P in quality-map.ts
    // so this estimate agrees with the actual encode bitrate. qualityFor scales
    // the bitrate by pixel area, so scale the estimate the SAME way (by
    // outW·outH / 1080p area); with CBR the encode tracks this closely.
    const areaScale = (outW * outH) / (1920 * 1080)
    const mbps = [3.5, 8, 20, 45][quality] * areaScale
    sizeMB = (mbps * dur) / 8
    timeS = frames / (isWebm ? 70 : 240)
  }
  const estSize = sizeMB < 1 ? `${(sizeMB * 1000).toFixed(0)} KB` : `${sizeMB.toFixed(1)} MB`
  const estTime = timeS < 1 ? '1 s' : `${Math.ceil(timeS)} s`

  const webgpuOk =
    backend === 'webgpu' ||
    (backend === 'unknown' && typeof navigator !== 'undefined' && !!navigator.gpu && !isWebGL2Forced())
  const compileOk = !hasErrors && fragmentShader !== null
  const canExport = webgpuOk && compileOk && !!selectedSink && phase === 'config' && sizeEncodable

  const framingChoice = computeFraming(effFraming, view, outW, outH)
  // Feed the live-preview loop the current size / framing / active state.
  previewStateRef.current = {
    active: open && phase === 'config' && webgpuOk && compileOk,
    outW,
    outH,
    framing: framingChoice,
    exportW: outW,
  }

  // Blue guide: where the current view maps inside the export frame. The view
  // occupies (cssW·frameScale / outW) × (cssH·frameScale / outH) of the frame,
  // centred — so Reveal shows it smaller (reveals around it) and Fill shows it
  // overflowing (the excess is cropped). This is a FRAMING concern (composition,
  // not device density), so it reads frameScale. Only meaningful when the frame
  // differs from the view.
  const guideW = (cssW * framingChoice.frameScale) / outW
  const guideH = (cssH * framingChoice.frameScale) / outH
  const showGuide = !framingHidden && Number.isFinite(guideW) && Number.isFinite(guideH)

  const gateNote = !webgpuOk
    ? 'Video export requires WebGPU.'
    : !compileOk
      ? 'Graph has no valid compile. Fix errors to export.'
      : !sizeEncodable
        ? `${outW} × ${outH} is too large for ${selectedSink?.label ?? 'video'} on this device. Use PNG sequence, or a smaller size.`
        : null

  // ── actions ───────────────────────────────────────────────────────────────
  const resetDone = () => {
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current)
      urlRef.current = null
    }
    // Done with this result — drop the OPFS temp alongside the object URL.
    const cleanup = destCleanupRef.current
    destCleanupRef.current = null
    void cleanup?.().catch(() => {})
    setDone(null)
    setPhase('config')
  }

  const startExport = async () => {
    if (!selectedSink || !canExport) return
    setError(null)
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current)
      urlRef.current = null
    }
    // A new export supersedes any prior result — drop its OPFS temp now that the
    // previous download has had its chance to read.
    const prevCleanup = destCleanupRef.current
    destCleanupRef.current = null
    void prevCleanup?.().catch(() => {})
    setDone(null)

    const width = evenDim(raw.width)
    const height = evenDim(raw.height)
    const job: ExportJob = {
      sink: selectedSink,
      width,
      height,
      fps,
      durationSec: dur,
      alpha: selectedSink.supportsAlpha,
      matte: selectedSink.supportsAlpha ? undefined : matte,
      quality: (['draft', 'good', 'high', 'max'] as const)[quality],
      framing: computeFraming(effFraming, view, width, height),
      // Base name for the PNG frames inside the zip (<baseName>_<NNNNN>.png). Same
      // stem as the archive, minus the extension and frame index.
      baseName: cleanCore + baked,
    }

    // <core>_<WxH>_<fps>fps_<date>.<ext> — the archive/file name. For PNG
    // sequences the sink names each frame <core>_<WxH>_<fps>fps_<date>_<NNNNN>.png.
    const filename = `${cleanCore}${baked}.${selectedSink.fileExt}`

    // Prefer streaming straight to disk (File System Access) — the save dialog is
    // shown FIRST, before any GPU work, so cancelling it costs nothing. This can
    // throw ExportCancelled (user dismissed the picker) → silently back to config.
    let dest
    try {
      dest = await createExportDestination({
        filename,
        mimeType: selectedSink.mimeType,
        ext: selectedSink.fileExt,
        preferDisk: true,
      })
    } catch (e) {
      if (e instanceof ExportCancelled) return // user cancelled the save dialog
      setError(e instanceof Error ? e.message : String(e))
      return
    }

    // Hold the destination's cleanup (OPFS tier only; undefined otherwise) so the
    // temp is torn down when the user is done — at close / next export / unmount,
    // never right after the download. Bind to the destination so an object-method
    // `cleanup` keeps its receiver.
    destCleanupRef.current = dest.cleanup ? dest.cleanup.bind(dest) : null

    const ac = new AbortController()
    abortRef.current = ac
    setProgress({ frame: 0, total: frames })
    setExportPhase('rendering')
    setPhase('running')
    try {
      const result = await runExport(
        job,
        dest,
        (frame, total, ph) => {
          if (ph === 'finalizing') setExportPhase('finalizing')
          setProgress({ frame, total })
        },
        ac.signal,
      )
      // sink.label reflects the delivered codec (H.265→H.264 fallback) — the mp4
      // sink's label getter resolves to the codec begin() actually picked.
      const doneLabel = selectedSink.label
      if (result.savedToDisk) {
        // File is already on disk — nothing to download; just confirm.
        setDone({ savedToDisk: true, filename: result.filename, label: doneLabel })
      } else {
        const blob = result.blob
        if (!blob) throw new Error('[export] no blob produced')
        const url = URL.createObjectURL(blob)
        urlRef.current = url
        const sizeLabel =
          blob.size < 1024 * 1024
            ? `${(blob.size / 1024).toFixed(0)} KB`
            : `${(blob.size / (1024 * 1024)).toFixed(1)} MB`
        setDone({ savedToDisk: false, url, filename: result.filename, sizeLabel, label: doneLabel })
      }
      setPhase('done')
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        setPhase('config')
        return
      }
      setError(e instanceof Error ? e.message : String(e))
      setPhase('config')
    } finally {
      abortRef.current = null
    }
  }

  const pct = progress.total ? Math.round((progress.frame / progress.total) * 100) : 0

  // ── render ──────────────────────────────────────────────────────────────────
  // Portal to <body> so the overlay escapes React Flow's transformed stacking context.
  return createPortal(
    <div
      data-covers-canvas
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-overlay-scrim"
      onClick={onClose}
    >
      <div
        ref={modalRef}
        className="flex max-h-[92vh] max-w-[92vw] overflow-hidden rounded-lg bg-surface text-fg shadow-[0_24px_60px_-12px_rgba(0,0,0,0.7)]"
        style={{
          transform: `translate(${dragOffset.x}px, ${dragOffset.y}px)`,
          ...(modalH ? { height: modalH } : {}),
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left: square panel (side == modal height); the export-aspect preview frame fits centred inside it */}
        {/* The ENTIRE left side is square (metadata line included); the shader frame
            inside keeps its own aspect ratio and letterboxes within the area. */}
        <div className="hidden aspect-square h-full flex-none flex-col bg-surface p-xl md:flex">
          <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden">
            {/* Frame box (not clipped) so the guide can overflow it when the view
                extends past the output (Fill/crop) — bounded by the panel above. */}
            <div
              className="relative max-h-full max-w-full"
              style={{
                aspectRatio: `${outW} / ${outH}`,
                width: outW >= outH ? '100%' : 'auto',
                height: outW >= outH ? 'auto' : '100%',
              }}
            >
              <div
                className="absolute inset-0 overflow-hidden rounded-sm border-[0.5px] border-edge"
                style={selectedSink && !selectedSink.supportsAlpha ? { background: matte } : CHECKER}
              >
                <canvas ref={previewCanvasRef} className="absolute inset-0 h-full w-full" />
              </div>
              {showGuide && (
                <div
                  className="pointer-events-none absolute rounded-sm border-2 border-dotted border-blue-400"
                  style={{
                    left: `${(1 - guideW) * 50}%`,
                    top: `${(1 - guideH) * 50}%`,
                    width: `${guideW * 100}%`,
                    height: `${guideH * 100}%`,
                  }}
                />
              )}
            </div>
          </div>
          <div className="mt-lg flex-none text-fg-subtle">
            <div className="text-mono-value text-fg-dim">
              {outW} × {outH} · {aspectStr(outW, outH)}
            </div>
            <div className="text-param">
              {selectedSink && !selectedSink.supportsAlpha
                ? shaderHasAlpha
                  ? 'Opaque, flattened onto the matte.'
                  : 'Fully opaque, no transparency to flatten.'
                : 'Transparent background preserved.'}
            </div>
          </div>
        </div>

        {/* Right: fixed-width controls panel (its own header + footer) */}
        <div className="flex min-h-0 w-[460px] max-w-[92vw] flex-none flex-col bg-surface-alt">
          {/* Header (drag handle) */}
          <div
            onPointerDown={startDrag}
            className={cn(
              'flex flex-none select-none items-center justify-between px-xl py-lg',
              dragging ? 'cursor-grabbing' : 'cursor-grab',
            )}
          >
            <span className="text-node-title font-semibold text-fg">Export</span>
            <button
              className="grid h-7 w-7 place-items-center rounded-sm text-[15px] leading-none text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
              title="Close"
              aria-label="Close"
              onClick={onClose}
            >
              ✕
            </button>
          </div>

          {/* Content: config controls OR progress/done */}
          <div className="flex min-h-0 min-w-0 flex-1">
            {phase === 'config' ? (
              // pr < pl compensates for the reserved scrollbar gutter (~xl−gutter),
              // so content stays optically symmetric and lines up with the footer.
              <div
                ref={scrollAreaRef}
                className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden py-xl pl-xl pr-sm [scrollbar-gutter:stable]"
              >
                <div ref={contentRef} className="flex flex-col gap-xl">
                {error && (
                  <div className="rounded-sm border border-edge-subtle bg-surface-raised px-md py-xs text-param text-red-400 text-balance">
                    {error}
                  </div>
                )}

                {/* Size */}
                <div className="flex flex-col gap-sm">
                  <div className="flex items-center justify-between">
                    <span className={LABEL}>Size</span>
                    <span className="text-mono-value text-fg-dim">
                      current view {Math.round(cssW)} × {Math.round(cssH)}
                    </span>
                  </div>
                  <Seg
                    options={[
                      { v: 'match', label: 'Match' },
                      { v: '2x', label: '2×' },
                      { v: '4x', label: '4×' },
                      { v: 'preset', label: 'Preset' },
                      { v: 'custom', label: 'Custom' },
                    ]}
                    value={sizeSrc}
                    onChange={(v) => setSizeSrc(v as SizeSrc)}
                  />
                  <div className="flex items-center gap-sm">
                    {/* Always visible so the row never reflows; shows a placeholder
                        until a preset is chosen (which switches Size to Preset). */}
                    <Select
                      value={sizeSrc === 'preset' ? preset : ''}
                      onValueChange={(v) => {
                        setPreset(v)
                        setSizeSrc('preset')
                      }}
                    >
                      <SelectTrigger className="min-w-0 flex-1">
                        <SelectValue placeholder="Select a preset" />
                      </SelectTrigger>
                      <SelectContent className="z-[1001]">
                        {PRESETS.map((p) => (
                          <SelectItem key={p.value} value={p.value}>
                            {p.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <NumberField
                      ariaLabel="Width"
                      min={16}
                      max={7680}
                      allowMath
                      value={outW}
                      onCommit={(n) => {
                        if (sizeSrc !== 'custom') setCustomH(outH)
                        setCustomW(n)
                        setSizeSrc('custom')
                      }}
                      className="w-16 flex-none text-center"
                    />
                    <span className="text-fg-muted">×</span>
                    <NumberField
                      ariaLabel="Height"
                      min={16}
                      max={7680}
                      allowMath
                      value={outH}
                      onCommit={(n) => {
                        if (sizeSrc !== 'custom') setCustomW(outW)
                        setCustomH(n)
                        setSizeSrc('custom')
                      }}
                      className="w-16 flex-none text-center"
                    />
                  </div>
                </div>

                {/* Framing (cards; hidden when target == view) */}
                {!framingHidden && (
                  <div className="flex flex-col gap-sm">
                    <span className={LABEL}>Framing</span>
                    <div className="grid grid-cols-3 gap-sm">
                      {framingModes.map((m) => {
                        const on = effFraming === m.v
                        // Fit ≡ Fill when the aspect already matches → disable it.
                        const disabled = m.v === 'fit' && aspectMatches
                        return (
                          <button
                            key={m.v}
                            type="button"
                            disabled={disabled}
                            title={disabled ? 'Same as Fill; the aspect ratio already matches' : undefined}
                            onClick={() => setFraming(m.v)}
                            className={cn(
                              'flex h-full flex-col justify-between gap-lg rounded-sm p-lg text-left transition-colors',
                              on ? CARD_ON : CARD_OFF,
                              disabled && 'cursor-not-allowed opacity-40 hover:bg-surface-raised',
                            )}
                          >
                            <span className={cn('text-body', on ? 'text-fg' : 'text-fg-dim')}>
                              {m.label}
                            </span>
                            <span className={cn('text-param', on ? 'text-fg-dim' : 'text-fg-muted')}>
                              {cap(m.body)}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}

                {/* FPS + Duration */}
                <div className="flex items-start gap-md">
                  <div className="flex flex-1 flex-col gap-sm">
                    <span className={LABEL}>Frame rate</span>
                    <Seg
                      options={[
                        { v: '24', label: '24' },
                        { v: '30', label: '30' },
                        { v: '60', label: '60' },
                        { v: '120', label: '120' },
                      ]}
                      value={fpsChoice}
                      onChange={setFpsChoice}
                    />
                  </div>
                  <div className="flex w-[136px] flex-col gap-sm">
                    <span className={LABEL}>Duration</span>
                    <DurationField value={dur} onChange={setDur} />
                  </div>
                </div>

                {/* Format (cards) */}
                <div className="flex flex-col gap-sm">
                  <span className={LABEL}>Format</span>
                  {sinks.length === 0 && (
                    <div className={HINT}>No export formats available in this browser.</div>
                  )}
                  <div className="grid grid-cols-3 gap-sm">
                    {sinks.map((s) => {
                      const on = s.id === sinkId
                      const zip = s.output === 'zip'
                      return (
                        <button
                          key={s.id}
                          type="button"
                          disabled={!webgpuOk}
                          title={
                            s.id === 'mp4'
                              ? 'H.265 where a hardware HEVC encoder exists (better quality per byte; best for Apple/QuickTime, tagged hev1). Automatic H.264-High fallback elsewhere.'
                              : undefined
                          }
                          onClick={() => setSinkId(s.id)}
                          className={cn(
                            'relative flex h-full flex-col justify-between gap-lg rounded-sm p-lg text-left transition-colors',
                            on ? CARD_ON : CARD_OFF,
                            !webgpuOk && 'cursor-not-allowed opacity-40',
                          )}
                        >
                          <span className={cn('pr-md text-body', on ? 'text-fg' : 'text-fg-dim')}>
                            {s.label}
                          </span>
                          <span className={cn('text-param', on ? 'text-fg-dim' : 'text-fg-muted')}>
                            {zip ? '.png frames · .zip' : `.${s.fileExt}`}
                          </span>
                          {s.supportsAlpha && (
                            <span className="absolute right-xs top-xs rounded-xs bg-surface-elevated px-xs text-mono-value text-fg-dim">
                              α
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                  {/* One message at a time: a runtime error owns the top banner, so
                      show nothing here; otherwise the blocking gate note wins over
                      the informational lossy-video hint. */}
                  {error ? null : gateNote ? (
                    <span className="text-param text-red-400 text-balance">{gateNote}</span>
                  ) : selectedSink && !lossless ? (
                    <span className={HINT}>
                      Lossy video subsamples colour, and browsers tag it differently. Safari matches the live shader; Chrome can look muted in some players. For exact colour and fine detail, use PNG sequence.
                    </span>
                  ) : null}
                </div>

                {/* Quality / lossless */}
                {lossless ? (
                  <div className="flex flex-col gap-sm">
                    <span className={LABEL}>Quality</span>
                    <span className={HINT}>Lossless. Every frame is a full PNG.</span>
                  </div>
                ) : (
                  <div className="flex flex-col gap-sm">
                    <span className={LABEL}>Quality</span>
                    <Seg
                      options={QUALITY_LABELS.map((label, i) => ({ v: String(i), label }))}
                      value={String(quality)}
                      onChange={(v) => setQuality(Number(v))}
                    />
                  </div>
                )}

                {/* Background / matte — only when the format has no alpha AND the
                    shader actually produces transparency to flatten. */}
                {selectedSink && !selectedSink.supportsAlpha && shaderHasAlpha && (
                  <div className="flex flex-col gap-sm">
                    <span className={LABEL}>Background</span>
                    <div className="flex items-center gap-md">
                      <div className="flex flex-none items-center gap-sm">
                        {MATTES.map((m) => (
                          <button
                            key={m.key}
                            type="button"
                            title={m.label}
                            aria-label={m.label}
                            onClick={() => setSelectedMatte(m.key as MatteKey)}
                            className={cn(ds.colorSwatch.root, selectedMatte === m.key && 'ring-2 ring-indigo')}
                            style={{ background: m.color }}
                          />
                        ))}
                        {/* Custom swatch = a dynamic preset: colour resolves to the
                            override, else the preview background. Clicking selects it;
                            picking a colour sets the override (both persist). */}
                        <div onClick={() => setSelectedMatte('custom')}>
                          <RgbaColorPicker
                            mode="popover"
                            showAlpha={false}
                            triggerIcon="pipette"
                            value={customRgba}
                            onChange={(rgba) => {
                              setCustomOverride(rgba)
                              setSelectedMatte('custom')
                            }}
                            className={cn('rounded-sm', selectedMatte === 'custom' && 'ring-2 ring-indigo')}
                          />
                        </div>
                      </div>
                      <span className={cn(HINT, 'flex-1')}>
                        MP4 video has no transparency, so the shader is flattened onto this color.
                      </span>
                    </div>
                  </div>
                )}

                {/* File name — LAST in the options list. Editable core; each
                    auto-appendix (resolution · fps · date · frame no.) is a toggle
                    chip below the field and updates the ghost suffix that tracks
                    the typed text. PNG frames additionally carry the _NNNNN index. */}
                <div className="flex flex-col gap-sm">
                  <span className={LABEL}>File name</span>
                  <div className="relative">
                    <input
                      ref={setCoreInput}
                      type="text"
                      spellCheck={false}
                      autoComplete="off"
                      value={core}
                      onChange={(e) => setCore(e.target.value)}
                      aria-label="File name"
                      className={cn(FIELD, 'relative z-[1] w-full')}
                    />
                    <span
                      ref={coreGhostRef}
                      aria-hidden
                      className="pointer-events-none absolute inset-y-px z-[2] flex items-center overflow-hidden whitespace-nowrap text-mono-value text-fg-muted"
                    >
                      {ghostSuffix}
                    </span>
                    <span
                      ref={coreMirrorRef}
                      aria-hidden
                      className="pointer-events-none invisible absolute left-0 top-0 whitespace-pre"
                    />
                  </div>
                  <div className="flex flex-wrap gap-sm">
                    {nameChips.map((chip) => {
                      const on = nameParts[chip.key]
                      return (
                        <button
                          key={chip.key}
                          type="button"
                          onClick={() => toggleNamePart(chip.key)}
                          className={cn(
                            'flex h-select-h items-center rounded-sm px-md text-mono-value transition-colors',
                            on ? SEG_ON : SEG_OFF,
                          )}
                        >
                          {chip.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
                </div>
              </div>
            ) : (
              <div className="flex min-h-0 min-w-0 flex-1 flex-col justify-center gap-xl overflow-y-auto p-xl">
                {phase === 'running' && (
                  <div>
                    <div className="text-body text-fg-dim">
                      {exportPhase === 'finalizing'
                        ? isZip
                          ? 'Zipping'
                          : 'Finalizing'
                        : 'Encoding'}{' '}
                      · <b className="font-semibold text-fg">{selectedSink?.label}</b>
                    </div>
                    <div className="my-md h-2 overflow-hidden rounded-xs bg-edge">
                      <div
                        className={cn(
                          'h-full rounded-xs bg-indigo transition-[width] duration-100',
                          // In finalize there are no per-frame ticks — pulse the
                          // full bar so it doesn't read as a frozen 100%.
                          exportPhase === 'finalizing' && 'animate-pulse',
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-mono-value tabular-nums text-fg-subtle">
                      <span>
                        {exportPhase === 'finalizing'
                          ? isZip
                            ? 'Zipping frames…'
                            : 'Finalizing…'
                          : `${progress.frame} / ${progress.total} frames`}
                      </span>
                      <span>{pct}%</span>
                    </div>
                    <div className="mt-md text-right">
                      <ActionButton onClick={() => abortRef.current?.abort()}>
                        Cancel
                      </ActionButton>
                    </div>
                  </div>
                )}
                {phase === 'done' && done && (
                  <div className="flex flex-col gap-2xs">
                    <div className="flex items-center gap-sm text-body">
                      <icons.check className="size-5 text-success" />
                      <span>{done.savedToDisk ? 'Saved' : 'Exported'}</span>
                      <span className="text-fg-subtle">{done.label}</span>
                    </div>
                    <div className="text-mono-value tabular-nums text-fg-dim">
                      {done.savedToDisk
                        ? `Saved to ${done.filename}`
                        : `${done.filename} · ${done.sizeLabel}`}
                    </div>
                    <div className="mt-md flex justify-end gap-sm">
                      <ActionButton onClick={resetDone}>
                        Close
                      </ActionButton>
                      {!done.savedToDisk && done.url && (
                        <a href={done.url} download={done.filename} className={actionButtonClass('primary')}>
                          Download
                        </a>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Footer (config only) */}
          {phase === 'config' && (
            <div className="flex flex-none items-center justify-between gap-md bg-surface-alt px-xl py-lg">
              <div className="flex min-w-0 items-baseline gap-xs text-mono-value tabular-nums text-fg-subtle">
                <span>
                  <b className="font-semibold text-fg-dim">{frames}</b> frames
                </span>
                <span className="text-fg-muted">·</span>
                <span>~{estSize}</span>
                <span className="text-fg-muted">·</span>
                <span>~{estTime}</span>
              </div>
              <div className="flex flex-none gap-sm">
                <ActionButton onClick={onClose}>
                  Cancel
                </ActionButton>
                <ActionButton
                  variant="primary"
                  disabled={!canExport}
                  onClick={startExport}
                  title={gateNote ?? undefined}
                >
                  Export
                </ActionButton>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
