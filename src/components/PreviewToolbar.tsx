import { IconButton } from '@/components/IconButton'
import { useSettingsStore } from '@/stores/settingsStore'
import { cn } from '@/lib/utils'
import { ds } from '@/generated/ds'

interface PreviewToolbarProps {
  className?: string
}

export function PreviewToolbar({ className }: PreviewToolbarProps) {
  const previewMode = useSettingsStore((s) => s.previewMode)
  const previousPreviewMode = useSettingsStore((s) => s.previousPreviewMode)
  const splitDirection = useSettingsStore((s) => s.splitDirection)
  const setPreviewMode = useSettingsStore((s) => s.setPreviewMode)
  const dockPreview = useSettingsStore((s) => s.dockPreview)
  const toggleSplitSwapped = useSettingsStore((s) => s.toggleSplitSwapped)

  const isDockedH = previewMode === 'docked' && splitDirection === 'horizontal'
  const isDockedV = previewMode === 'docked' && splitDirection === 'vertical'

  const active = ds.button.ghostActive
  const inactive = ds.button.ghost
  // Split buttons keep a secondary action while active (re-click swaps sides),
  // so they stay clickable; floating and background have no secondary action → default cursor.
  const activeSwap = cn(ds.button.ghostActive, 'cursor-pointer')

  // In fullwindow mode, only show a collapse button
  if (previewMode === 'fullwindow') {
    return (
      <div
        className={cn(
          ds.previewToolbar.root,
          className
        )}
      >
        <IconButton
          icon="minimize"
          title="Exit full window (F / Esc)"
          className={inactive}
          onClick={() => setPreviewMode(previousPreviewMode === 'fullwindow' ? 'docked' : previousPreviewMode)}
        />
      </div>
    )
  }

  return (
    <div className={cn(ds.previewToolbar.wrapper, className)}>
      <div
        className={ds.previewToolbar.root}
      >
        <IconButton
          icon="rows"
          title="Vertical split"
          className={isDockedV ? activeSwap : inactive}
          onClick={() => { if (isDockedV) { toggleSplitSwapped() } else { dockPreview('vertical') } }}
        />
        <IconButton
          icon="columns"
          title="Horizontal split"
          className={isDockedH ? activeSwap : inactive}
          onClick={() => { if (isDockedH) { toggleSplitSwapped() } else { dockPreview('horizontal') } }}
        />
        <IconButton
          icon="pip"
          title="Floating"
          className={previewMode === 'floating' ? active : inactive}
          onClick={() => setPreviewMode('floating')}
        />
        <IconButton
          icon="wallpaper"
          title="Canvas background"
          className={previewMode === 'background' ? active : inactive}
          onClick={() => setPreviewMode('background')}
        />
      </div>
      <div className={ds.previewToolbar.root}>
        <IconButton
          icon="scan"
          title="Full window (F)"
          className={inactive}
          onClick={() => setPreviewMode('fullwindow')}
        />
      </div>
    </div>
  )
}
