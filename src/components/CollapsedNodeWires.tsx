/**
 * CollapsedNodeWires — the wires of a node folded down to its header.
 *
 * The same idea as a collapsed Transform section: every wired port keeps a real
 * React Flow handle with its own id (saved wires resolve by handle id), all
 * stacked on one dot per side, so the wires stay drawn. The handles neither
 * start nor accept a connection, because one dot cannot say which port is
 * meant; a wire dragged onto the header opens the node instead.
 */

import { useState } from 'react'
import { Position } from '@xyflow/react'
import { BaseHandle } from '@/components/base-handle'
import { ds } from '@/generated/ds'
import { cn } from '@/lib/utils'

export interface CollapsedWire {
  /** Port id, and so the handle id the saved wire names. */
  id: string
  label: string
  /** What is at the other end, "<Node label>.<port>"; one entry per wire. */
  ends: string[]
  color: string
}

interface Props {
  inputs: CollapsedWire[]
  outputs: CollapsedWire[]
  onOpen: () => void
}

export function CollapsedNodeWires({ inputs, outputs, onOpen }: Props) {
  const [side, setSide] = useState<'in' | 'out' | null>(null)
  const listed = side === 'in' ? inputs : side === 'out' ? outputs : []

  const stack = (which: 'in' | 'out', wires: CollapsedWire[]) => wires.length > 0 && (
    <span
      data-node-gather={which}
      className={cn(ds.sectionHeader.gather, 'nodrag', which === 'out' && 'left-auto right-0 translate-x-1/2')}
      onPointerEnter={() => setSide(which)}
      onPointerLeave={() => setSide(null)}
      onClick={onOpen}
    >
      {wires.map((w) => (
        <BaseHandle
          key={w.id}
          type={which === 'in' ? 'target' : 'source'}
          position={which === 'in' ? Position.Left : Position.Right}
          id={w.id}
          handleColor={w.color}
          connected
          isConnectableStart={false}
          isConnectableEnd={false}
          // Centred on the gather box, which is centred on the node's edge.
          style={which === 'in' ? { left: '50%' } : { right: '50%' }}
        />
      ))}
    </span>
  )

  return (
    <>
      {stack('in', inputs)}
      {stack('out', outputs)}
      {listed.length > 0 && (
        <div role="tooltip" className={ds.sectionHeader.popover}>
          {listed.flatMap((w) => w.ends.map((end) => (
            <div key={`${w.id}:${end}`} className={ds.sectionHeader.popoverRow}>
              <span className={ds.sectionHeader.popoverParam}>{side === 'in' ? `→ ${w.label}` : `${w.label} →`}</span>
              <span className={ds.sectionHeader.popoverSource}>{side === 'in' ? 'from' : 'to'} {end}</span>
            </div>
          )))}
          <span className={ds.sectionHeader.popoverHint}>Click to open the node</span>
        </div>
      )}
    </>
  )
}
