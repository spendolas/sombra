/** On a slider or menu inside a made node: show it on the outside, or take it back in. */
import { IconButton } from '@/components/IconButton'
import { Tooltip } from '@/components/Tooltip'
import { useGraphStore } from '@/stores/graphStore'
import { ds } from '@/generated/ds'
import { cn } from '@/lib/utils'

export function PinButton({ nodeId, param, label, pinned, className }: {
  nodeId: string
  param: string
  label: string
  pinned: boolean
  className?: string
}) {
  const togglePin = useGraphStore((s) => s.togglePin)
  return (
    <Tooltip content={{ message: pinned ? 'Shown outside' : 'Show outside' }} align="end">
      <IconButton
        icon="pin"
        data-slot="pin"
        aria-label={`Show ${label} outside`}
        aria-pressed={pinned}
        className={cn(ds.nodeTitle.collapse, 'size-[20px] nodrag', pinned && 'bg-active! text-fg!', className)}
        iconClassName="size-[12px]"
        onClick={() => togglePin(nodeId, param)}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  )
}
