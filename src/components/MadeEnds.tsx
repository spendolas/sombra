/**
 * Inputs and Output: the two nodes inside a made node that stand for its
 * outside. Inputs shows what the open copy shows on the canvas, in the same
 * order, and its sliders and menus work here too.
 */
import { memo, useEffect, useState, type ReactNode } from 'react'
import { Position, useEdges, useUpdateNodeInternals, type NodeProps } from '@xyflow/react'
import type { NodeData } from '@/nodes/types'
import { BaseNode, BaseNodeContent, BaseNodeHeader, BaseNodeHeaderTitle } from '@/components/base-node'
import { BaseHandle } from '@/components/base-handle'
import { NameField } from '@/components/EditableText'
import { IconButton } from '@/components/IconButton'
import { AnchorGrid, BoolCheckbox, EnumSelect, FloatSlider, SegmentedControl } from '@/components/NodeParameters'
import { RgbaColorPicker, type Rgba } from '@/components/RgbaColorPicker'
import { useGraphStore } from '@/stores/graphStore'
import { inputParam } from '@/made/definitions'
import { outsideValue } from '@/made/edit'
import { openDefId } from '@/made/level'
import { NEW_HANDLE, OUT_TYPE, type MadeInput } from '@/made/types'
import { getPortColor } from '@/utils/port-colors'
import { ds } from '@/generated/ds'
import { cn } from '@/lib/utils'

/** One input or output: double-click its name to rename it. */
function EndRow({ id, label, canRemove, first, handle, side, tall, children }: {
  id: string
  label: string
  canRemove: boolean
  first: boolean
  handle: ReactNode
  side: 'in' | 'out'
  tall?: boolean
  children?: ReactNode
}) {
  const [renaming, setRenaming] = useState(false)
  const { renameEnd, moveEndUp, removeEnd } = useGraphStore.getState()
  return (
    <div
      data-slot="made-end"
      data-end={id}
      className="group/end relative flex items-start gap-xs min-h-[20px] px-handle-offset nodrag"
      // Capture: a slider's own label resets the slider on double-click.
      onDoubleClickCapture={(e) => {
        if (!(e.target as HTMLElement).closest('[data-slot="made-end-label"], label, .text-handle') || (e.target as HTMLElement).closest('input, button')) return
        e.stopPropagation()
        setRenaming(true)
      }}
    >
      {handle}
      <div className="flex-1 min-w-0" title={`${label} · double-click the name to rename`}>
        {renaming
          ? <NameField value={label} className="w-full" onDone={(next) => { setRenaming(false); if (next !== null) renameEnd(id, next) }} />
          : children ?? <span data-slot="made-end-label" className="text-handle text-fg-dim block truncate select-none">{label}</span>}
      </div>
      <div className={cn('flex shrink-0 opacity-0 group-hover/end:opacity-100 group-focus-within/end:opacity-100 pointer-coarse:opacity-100', side === 'in' && 'pr-2xs', tall && '-mt-2xs')}>
        {!first && (
          <IconButton icon="arrowUp" aria-label={`Move ${label} up`} title="Move up" className={cn(ds.nodeTitle.collapse, 'size-[20px]')} iconClassName="size-[12px]" onClick={() => moveEndUp(id)} />
        )}
        {canRemove && (
          <IconButton icon="trash" aria-label={`Remove ${label}`} title="Remove" className={cn(ds.nodeTitle.collapse, 'size-[20px]')} iconClassName="size-[12px]" onClick={() => removeEnd(id)} />
        )}
      </div>
    </div>
  )
}

/** The control of an outside setting, showing and setting the open copy's value. */
function OutsideControl({ input }: { input: MadeInput }) {
  // The value is kept on the level above, which moves without this one changing.
  useGraphStore((s) => s.root)
  useGraphStore((s) => s.made)
  const state = useGraphStore.getState()
  const { value, set, by } = outsideValue(state, input.id)
  const param = inputParam(input)
  const change = (v: unknown) => state.setOutsideValue(input.id, v)
  if (!set) {
    return (
      <div className={ds.nodeParameters.connectedHeader}>
        <span className={ds.shaderNode.connectedLabel}>{input.label}</span>
        <span className={ds.shaderNode.connectedSource}>{by ? `← ${by}` : ''}</span>
      </div>
    )
  }
  if (param.type === 'color') {
    const c = (Array.isArray(value) ? value : [0, 0, 0, 1]) as number[]
    return <RgbaColorPicker label={input.label} mode="popover" value={[c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 1] as Rgba} onChange={change} />
  }
  if (param.type === 'bool') return <BoolCheckbox param={param} value={value === true} onChange={change} />
  if (param.type === 'enum') {
    const Menu = param.control === 'anchor-grid' ? AnchorGrid : param.control === 'segmented' ? SegmentedControl : EnumSelect
    return <Menu param={param} value={String(value)} onChange={change} />
  }
  return <FloatSlider param={param} value={Number(value)} onChange={change} />
}

export const MadeEnds = memo(({ id, data }: NodeProps) => {
  const def = useGraphStore((s) => { const open = openDefId(s); return open === null ? undefined : s.made[open] })
  const edges = useEdges()
  const updateNodeInternals = useUpdateNodeInternals()
  const isOut = (data as NodeData).type === OUT_TYPE
  const ends = isOut ? def?.outputs : def?.inputs
  // Rows move without the node changing size when two swap places.
  const layout = ends?.map((e) => e.id).join()
  useEffect(() => { updateNodeInternals(id) }, [layout, id, updateNodeInternals])
  if (!def || !ends) return null
  const wired = new Set(edges.map((e) => (isOut ? (e.target === id ? e.targetHandle : null) : e.source === id ? e.sourceHandle : null)))

  const handle = (port: string, color: string, top?: string) => (
    <BaseHandle
      type={isOut ? 'target' : 'source'}
      position={isOut ? Position.Left : Position.Right}
      id={port}
      handleColor={color}
      connected={wired.has(port)}
      className={top}
    />
  )
  return (
    <BaseNode className={isOut ? 'w-[170px]' : 'w-[240px]'}>
      <BaseNodeHeader><BaseNodeHeaderTitle>{isOut ? 'Output' : 'Inputs'}</BaseNodeHeaderTitle></BaseNodeHeader>
      <BaseNodeContent>
        {isOut
          ? def.outputs.map((o, i) => (
            <EndRow key={o.id} id={o.id} label={o.label} side="out" first={i === 0} canRemove={def.outputs.length > 1} handle={handle(o.id, getPortColor(o.type))} />
          ))
          : def.inputs.map((input, i) => {
            const tall = !!input.param
            return (
              <EndRow
                key={input.id} id={input.id} label={input.label} side="in" first={i === 0} canRemove tall={tall}
                handle={!input.param || input.param.connectable ? handle(input.id, getPortColor(input.type), tall ? 'top-[10px]!' : undefined) : null}
              >
                {input.param && <OutsideControl input={input} />}
              </EndRow>
            )
          })}
        {/* The circle that adds one. */}
        <div className={cn('relative min-h-[20px] px-handle-offset text-param text-fg-subtle select-none', !isOut && 'text-right pr-lg')}>
          {handle(NEW_HANDLE, 'var(--fg-subtle)')}
          {isOut ? 'Drop a wire to add one' : 'Drag to add an input'}
        </div>
      </BaseNodeContent>
    </BaseNode>
  )
})
MadeEnds.displayName = 'MadeEnds'
