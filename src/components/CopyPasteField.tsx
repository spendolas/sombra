/**
 * CopyPasteField - a value as one line of text: copy it, or paste another over it. Text that can't
 * be read turns the box red with the reason under it, and the value stays as it was. `children`
 * are more buttons for the same row.
 */
import { useRef, useState, type ReactNode } from 'react'
import { icons } from '@/components/icons'
import { cn } from '@/lib/utils'
import { ds } from '@/generated/ds'

export function CopyPasteField({ text, copyText = text, label, copyLabel, title, onCommit, copyInside = false, children, ...props }: {
  text: string
  /** What Copy gives, when it says more than the box shows. */
  copyText?: string
  label: string
  copyLabel: string
  title: string
  /** Takes the new text. Throws an Error with the reason when it can't be read. */
  onCommit: (text: string) => void
  /** Copy sits in the box, to leave room for `children`. */
  copyInside?: boolean
  children?: ReactNode
  'data-slot'?: string
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const commit = (value: string): boolean => {
    if (value.trim() === text) { setDraft(null); setError(null); return true }
    try {
      onCommit(value)
      setDraft(null)
      setError(null)
      return true
    } catch (e) {
      setDraft(value)
      setError(e instanceof Error ? e.message : String(e))
      return false
    }
  }
  const copy = () => {
    navigator.clipboard.writeText(copyText).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }, () => input.current?.select())
  }
  const isWhole = (el: HTMLInputElement) => el.selectionStart === 0 && el.selectionEnd === el.value.length
  const copyButton = (
    <button type="button" title={copyInside ? copyLabel : 'Copy'} aria-label={copyLabel} onClick={copy}
      className={copyInside ? ds.copyPasteField.copyInside : cn(ds.segmented.segment, 'flex-none w-select-h')}>
      {copied ? <icons.check className="w-3.5 h-3.5 text-success" /> : <icons.copy className="w-3.5 h-3.5" />}
    </button>
  )
  return (
    <>
      <div className="flex gap-xs" {...props}>
        <div className="relative flex flex-1 min-w-0">
          <input
            ref={input}
            value={draft ?? text}
            aria-label={label}
            title={title}
            aria-invalid={error !== null}
            spellCheck={false}
            autoComplete="off"
            className={cn(error ? ds.copyPasteField.fieldInvalid : ds.copyPasteField.field, copyInside && 'pr-2xl')}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => { setDraft(e.target.value); setError(null) }}
            onCopy={(e) => {
              if (draft !== null || !isWhole(e.currentTarget)) return
              e.preventDefault()
              e.clipboardData.setData('text/plain', copyText)
            }}
            onPaste={(e) => {
              // A paste over everything is a whole new value, so it takes effect at once.
              if (!isWhole(e.currentTarget)) return
              e.preventDefault()
              commit(e.clipboardData.getData('text'))
            }}
            onBlur={() => { if (draft !== null && !error) commit(draft) }}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter' && commit(e.currentTarget.value)) e.currentTarget.blur()
              if (e.key === 'Escape') { setDraft(null); setError(null) }
            }}
          />
          {copyInside && copyButton}
        </div>
        {!copyInside && copyButton}
        {children}
      </div>
      {error && <span role="alert" className="text-param text-error">{error}</span>}
    </>
  )
}
