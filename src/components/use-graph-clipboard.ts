/**
 * Duplicate (Cmd/Ctrl+D), copy (Cmd/Ctrl+C) and paste (Cmd/Ctrl+V) for the
 * selected nodes. Copy and paste use the browser's own clipboard events, so
 * they need no permission prompt and work between tabs and on any keyboard
 * layout.
 */

import { useEffect, useRef, type RefObject } from 'react'
import { useReactFlow } from '@xyflow/react'
import { graphDocument, useGraphStore } from '@/stores/graphStore'
import { say } from '@/stores/noticeStore'
import { holdsOpen } from '@/made/edit'
import { canvasCovered } from '@/utils/canvas-covered'
import { clonePart, COPY_OFFSET, parsePart, partOrigin, selectedPart, serializePart } from '@/utils/graph-clipboard'
import { isTextEntry } from '@/utils/text-entry'

export function duplicateSelection(): void {
  const { nodes, edges, insertPart } = useGraphStore.getState()
  const part = selectedPart(nodes, edges)
  if (part.nodes.length === 0) return
  const origin = partOrigin(part)
  insertPart(clonePart(part, nodes, { x: origin.x + COPY_OFFSET, y: origin.y + COPY_OFFSET }))
}

export function useGraphClipboard(canvasRef: RefObject<HTMLElement | null>): void {
  const { screenToFlowPosition } = useReactFlow()
  const pointer = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      // Physical key position (e.code) so it works on any keyboard layout
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.code !== 'KeyD') return
      if (isTextEntry(e.target) || canvasCovered()) return
      e.preventDefault() // the browser's "bookmark this page"
      if (e.repeat) return
      duplicateSelection()
    }

    const onCopy = (e: ClipboardEvent) => {
      if (!e.clipboardData || isTextEntry(e.target) || canvasCovered()) return
      // Highlighted text wins: the user is copying that, not the nodes.
      if (window.getSelection()?.toString()) return
      const { nodes, edges } = useGraphStore.getState()
      const part = selectedPart(nodes, edges)
      if (part.nodes.length === 0) return
      e.preventDefault()
      e.clipboardData.setData('text/plain', serializePart({ ...part, made: graphDocument().made }))
    }

    const onPaste = (e: ClipboardEvent) => {
      const canvas = canvasRef.current
      if (!canvas || !e.clipboardData || isTextEntry(e.target) || canvasCovered()) return
      const { nodes, insertPart } = useGraphStore.getState()
      let part
      try {
        part = parsePart(e.clipboardData.getData('text/plain'), nodes, graphDocument().made)
      } catch (error) {
        console.error('[Sombra] Could not paste nodes:', error)
        return
      }
      if (!part) return
      e.preventDefault()
      // At the pointer when it is over the canvas, otherwise mid-canvas.
      const rect = canvas.getBoundingClientRect()
      const p = pointer.current
      const over = p && p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom
      const origin = screenToFlowPosition(over ? p : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
      if (useGraphStore.getState().path.length > 0 && part.nodes.some((n) => holdsOpen(useGraphStore.getState(), n.data.type, { ...part.made, ...graphDocument().made }))) {
        say('A node can’t contain itself.')
        return
      }
      insertPart({ ...clonePart(part, nodes, origin), made: part.made })
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('copy', onCopy)
    document.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('paste', onPaste)
    }
  }, [canvasRef, screenToFlowPosition])
}
