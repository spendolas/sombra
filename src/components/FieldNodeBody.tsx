/**
 * FieldNodeBody - the Field's controls. Every row that can be wired has its circle beside the
 * control it replaces; once wired, the row names the source instead of showing the control.
 */
import { useEffect, type ReactNode } from 'react'
import { Position, useUpdateNodeInternals } from '@xyflow/react'
import { BaseHandle } from '@/components/base-handle'
import { CurveEditor } from '@/components/CurveEditor'
import { EnumSelect, FloatSlider } from '@/components/NodeParameters'
import { useGraphStore } from '@/stores/graphStore'
import { useParamPreview } from '@/stores/paramPreviewStore'
import { nodeRegistry } from '@/nodes/registry'
import { FIELD_PARAMS } from '@/nodes/field/field'
import { matchesShowWhen } from '@/nodes/types'
import { getPortColor } from '@/utils/port-colors'
import { cn } from '@/lib/utils'
import { ds } from '@/generated/ds'

const param = (id: string) => FIELD_PARAMS.find((p) => p.id === id)!

/** A number box that commits on Enter or blur, and follows the value while not being typed in. */
function NumberBox({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="flex flex-1 min-w-0 items-center gap-xs h-select-h px-md bg-surface-raised rounded-sm border border-edge focus-within:border-indigo">
      <span className="text-param text-fg-subtle">{label}</span>
      <input
        key={value}
        defaultValue={Math.round(value)}
        inputMode="text"
        aria-label={`Position ${label}`}
        className="w-0 flex-1 min-w-0 bg-transparent text-right text-mono-value text-fg outline-none"
        onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v !== Math.round(value)) onChange(v) }}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur() }}
      />
    </label>
  )
}

export function FieldNodeBody({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const edges = useGraphStore((s) => s.edges)
  const nodes = useGraphStore((s) => s.nodes)
  const updateNodeData = useGraphStore((s) => s.updateNodeData)
  const preview = useParamPreview(nodeId)
  const updateNodeInternals = useUpdateNodeInternals()

  const set = (patch: Record<string, unknown>) => updateNodeData(nodeId, { params: { ...data, ...patch } })
  const num = (id: string) => (data[id] as number | undefined) ?? (param(id).default as number)
  const sourceOf = (id: string) => {
    const edge = edges.find((e) => e.target === nodeId && e.targetHandle === id)
    const src = edge && nodes.find((n) => n.id === edge.source)
    if (!edge || !src) return undefined
    const def = nodeRegistry.get(src.data.type)
    const name = src.data.label || def?.label || src.data.type
    const out = def?.outputs.find((o) => o.id === edge.sourceHandle)?.label
    return def && def.outputs.length > 1 && out ? `${name} ${out}` : name
  }

  const shape = (data.shapeType as string) ?? 'circle'
  const wiredShape = sourceOf('shape')
  const layout = ['shape', 'position', 'size', 'rotate', 'inner', 'strength', 'curve'].map((id) => (sourceOf(id) ? 1 : 0)).join('') + shape
  useEffect(() => { updateNodeInternals(nodeId) }, [layout, nodeId, updateNodeInternals])

  const row = (id: string, type: string, label: string, control: ReactNode) => {
    const source = sourceOf(id)
    return (
      <div key={id} className="flex flex-col gap-sm">
        <span className={cn(ds.enumSelect.label, 'px-handle-offset')}>{label}</span>
        <div className="relative px-handle-offset">
          <BaseHandle type="target" position={Position.Left} id={id} handleColor={getPortColor(type)} connected={!!source} className="top-[calc(var(--sz-select-h)/2)]!" />
          {source
            ? <div className="flex items-center gap-sm h-select-h px-md rounded-sm border border-dashed border-edge text-body text-fg min-w-0">
                <span className="text-fg-subtle">from</span><span className="truncate w-0 flex-1">{source}</span>
              </div>
            : control}
        </div>
      </div>
    )
  }
  const slider = (id: string) => {
    const p = param(id)
    if (sourceOf(id)) return row(id, 'float', p.label, null)
    return (
      <div key={id} className="relative px-handle-offset">
        <BaseHandle type="target" position={Position.Left} id={id} handleColor={getPortColor('float')} className="top-[9px]!" />
        <FloatSlider param={p} value={num(id)} onChange={(v) => set({ [id]: v })} />
      </div>
    )
  }

  return (
    <div className={cn(ds.shaderNode.paramDivider, 'mt-xs pt-md flex flex-col gap-md nodrag')}>
      {row('shape', 'color', 'Source', (
        <div className="[&_label]:hidden">
          <EnumSelect param={param('shapeType')} value={shape} onChange={(v) => set({ shapeType: v })} onPreview={(v) => preview('shapeType', v)} />
        </div>
      ))}
      {row('position', 'vec2', 'Position', (
        <div className="flex gap-xs">
          <NumberBox label="X" value={num('x')} onChange={(x) => set({ x })} />
          <NumberBox label="Y" value={num('y')} onChange={(y) => set({ y })} />
        </div>
      ))}
      {slider('size')}
      {!wiredShape && matchesShowWhen(param('rotate').showWhen, data, FIELD_PARAMS) && slider('rotate')}
      {slider('inner')}
      {slider('strength')}
      {row('curve', 'curve', 'Falloff Curve', (
        <CurveEditor value={data.curve} onChange={(curve) => set({ curve })} onPreview={(c) => preview('curve', c as never)} />
      ))}
    </div>
  )
}
