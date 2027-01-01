import { IconButton } from '@/components/IconButton'
import { useSavedState } from '@/stores/my-node-list'
import { useGraphStore } from '@/stores/graphStore'
import { saveToMyNodes, useMyNodes } from '@/stores/myNodesStore'
import { ds } from '@/generated/ds'

export function SaveMadeButton({ defId, values }: { defId: string; values: () => Record<string, unknown> }) {
  const state = useSavedState(defId)
  const saved = useMyNodes((s) => s.saved[defId])
  // Saving this older one would throw away the newer one.
  if (state === 'newer' && saved) {
    return <IconButton label="Update" title="There is a newer version in My nodes" onClick={() => useGraphStore.getState().updateMade(saved.bundle)} />
  }
  const done = state === 'saved'
  return (
    <IconButton
      label={done ? 'Saved in My nodes' : state === 'none' ? 'Save to My nodes' : 'Save changes to My nodes'}
      title={done ? 'In My nodes, ready for any shader' : 'Keep it for other shaders'}
      disabled={done}
      className={done ? ds.button.textGhostDisabled : ds.button.textGhost}
      onClick={() => saveToMyNodes(defId, values())}
    />
  )
}
