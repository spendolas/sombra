/** The open offer to convert old FBM nodes (ConvertFbmDialog). */

import { create } from 'zustand'
import { fbmNodes } from '@/utils/convert-fbm'
import { graphDocument } from './graphStore'

/** How many FBM nodes the offer is about; 0 = no offer. */
export const useFbmOffer = create<{ count: number }>(() => ({ count: 0 }))

/** The old FBM nodes of the whole shader, inside made nodes too. */
export function allFbmNodes() {
  const doc = graphDocument()
  return [doc, ...Object.values(doc.made)].flatMap((l) => fbmNodes(l.nodes))
}

/** Call after a project has been opened. */
export function offerFbmConversion() {
  useFbmOffer.setState({ count: allFbmNodes().length })
}
