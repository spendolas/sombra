import type { ReactNode } from 'react'
import { useGraphStore } from '@/stores/graphStore'
import { cn } from '@/lib/utils'

/**
 * Holds the node canvas. While a made node is open the canvas floats as a card on
 * a plain backdrop, so the inside of a node reads as a place of its own.
 * Always the same elements: the canvas must never remount.
 */
export function CanvasCard({ children }: { children: ReactNode }) {
  const inside = useGraphStore((s) => s.path.length > 0)
  return (
    <div className={cn('relative w-full h-full transition-colors duration-200 motion-reduce:transition-none', inside ? 'bg-surface-elevated' : 'bg-surface')}>
      <div
        data-slot={inside ? 'made-card' : undefined}
        className={cn(
          'absolute overflow-hidden transition-[inset,border-radius,box-shadow] duration-200 ease-out motion-reduce:transition-none',
          inside ? 'inset-[16px] rounded-lg shadow-2xl' : 'inset-0',
        )}
      >
        {children}
      </div>
    </div>
  )
}
