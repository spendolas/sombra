import type { RefObject } from 'react'
import { PreviewToolbar } from './PreviewToolbar'
import { BackgroundModeControl } from './BackgroundModeControl'
import { GizmoViewControl } from './GizmoViewControl'
import { ShaderPlaceholder } from './ShaderPlaceholder'
import { PreviewBackdrop } from './PreviewBackdrop'
import { CompileErrorBanner } from './CompileErrorBanner'

/** The preview as the node canvas's background: it fills the canvas area behind the nodes and stays still while they pan. */
export function CanvasBackgroundPreview({ targetRef }: { targetRef: RefObject<HTMLDivElement | null> }) {
  return (
    <div className="absolute inset-0 isolate overflow-hidden bg-surface" data-testid="canvas-background-preview">
      <PreviewBackdrop />
      <div ref={targetRef} className="w-full h-full" />
      <ShaderPlaceholder />
    </div>
  )
}

/** The controls the other preview hosts carry themselves, above the nodes in the corners the canvas leaves free. */
export function CanvasBackgroundControls() {
  return (
    <div className="absolute inset-0 z-10 pointer-events-none">
      <div className="absolute top-xl right-xl flex items-center gap-md pointer-events-auto">
        <GizmoViewControl />
        <BackgroundModeControl />
        <PreviewToolbar />
      </div>
      {/* Clear of the zoom bar (bottom left) and the minimap (bottom right). */}
      <div className="absolute inset-y-0 left-[320px] right-[240px] *:pointer-events-auto">
        <CompileErrorBanner />
      </div>
    </div>
  )
}
