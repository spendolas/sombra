/**
 * TypedEdge - Custom edge component with port-type color coding
 */

import { BaseEdge, getBezierPath, type EdgeProps } from '@xyflow/react'
import { useSettingsStore } from '../stores/settingsStore'
import type { EdgeData } from '../nodes/types'
import { PORT_COLORS } from '../utils/port-colors'

export function TypedEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  markerEnd,
  selected,
}: EdgeProps) {
  const [edgePath] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  })

  const overPicture = useSettingsStore((s) => s.previewMode === 'background')
  const edgeData = data as EdgeData | undefined
  const portType = edgeData?.sourcePortType as string | undefined
  const color = (portType && PORT_COLORS[portType]) ?? PORT_COLORS.default

  const width = selected ? 2.5 : 1.5

  return (
    <>
      {/* Over a picture of any colour, a dark rim keeps the wire readable. */}
      {overPicture && (
        <path d={edgePath} fill="none" stroke="var(--surface)" strokeWidth={width + 3} strokeOpacity={0.7} data-wire-rim />
      )}
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        style={{
          stroke: color,
          strokeWidth: width,
          opacity: selected || overPicture ? 1 : 0.7,
        }}
      />
    </>
  )
}
