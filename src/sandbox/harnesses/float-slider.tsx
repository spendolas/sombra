/**
 * Float Slider — in range, at the ends, and outside the range (amber value + cap).
 * Mounts the real SombraSlider and the real WiredParamRow; every state is live, so
 * drag, scrub and type to move between them.
 */

import { useState } from 'react'
import { SombraSlider } from '@/components/ui/sombra-slider'
import { WiredParamRow } from '@/components/WiredParamRow'

type V = number | [number, number]
interface Case { title: string; label: string | [string, string]; value: V; min: number; max: number; step: number; def: V; disabled?: boolean }

const CASES: Case[] = [
  { title: 'In range', label: 'Scale', value: 1.6, min: 0.05, max: 5, step: 0.01, def: 1 },
  { title: 'Exactly at the maximum', label: 'Scale', value: 5, min: 0.05, max: 5, step: 0.01, def: 1 },
  { title: 'Above the range', label: 'Scale', value: 13, min: 0.05, max: 5, step: 0.01, def: 1 },
  { title: 'Exactly at the minimum', label: 'Scale', value: 0.05, min: 0.05, max: 5, step: 0.01, def: 1 },
  { title: 'Below the range', label: 'Strength', value: -0.76, min: 0, max: 2, step: 0.01, def: 0.3 },
  { title: 'Above, disabled', label: 'Speed', value: 4, min: 0, max: 1, step: 0.001, def: 1, disabled: true },
  { title: 'Two values, high end outside', label: ['Low', 'High'], value: [0.2, 2.05], min: -0.5, max: 1.5, step: 0.01, def: [0, 1] },
  { title: 'Two values, both outside', label: ['Low', 'High'], value: [-5.77, 2.05], min: -0.5, max: 1.5, step: 0.01, def: [0, 1] },
]

function Live({ c }: { c: Case }) {
  const [value, setValue] = useState<V>(c.value)
  return (
    <div data-case={c.title}>
      <p className="text-fg-subtle text-body mb-xs">{c.title}</p>
      <div className="bg-surface-elevated border border-edge-card rounded-md p-md">
        <SombraSlider label={c.label} value={value} onChange={setValue} min={c.min} max={c.max} step={c.step} defaultValue={c.def} disabled={c.disabled} />
      </div>
    </div>
  )
}

export default function FloatSliderHarness() {
  return (
    <div className="min-h-screen bg-surface text-fg p-2xl">
      <div className="grid grid-cols-[212px_212px] gap-xl">
        {CASES.map((c) => <Live key={c.title} c={c} />)}
        {[2.5, 13].map((v) => (
          <div key={v} data-case={`Wired ${v}`}>
            <p className="text-fg-subtle text-body mb-xs">{v > 5 ? 'Wired, above the range' : 'Wired, in range'}</p>
            <div className="bg-surface-elevated border border-edge-card rounded-md py-md">
              <WiredParamRow label="Scale" kind="float" source={{ node: 'Number', output: 'value' }} value={{ mode: 'constant', value: v }} range={[0.05, 5]} />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
