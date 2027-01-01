/**
 * GraphToolbar — the save/load/share/embed/export actions pill. Rendered as the
 * actions group inside NodesPanelOverlay's top-left cluster (it no longer owns a
 * React Flow Panel of its own — the overlay owns the single top-left Panel).
 */

import { useCallback, useEffect, useRef, useState, lazy, Suspense } from 'react'
import { useReactFlow } from '@xyflow/react'
import { IconButton } from '@/components/IconButton'
import { graphDocument, useGraphStore } from '@/stores/graphStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { getFitViewPadding } from '@/components/nodes-panel-layout'
import {
  exportToFile,
  importFromFile,
  downloadSombraFile,
  openSombraFile,
  extractSombraThumbnail,
  encodeCompactHash,
} from '@/utils/sombra-file'
import { normalizeDocumentImages } from '@/utils/process-image'
import { canvasCovered } from '@/utils/canvas-covered'
import { isTextEntry } from '@/utils/text-entry'
import { ds } from '@/generated/ds'
import { EmbedModal } from '@/components/EmbedModal'
import { offerFbmConversion } from '@/stores/fbmOfferStore'
import { FileDropDialog, type FileDropDialogState } from '@/components/FileDropOverlay'

const ExportModal = lazy(() =>
  import('@/export/ExportModal').then((m) => ({ default: m.ExportModal })),
)

export function GraphToolbar() {
  const { fitView } = useReactFlow()
  const [copied, setCopied] = useState(false)
  const [embedOpen, setEmbedOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [openDialog, setOpenDialog] = useState<FileDropDialogState | null>(null)
  const pendingOpenRef = useRef<{ name: string; payload: unknown } | null>(null)

  const handleSave = useCallback(async () => {
    const { nodes, edges, made } = graphDocument()
    const sombra = (window as unknown as {
      __sombra?: {
        captureThumbnail?: () => Promise<string | null>
      }
    }).__sombra
    const thumbnail = sombra?.captureThumbnail ? await sombra.captureThumbnail() : null
    const file = exportToFile(nodes, edges, thumbnail
      ? { mimeType: thumbnail.startsWith('data:image/webp') ? 'image/webp' : 'image/png', dataUrl: thumbnail }
      : undefined, made)
    downloadSombraFile(file)
  }, [])

  const resolveOpenDialog = useCallback(async (confirmed: boolean) => {
    const pending = pendingOpenRef.current
    pendingOpenRef.current = null
    setOpenDialog(null)
    if (!confirmed || !pending) return

    try {
      const doc = importFromFile(pending.payload)
      // Downscale/re-encode any large embedded image (e.g. a .sombra carrying a
      // 67MB source) — the same import processing an uploaded file gets.
      const { nodes, edges, made } = await normalizeDocumentImages(doc)
      useGraphStore.getState().loadGraph(nodes, edges, made)
      offerFbmConversion()
      setTimeout(() => fitView({ padding: getFitViewPadding(useSettingsStore.getState().nodesPanelOpen), duration: 300 }), 50)
    } catch (err) {
      console.error('[Sombra] Failed to open file:', err)
    }
  }, [fitView])

  const handleOpen = useCallback(async () => {
    try {
      const { name, payload } = await openSombraFile()
      pendingOpenRef.current = { name, payload }
      const thumbnail = extractSombraThumbnail(payload)
      setOpenDialog({
        title: `Open “${name}”?`,
        detail: 'This will close the current project and replace the canvas. You can undo afterward.',
        confirmLabel: 'Open project',
        cancelLabel: 'Cancel',
        thumbnailSrc: thumbnail?.dataUrl,
        thumbnailAlt: thumbnail ? `Preview of ${name}` : undefined,
      })
    } catch (err) {
      if (err instanceof Error && err.message === 'File selection cancelled') return
      console.error('[Sombra] Failed to open file:', err)
    }
  }, [])

  const handleShare = useCallback(async () => {
    const { nodes, edges, made } = graphDocument()
    const hash = encodeCompactHash(nodes, edges, made)
    const url = `${location.origin}${import.meta.env.BASE_URL}viewer.html#g=${hash}`
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      console.error('[Sombra] Failed to copy share URL to clipboard')
    }
  }, [])

  // Cmd/Ctrl+E exports, with Shift+E embeds, with Shift+S copies the share link.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      // Physical key position (e.code) so it works on any keyboard layout
      const action = e.shiftKey
        ? { KeyE: () => setEmbedOpen(true), KeyS: () => void handleShare() }[e.code]
        : { KeyE: () => setExportOpen(true) }[e.code]
      if (!action || isTextEntry(e.target) || canvasCovered()) return
      e.preventDefault()
      if (!e.repeat) action()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleShare])

  return (
    <>
      <div className={ds.graphToolbar.root}>
        <IconButton
          icon="download"
          onClick={handleSave}
          title="Save graph (.sombra)"
        />
        <IconButton
          icon="folderOpen"
          onClick={handleOpen}
          title="Open graph (.sombra)"
        />
        <IconButton
          icon={copied ? 'check' : 'share'}
          iconClassName={copied ? 'text-success' : undefined}
          onClick={handleShare}
          title="Copy shareable viewer URL (Cmd/Ctrl+Shift+S)"
        />
        <IconButton
          icon="code"
          onClick={() => setEmbedOpen(true)}
          title="Embed on a website (Cmd/Ctrl+Shift+E)"
        />
        <IconButton
          icon="film"
          onClick={() => setExportOpen(true)}
          title="Export video / image sequence (Cmd/Ctrl+E)"
        />
      </div>
      <EmbedModal open={embedOpen} onClose={() => setEmbedOpen(false)} />
      {openDialog && <FileDropDialog state={openDialog} onResolve={resolveOpenDialog} />}
      {exportOpen && (
        <Suspense fallback={null}>
          <ExportModal open={exportOpen} onClose={() => setExportOpen(false)} />
        </Suspense>
      )}
    </>
  )
}
