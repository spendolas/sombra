/** Text that turns into a field on double-click. Enter or leaving it saves, Escape cancels. */
import { useLayoutEffect, useRef, useState } from 'react'
import { NODE_LABEL_MAX } from '@/nodes/node-label'
import { ds } from '@/generated/ds'
import { cn } from '@/lib/utils'

export function NameField({ value, onDone, className }: { value: string; onDone: (next: string | null) => void; className?: string }) {
  const [draft, setDraft] = useState(value)
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useLayoutEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  const finish = (save: boolean) => {
    if (done.current) return
    done.current = true
    onDone(save && draft.trim() !== '' ? draft.trim() : null)
  }
  return (
    <input
      ref={ref}
      aria-label="Name"
      className={cn(ds.inlineTextField.field, 'text-handle text-fg nodrag nopan nokey', className)}
      value={draft}
      maxLength={NODE_LABEL_MAX}
      spellCheck={false}
      autoComplete="off"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Enter') finish(true)
        else if (e.key === 'Escape') finish(false)
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    />
  )
}

export function EditableText({ value, onSave, className }: { value: string; onSave: (next: string) => void; className?: string }) {
  const [editing, setEditing] = useState(false)
  if (editing) return <NameField value={value} className="w-[120px]" onDone={(next) => { setEditing(false); if (next !== null) onSave(next) }} />
  return (
    <span
      title={`${value} · double-click to rename`}
      className={cn('truncate cursor-text', className)}
      onDoubleClick={(e) => { e.stopPropagation(); setEditing(true) }}
    >
      {value}
    </span>
  )
}
