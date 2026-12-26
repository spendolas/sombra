/**
 * Offers to turn a graph's retired FBM nodes into Noise nodes: each time a project
 * with some is opened, and once for the graph the browser had saved.
 */

import { useEffect } from 'react'
import { offerFbmConversion, useFbmOffer } from '@/stores/fbmOfferStore'
import { useGraphStore } from '@/stores/graphStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { fbmNodes } from '@/utils/convert-fbm'
import { FileDropDialog } from '@/components/FileDropOverlay'

export function ConvertFbmDialog() {
  const count = useFbmOffer((s) => s.count)

  useEffect(() => {
    // The saved graph comes back on every load: do not ask again about nodes kept before.
    const kept = new Set(useSettingsStore.getState().keptFbmNodes)
    if (fbmNodes(useGraphStore.getState().nodes).some((n) => !kept.has(n.id))) offerFbmConversion()
  }, [])

  if (count === 0) return null
  const resolve = (convert: boolean) => {
    const graph = useGraphStore.getState()
    if (convert) graph.convertFbmNodes()
    else useSettingsStore.setState({ keptFbmNodes: fbmNodes(graph.nodes).map((n) => n.id) })
    useFbmOffer.setState({ count: 0 })
  }
  return (
    <FileDropDialog
      state={{
        title: count === 1 ? 'Convert the old FBM node?' : `Convert ${count} old FBM nodes?`,
        detail: 'The Noise node now does what FBM did. The picture, wires and embed knob names stay the same. You can undo afterward.',
        confirmLabel: 'Convert to Noise',
        cancelLabel: 'Keep as is',
      }}
      onResolve={resolve}
    />
  )
}
