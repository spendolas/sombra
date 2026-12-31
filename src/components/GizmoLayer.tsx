import type { ReactNode } from 'react'
import { ViewportPortal, useStore } from '@xyflow/react'
import { useSettingsStore } from '../stores/settingsStore'

/**
 * Where the preview's gizmos are drawn. Normally on top of the page. When the
 * preview is the canvas background, between it and the nodes: a handle must not
 * cover a node's controls, and panning the nodes away uncovers it.
 */
export function GizmoLayer({ children }: { children: ReactNode }) {
  const behindNodes = useSettingsStore((s) => s.previewMode === 'background')
  return behindNodes ? <BehindNodes>{children}</BehindNodes> : children
}

/** Inside React Flow's panned and zoomed layer, below the nodes. Undoes the pan and zoom, so window coordinates still apply. */
function BehindNodes({ children }: { children: ReactNode }) {
  const [x, y, zoom] = useStore((s) => s.transform)
  const domNode = useStore((s) => s.domNode)
  const origin = domNode?.getBoundingClientRect()
  return (
    <ViewportPortal>
      <div
        className="absolute top-0 left-0 -z-10 pointer-events-none"
        style={{
          transformOrigin: '0 0',
          transform: `scale(${1 / zoom}) translate(${-x - (origin?.left ?? 0)}px, ${-y - (origin?.top ?? 0)}px)`,
        }}
      >
        {children}
      </div>
    </ViewportPortal>
  )
}
