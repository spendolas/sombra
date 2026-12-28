/**
 * ShapeDrawingPicker — the Shape node's own drawing: pick an SVG file, swap it or
 * clear it. Only there while Shape is Custom.
 */
import { useRef, useState } from 'react'
import { useGraphStore } from '../stores/graphStore'
import { MAX_SVG_CHARS, shapeDrawing } from '../utils/shape-field'

const TEXT_BUTTON = 'text-body text-fg-muted hover:text-fg transition-colors cursor-pointer shrink-0'

export function ShapeDrawingPicker({ nodeId, data }: { nodeId: string; data: Record<string, unknown> }) {
  const updateNodeData = useGraphStore((s) => s.updateNodeData)
  const inputRef = useRef<HTMLInputElement>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (data.shape !== 'custom') return null

  /** Merged into the node as it is now: reading a file takes a moment. */
  const store = (patch: Record<string, unknown>) => {
    const params = useGraphStore.getState().nodes.find((n) => n.id === nodeId)?.data.params
    if (params) updateNodeData(nodeId, { params: { ...params, ...patch } })
  }

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    // Cleared, so picking the same file again after an edit is noticed.
    e.target.value = ''
    if (!file) return
    setReading(true)
    setError(null)
    try {
      if (file.size > MAX_SVG_CHARS) throw new Error(`This SVG is too large (over ${MAX_SVG_CHARS / 1000} KB).`)
      const svg = await file.text()
      const { aspect } = await shapeDrawing(svg)
      store({ svg, svgName: file.name, svgAspect: aspect })
    } catch (err) {
      setError(err instanceof Error && err.message.startsWith('This SVG') ? err.message : 'This is not a readable SVG file.')
    } finally {
      setReading(false)
    }
  }

  const pick = () => inputRef.current?.click()
  const name = typeof data.svgName === 'string' && data.svgName ? data.svgName : 'Drawing'

  return (
    <div className="flex flex-col gap-y-md nodrag min-w-0 max-w-full overflow-hidden">
      <input ref={inputRef} type="file" accept=".svg,image/svg+xml" onChange={handleFile} className="hidden" />
      {typeof data.svg === 'string' && data.svg ? (
        <div className="flex flex-row items-center gap-sm min-w-0">
          <span className="text-body text-fg-dim truncate flex-1 min-w-0" title={name}>{name}</span>
          <button onClick={pick} disabled={reading} className={TEXT_BUTTON}>Replace</button>
          <button onClick={() => { setError(null); store({ svg: 0, svgName: '', svgAspect: 1 }) }} className={TEXT_BUTTON}>Clear</button>
        </div>
      ) : (
        <button
          onClick={pick}
          disabled={reading}
          className="flex items-center justify-center w-full py-md rounded-sm bg-surface-raised border border-edge-subtle text-body text-fg-dim hover:bg-hover hover:text-fg transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
        >
          {reading ? 'Reading…' : 'Upload SVG'}
        </button>
      )}
      {error && <span role="alert" className="text-body text-fg-dim">{error}</span>}
    </div>
  )
}
