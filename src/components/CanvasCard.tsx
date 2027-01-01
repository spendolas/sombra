import { useEffect, useRef, type ReactNode } from 'react'
import { watchLevels } from '@/components/level-transition'
import { useGraphStore } from '@/stores/graphStore'
import { cn } from '@/lib/utils'

/**
 * Holds the node canvas. While a made node is open the canvas floats as a card on
 * a plain backdrop, so the inside of a node reads as a place of its own.
 *
 * `behind` (the picture, when it is the canvas background) never changes size:
 * the frame covers what is outside the card. Always the same elements: the canvas
 * must never remount.
 */
export function CanvasCard({ behind, children }: { behind?: ReactNode; children: ReactNode }) {
  const inside = useGraphStore((s) => s.path.length > 0)
  const root = useRef<HTMLDivElement>(null)
  const live = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  useEffect(() => watchLevels({ root: root.current!, live: live.current!, frame: frame.current! }), [])
  return (
    <div ref={root} className="relative isolate w-full h-full overflow-hidden bg-surface">
      {behind}
      {/* The size and radius are also in level-transition.ts. */}
      <div ref={live} data-slot={inside ? 'canvas-live made-card' : 'canvas-live'} className={cn('absolute', inside ? 'inset-[16px] rounded-[24px] overflow-hidden' : 'inset-0')}>
        {children}
      </div>
      <div
        ref={frame}
        hidden={!inside}
        data-slot="made-frame"
        className="absolute inset-[16px] rounded-[24px] border border-edge-card pointer-events-none shadow-[0_2px_6px_rgb(0_0_0/0.55),0_6px_16px_rgb(0_0_0/0.45),0_0_0_9999px_var(--surface-elevated)]"
      />
    </div>
  )
}
