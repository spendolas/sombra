/**
 * What the canvas shows about made nodes: where you are while one is open, and
 * the actions for what is selected, floating above it.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { useReactFlow, useStore, useViewport, ViewportPortal } from '@xyflow/react'
import { EditableText } from '@/components/EditableText'
import { IconButton } from '@/components/IconButton'
import { icons } from '@/components/icons'
import { SaveMadeButton } from '@/components/SaveMadeButton'
import { makeNodeFromSelection, MOD, SHIFT } from '@/components/made-actions'
import { duplicateSelection } from '@/components/use-graph-clipboard'
import { useGraphStore } from '@/stores/graphStore'
import { useNotice } from '@/stores/noticeStore'
import { canFold, openInstance } from '@/made/edit'
import { documentOf, openDefIds } from '@/made/level'
import { countCopies, madeIdOf } from '@/made/types'
import { ds } from '@/generated/ds'
import { cn } from '@/lib/utils'

/** Back / Shader / My node, beside the toolbar. */
export function MadeBreadcrumb() {
  const doc = useGraphStore(documentOf)
  const path = useGraphStore((s) => s.path)
  const closeTo = useGraphStore((s) => s.closeTo)
  const renameMade = useGraphStore((s) => s.renameMade)
  if (path.length === 0) return null
  const ids = openDefIds(doc, path)
  const open = ids[ids.length - 1]
  const def = doc.made[open]
  if (!def) return null
  const copies = countCopies(doc, open)
  const Back = icons.arrowLeft
  const slash = <span className="text-fg-muted text-mono-value leading-none self-center">/</span>
  return (
    <>
      <nav aria-label="Open node" data-slot="made-breadcrumb" className={cn(ds.previewToolbar.root, 'items-center')}>
        <button type="button" title="Back (Esc)" className={cn(ds.button.textGhost, 'flex-row gap-xs')} onClick={() => closeTo(ids.length - 1)}>
          <Back className="size-icon-sm" aria-hidden />
          {ids.length === 1 && 'Shader'}
        </button>
        {ids.length > 1 && <IconButton label="Shader" title="Back to the shader" onClick={() => closeTo(0)} />}
        {ids.slice(0, -1).map((id, i) => (
          <span key={path[i]} className="flex items-center gap-xs">
            {slash}
            <IconButton label={doc.made[id].name} onClick={() => closeTo(i + 1)} />
          </span>
        ))}
        {slash}
        <EditableText value={def.name} onSave={(name) => renameMade(open, name)} className="text-mono-value text-fg leading-none self-center px-sm max-w-[180px]" />
        {copies > 1 && <span className="text-param text-fg-subtle pr-sm whitespace-nowrap leading-none self-center">{copies} copies change together</span>}
      </nav>
      <div className={ds.previewToolbar.root}>
        <SaveMadeButton defId={open} values={() => openInstance(useGraphStore.getState())?.node.data.params ?? {}} />
      </div>
    </>
  )
}

/** The actions for the selection, above it at a constant size. */
export function SelectionPill() {
  const nodes = useGraphStore((s) => s.nodes)
  const doc = useGraphStore(documentOf)
  const { unpackNode, openNode, makeSeparate } = useGraphStore.getState()
  const { getNodesBounds } = useReactFlow()
  const { zoom } = useViewport()
  const selecting = useStore((s) => s.userSelectionActive)
  const picked = nodes.filter((n) => n.selected && canFold(n))
  const made = picked.length === 1 ? madeIdOf(picked[0].data.type) : null
  const show = !selecting && !picked.some((n) => n.dragging) && (picked.length > 1 || (made !== null && !!doc.made[made]))
  const ref = useRef<HTMLDivElement>(null)
  const [lift, setLift] = useState(0)
  // A picture that comes and goes sits above its node's own box.
  const ids = show ? picked.map((n) => n.id).join() : ''
  useLayoutEffect(() => {
    if (!ids) return
    const measure = () => {
      const top = Math.min(...picked.map((n) => n.position.y))
      setLift(Math.max(0, ...picked.map((n) => {
        const card = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${n.id}"] > div`)
        return top - n.position.y - (card?.offsetTop ?? 0)
      })))
    }
    measure()
    const t = setTimeout(measure, 350) // it opens and closes in 300 ms
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- picked follows nodes
  }, [ids, nodes])
  if (!show) return null
  const box = getNodesBounds(picked.map((n) => n.id))
  const one = picked[0]
  return (
    <ViewportPortal>
      <div
        ref={ref}
        data-slot="selection-pill"
        role="toolbar"
        aria-label="Selected nodes"
        className={cn(ds.previewToolbar.root, 'absolute z-[1001] pointer-events-auto w-max origin-bottom shadow-lg nopan nodrag')}
        style={{ left: box.x + box.width / 2, top: box.y - lift - 12 / zoom, transform: `translate(-50%, -100%) scale(${1 / zoom})` }}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {made === null ? (
          <IconButton label={`Make node  ${MOD}G`} title="Fold the selected nodes into one" className={cn(ds.button.textGhostActive, 'hover:bg-indigo-hover! cursor-pointer!')} onClick={makeNodeFromSelection} />
        ) : (
          <>
            <IconButton label="Open" title="Open (double-click its picture)" onClick={() => openNode(one.id)} />
            <IconButton label="Duplicate" title={`Duplicate (${MOD}D)`} onClick={duplicateSelection} />
            {countCopies(doc, made) > 1 && <IconButton label="Make separate" title="Give this copy its own insides" onClick={() => makeSeparate(one.id)} />}
            <IconButton label="Unpack" title={`Unpack (${SHIFT}${MOD}G)`} onClick={() => unpackNode(one.id)} />
            <SaveMadeButton defId={made} values={() => one.data.params} />
          </>
        )}
      </div>
    </ViewportPortal>
  )
}

/** The edge of the floating canvas while a made node is open (CanvasCard), and the line that says why something did not happen. */
export function MadeFrame() {
  const inside = useGraphStore((s) => s.path.length > 0)
  const text = useNotice((s) => s.text)
  return (
    <>
      {inside && <div data-slot="made-frame" className="absolute inset-0 z-[5] pointer-events-none rounded-lg border border-edge-card" />}
      <div role="status" className={cn('absolute bottom-xl left-1/2 -translate-x-1/2 z-10 pointer-events-none rounded-md bg-surface-elevated px-lg py-sm text-body text-fg transition-opacity', text ? 'opacity-100' : 'opacity-0')}>{text}</div>
    </>
  )
}
