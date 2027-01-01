/**
 * NodePalette - Categorized list of draggable nodes
 */

import { useState } from 'react'
import { nodeRegistry } from '../nodes/registry'
import { madeType } from '../made/types'
import { useMyNodeList } from '../stores/my-node-list'
import { removeFromMyNodes } from '../stores/myNodesStore'
import { IconButton } from '@/components/IconButton'
import { MOD } from '@/components/made-actions'
import { cn } from '@/lib/utils'
import { ds } from '@/generated/ds'

export function NodePalette() {
  const categories = nodeRegistry.getCategories()

  const onDragStart = (event: React.DragEvent, nodeType: string) => {
    event.dataTransfer.setData('application/reactflow', nodeType)
    event.dataTransfer.effectAllowed = 'move'
  }

  return (
    <div className={ds.nodePalette.root}>
      <div className={ds.nodePalette.categoryGroup}>
        <MyNodes onDragStart={onDragStart} />
        {categories.map((category) => {
          const nodes = nodeRegistry.getByCategory(category)
          return (
            <div key={category}>
              <h3 className={ds.categoryHeader.root}>
                {category}
              </h3>
              <div className={ds.nodePalette.itemList}>
                {nodes.map((node) => (
                  <div
                    key={node.type}
                    draggable
                    onDragStart={(e) => onDragStart(e, node.type)}
                    className={ds.paletteItem.root}
                    title={node.description}
                  >
                    {node.label}
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** The nodes the user made: saved ones, then those only the open shader has. */
function MyNodes({ onDragStart }: { onDragStart: (event: React.DragEvent, nodeType: string) => void }) {
  const list = useMyNodeList()
  // Removing asks once more, on the same button: a saved node cannot be brought back.
  const [asking, setAsking] = useState<string | null>(null)
  const item = ({ id, name, saved }: (typeof list)[number]) => (
    <div
      key={id}
      draggable
      onDragStart={(e) => onDragStart(e, madeType(id))}
      onPointerLeave={() => setAsking(null)}
      className={cn(ds.paletteItem.root, 'group/mine gap-xs justify-between')}
      title={saved ? `${name}, saved in My nodes` : `${name}, only in this shader`}
    >
      <span className="truncate min-w-0">{name}</span>
      {saved && (asking === id ? (
        <IconButton label="Remove?" title="Shaders that use it keep their copy" className={cn(ds.button.textGhost, 'h-[18px]! -my-xs text-warning! shrink-0')} onClick={() => { setAsking(null); removeFromMyNodes(id) }} />
      ) : (
        <IconButton icon="trash" aria-label={`Remove ${name} from My nodes`} title="Remove from My nodes" className={cn(ds.nodeTitle.collapse, 'size-[18px]! -my-xs opacity-0 group-hover/mine:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100')} iconClassName="size-[12px]" onClick={() => setAsking(id)} />
      ))}
    </div>
  )
  const saved = list.filter((n) => n.saved), here = list.filter((n) => !n.saved)
  return (
    <div data-slot="my-nodes">
      <h3 className={ds.categoryHeader.root}>My nodes</h3>
      <div className={ds.nodePalette.itemList}>{saved.map(item)}</div>
      {here.length > 0 && <p className="text-param text-fg-subtle px-md pt-sm pb-2xs">Only in this shader</p>}
      <div className={ds.nodePalette.itemList}>{here.map(item)}</div>
      {list.length === 0 && <p className="text-param text-fg-subtle px-md">Select some nodes and press {MOD}G to make your own.</p>}
    </div>
  )
}
