/**
 * TrigWave — the Trig node's wave, drawn from its own settings.
 *
 * Still, not animated: it redraws when Function, Frequency, Amplitude or Phase
 * changes. It shows input values 0 to 2π, which is one cycle at Frequency 1. The
 * vertical scale is ±1 and grows to fit a larger amplitude. A wired setting is drawn
 * at its slider value, since the wired value only exists on the GPU.
 */

import { useMemo } from 'react'
import { PHASE_RADIANS } from '@/nodes/math/trig'

const W = 200
const H = 56
const SAMPLES = 600
const FN: Record<string, (x: number) => number> = { sin: Math.sin, cos: Math.cos, tan: Math.tan, abs: Math.abs }

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

/** SVG path for the wave. A jump (tan's asymptote) lifts the pen instead of drawing a wall. */
function trigWavePath(data: Record<string, unknown>): string {
  const name = typeof data.func === 'string' && data.func in FN ? data.func : 'sin'
  const freq = num(data.frequency, 1), amp = num(data.amplitude, 1)
  const phase = name === 'abs' ? 0 : num(data.phase, 0) * PHASE_RADIANS
  const span = 2 * Math.PI
  const ys = Array.from({ length: SAMPLES + 1 }, (_, i) => FN[name]((i / SAMPLES) * span * freq + phase) * amp)
  // tan has no largest value, and abs only grows: fit abs, clip tan.
  const peak = name === 'tan' ? 0 : Math.max(...ys.map(Math.abs))
  const range = Math.max(1, peak)
  let d = '', pen = false
  ys.forEach((y, i) => {
    const visible = Math.abs(y) <= range * 1.5
    if (visible) d += `${pen ? 'L' : 'M'}${((i / SAMPLES) * W).toFixed(2)} ${(H / 2 - (y / range) * (H / 2 - 3)).toFixed(2)}`
    pen = visible
  })
  return d
}

export function TrigWave({ data }: { nodeId: string; data: Record<string, unknown> }) {
  const path = useMemo(() => trigWavePath(data), [data])
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="block w-full h-[56px] rounded-sm bg-surface-raised"
      role="img"
      aria-label="Wave shape"
    >
      <line x1={0} x2={W} y1={H / 2} y2={H / 2} className="stroke-edge" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <path d={path} fill="none" className="stroke-indigo" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
