/** Undo / redo buttons in the top-left cluster. Shortcuts live in App.tsx. */

import { IconButton } from '@/components/IconButton'
import { useGraphStore } from '@/stores/graphStore'
import { ds } from '@/generated/ds'

export function HistoryControls() {
  const canUndo = useGraphStore((s) => s.canUndo)
  const canRedo = useGraphStore((s) => s.canRedo)
  const undo = useGraphStore((s) => s.undo)
  const redo = useGraphStore((s) => s.redo)

  return (
    <div className={ds.previewToolbar.root}>
      <IconButton
        icon="undo"
        title="Undo (Cmd/Ctrl+Z)"
        aria-label="Undo"
        disabled={!canUndo}
        className={canUndo ? ds.button.ghost : ds.button.ghostDisabled}
        onClick={undo}
      />
      <IconButton
        icon="redo"
        title="Redo (Cmd/Ctrl+Shift+Z)"
        aria-label="Redo"
        disabled={!canRedo}
        className={canRedo ? ds.button.ghost : ds.button.ghostDisabled}
        onClick={redo}
      />
    </div>
  )
}
