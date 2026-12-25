/**
 * ModalShell — what every modal shares: the scrim over the editor, the way it is
 * dismissed, and the title row. Panels take their look from modalPanelClass.
 */

import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'
import { SCRIM_FILL } from '@/components/modal-shell-class'

/**
 * Full-window scrim, portalled to <body> so it escapes React Flow's transformed
 * stacking context. A press that starts AND ends on the scrim closes it: closing
 * on the press alone would let the release click the canvas underneath, and
 * closing on any click would end a text selection dragged out of the panel.
 */
export function ModalScrim({
  onClose,
  closeOnEscape = false,
  align = 'items-center',
  children,
}: {
  onClose: () => void
  /** Leave off when the modal handles Escape itself. */
  closeOnEscape?: boolean
  /** Where the panel sits vertically (`cn` does not merge, so this replaces the default). */
  align?: string
  children: ReactNode
}) {
  const pressedScrim = useRef(false)

  useEffect(() => {
    if (!closeOnEscape) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // An open colour-picker popover owns Escape (it closes itself) — don't also
      // tear down the whole modal on the same keypress.
      if (document.querySelector('[data-color-popover]')) return
      // Esc in a field cancels that edit. Read the event's own target, not
      // document.activeElement: the field's handler blur()s first, which would
      // move focus to <body> before this runs and defeat the guard.
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closeOnEscape, onClose])

  return createPortal(
    <div
      data-covers-canvas
      className={cn('fixed inset-0 z-[1000] flex justify-center', align, SCRIM_FILL)}
      onMouseDown={(e) => { pressedScrim.current = e.target === e.currentTarget }}
      onClick={(e) => {
        // Portalled events still bubble through the React tree to the canvas.
        e.stopPropagation()
        if (pressedScrim.current && e.target === e.currentTarget) onClose()
      }}
    >
      {children}
    </div>,
    document.body,
  )
}

/** Title on the left, close button on the right. */
export function ModalHeader({
  title,
  id,
  onClose,
  className,
  onPointerDown,
}: {
  title: string
  /** For the panel's aria-labelledby. */
  id: string
  onClose: () => void
  className?: string
  onPointerDown?: (e: React.PointerEvent) => void
}) {
  return (
    <div
      onPointerDown={onPointerDown}
      className={cn('flex flex-none select-none items-center justify-between bg-surface-alt px-xl py-lg', className)}
    >
      <h2 id={id} className="text-node-title text-fg">{title}</h2>
      <button
        type="button"
        className="grid h-7 w-7 place-items-center rounded-sm text-[15px] leading-none text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
        title="Close"
        aria-label="Close"
        onClick={onClose}
      >
        ✕
      </button>
    </div>
  )
}
