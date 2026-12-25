import { cn } from '@/lib/utils'

/** The dim every modal and full-window prompt puts over the editor. */
export const SCRIM_FILL = 'bg-overlay-scrim/70'

/** The panel every modal shares: surface, corner radius, shadow. Size and layout are the caller's. */
export function modalPanelClass(className?: string) {
  return cn(
    'max-w-[92vw] rounded-lg bg-surface-alt text-fg shadow-[0_24px_60px_-12px_rgba(0,0,0,0.7)]',
    className,
  )
}
