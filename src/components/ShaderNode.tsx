/**
 * ShaderNode - Visual component for shader nodes on the canvas
 */

import { memo, useCallback, useMemo, useRef, useEffect } from 'react'
import { Position, useEdges, useUpdateNodeInternals, type NodeProps } from '@xyflow/react'
import { matchesShowWhen, type NodeData, type NodeParameter } from '../nodes/types'
import { nodeRegistry } from '../nodes/registry'
import { resolveParams } from '../nodes/resolve-dynamic'
import { FloatSlider, AnchorGrid, EnumSelect, BoolCheckbox, SegmentedControl } from './NodeParameters'
import { worldOffsetToNode, nodeOffsetToWorld } from '../compiler/ir/srt'
import { useSettingsStore } from '../stores/settingsStore'
import { useGraphStore } from '../stores/graphStore'
import { usePreviewStore } from '../stores/previewStore'
import { setPreviewVisible } from '../renderer/preview-visibility'
import { useParamPreview } from '../stores/paramPreviewStore'
import { useCompilerStore } from '../stores/compilerStore'
import { BaseNode, BaseNodeHeader, BaseNodeContent } from '@/components/base-node'
import { NodeTitle } from '@/components/NodeTitle'
import { TransformSection, type TransformWire } from '@/components/TransformSection'
import { CollapsedNodeWires, type CollapsedWire } from '@/components/CollapsedNodeWires'
import { useConnectionOver } from '@/components/use-connection-over'
import { Tooltip } from '@/components/Tooltip'
import { isSectionCollapsed, NODE_SECTION, TRANSFORM_SECTION } from '../nodes/node-ui'
import { hasDuplicateLabel } from '../nodes/node-label'
import { LabeledHandle } from '@/components/labeled-handle'
import { BaseHandle } from '@/components/base-handle'
import { IconButton } from '@/components/IconButton'
import { RgbaColorPicker, type Rgba } from '@/components/RgbaColorPicker'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { WiredParamRow, type WiredValue } from '@/components/WiredParamRow'
import { resolveConstantSource, formatterFor } from '../utils/wired-source'
import { NODE_BODIES } from '@/components/node-bodies'
import { cn } from '@/lib/utils'
import { ds } from '@/generated/ds'

import { getPreviewSize } from '../renderer/preview-size'
import { getPortColor } from '../utils/port-colors'

/**
 * Isolated preview thumbnail — subscribes to preview store independently
 * so that ImageBitmap updates don't trigger ShaderNode re-renders.
 * Draws ImageBitmap to a canvas element (zero-copy, no PNG encoding).
 */
const NodePreview = memo(({ nodeId }: { nodeId: string }) => {
  const bitmap = usePreviewStore((s) => s.previews[nodeId])
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    // The raster follows the screen DPR, so size the canvas to the bitmap
    // (resizing also clears it).
    if (bitmap && (canvas.width !== bitmap.width || canvas.height !== bitmap.height)) {
      canvas.width = bitmap.width
      canvas.height = bitmap.height
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (bitmap) ctx.drawImage(bitmap, 0, 0)
  }, [bitmap])

  // Report on-screen state so the scheduler can skip off-screen thumbnails.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || typeof IntersectionObserver === 'undefined') {
      setPreviewVisible(nodeId, true)
      return () => setPreviewVisible(nodeId, false)
    }
    const io = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1]
        if (last) setPreviewVisible(nodeId, last.isIntersecting)
      },
      { rootMargin: '100px' },
    )
    io.observe(canvas)
    return () => {
      io.disconnect()
      setPreviewVisible(nodeId, false)
    }
  }, [nodeId])

  return (
    // The canvas is absolutely positioned inside a full-width square box so its
    // raster size (width/height attrs) never feeds the node's intrinsic width —
    // otherwise every node grows to the raster edge.
    <div className={ds.nodePreview.root}>
      <canvas
        ref={canvasRef}
        width={getPreviewSize()}
        height={getPreviewSize()}
        className="absolute inset-0 w-full h-full"
      />
    </div>
  )
})
NodePreview.displayName = 'NodePreview'

/**
 * Check if a param is visible given current param values
 */
function isParamVisible(param: NodeParameter, currentValues: Record<string, unknown>, allParams: NodeParameter[]): boolean {
  if (param.hidden) return false
  return matchesShowWhen(param.showWhen, currentValues, allParams)
}

export const ShaderNode = memo(({ id, data }: NodeProps) => {
  const edges = useEdges()
  const allNodes = useGraphStore((state) => state.nodes)
  // Global coords-view switch — drives the Node-view offset-slider display.
  const gizmoView = useSettingsStore((s) => s.gizmoView)
  const nodeData = data as NodeData
  const definition = nodeRegistry.get(nodeData.type)
  const updateNodeData = useGraphStore((state) => state.updateNodeData)
  const setOutputAnchor = useGraphStore((state) => state.setOutputAnchor)

  const currentValues = useMemo(
    () => nodeData.params || ({} as Record<string, unknown>),
    [nodeData.params]
  )

  const handleParamChange = useCallback(
    (paramId: string, value: unknown) => {
      updateNodeData(id, {
        params: {
          ...(nodeData.params || {}),
          [paramId]: value,
        },
      })
    },
    [id, nodeData.params, updateNodeData]
  )

  // A dropdown option hovered while open: shown in the viewport, not applied.
  const handleParamPreview = useParamPreview(id)

  // Multi-param write in ONE update — two sequential handleParamChange calls
  // would clobber each other through the stale nodeData.params closure.
  // Used by the Node-view offset sliders (one drag writes both X and Y).
  const handleParamsChange = useCallback(
    (patch: Record<string, unknown>) => {
      updateNodeData(id, {
        params: {
          ...(nodeData.params || {}),
          ...patch,
        },
      })
    },
    [id, nodeData.params, updateNodeData]
  )

  // Dynamic input +/- handlers (must be before early return)
  const inputCount = Number(currentValues.inputCount) || 2
  const maxInputCount = definition?.params?.find((p) => p.id === 'inputCount')?.max ?? 8

  const handleAddInput = useCallback(() => {
    if (inputCount >= maxInputCount) return
    updateNodeData(id, {
      params: { ...currentValues, inputCount: inputCount + 1 },
    })
  }, [id, currentValues, inputCount, maxInputCount, updateNodeData])

  const handleRemoveInput = useCallback(() => {
    if (inputCount <= 2) return
    const newCount = inputCount - 1
    // Remove edges connected to the deleted port
    const deletedPortId = `in_${newCount}`
    const edgesToRemove = edges
      .filter((e) => e.target === id && e.targetHandle === deletedPortId)
      .map((e) => e.id)
    updateNodeData(id, { params: { ...currentValues, inputCount: newCount } }, edgesToRemove)
  }, [id, currentValues, inputCount, edges, updateNodeData])

  // Compile errors attributed to this node (before early return — hook order)
  const allErrors = useCompilerStore((s) => s.errors)
  const nodeErrors = useMemo(() => allErrors.filter((e) => e.nodeId === id), [allErrors, id])

  // Transform (framework SRT) section: collapsed by default (the on-preview
  // gizmo is the primary way to place a node). The user's choice is stored on
  // the node (data.ui) — view state, no history entry, no recompile.
  const transformOpen = !isSectionCollapsed(nodeData, TRANSFORM_SECTION)
  const setSectionCollapsed = useGraphStore((state) => state.setSectionCollapsed)
  const setTransformOpen = useCallback(
    (next: boolean) => setSectionCollapsed(id, TRANSFORM_SECTION, !next),
    [id, setSectionCollapsed]
  )

  // The whole node folded down to its header. Same rules as a section: view
  // state on the node, and a wire held over the header for a moment opens it.
  const collapsed = isSectionCollapsed(nodeData, NODE_SECTION)
  const setCollapsed = useCallback(
    (next: boolean) => setSectionCollapsed(id, NODE_SECTION, next),
    [id, setSectionCollapsed]
  )
  const headerRef = useRef<HTMLElement>(null)
  const wireOverHeader = useConnectionOver(headerRef, collapsed)
  useEffect(() => {
    if (!wireOverHeader) return
    const t = window.setTimeout(() => setCollapsed(false), 400)
    return () => window.clearTimeout(t)
  }, [wireOverHeader, setCollapsed])

  // Rename: one undo step, never a recompile (the label is in no compile key).
  const renameNode = useGraphStore((state) => state.renameNode)
  const onRename = useCallback((name: string | undefined) => renameNode(id, name), [id, renameNode])
  // Duplicate custom names, grouped by the knob-key slug the manifest numbers.
  // The slug set is built once per nodes array and shared by every node.
  const duplicateName = useGraphStore((state) => hasDuplicateLabel(state.nodes, nodeData.label))

  // Determine if preview should show via upstream graph traversal.
  // BFS backward: if ANY always-visual node exists upstream, show preview.
  // Computed before the early return so the animation hooks below stay
  // unconditional (rules of hooks).
  const showPreview = !!definition && !definition.hidePreview && (!definition.conditionalPreview || (() => {
    /**
     * Sources feeding a node's actual input PORTS. Connectable params are
     * deliberately excluded: wiring a scalar into a param cannot make a preview
     * meaningful. A Gaussian Blur with no Source renders black no matter what
     * drives its Radius, and following the Radius wire made it show that black
     * thumbnail as though content were upstream.
     */
    const portFedSources = (nodeId: string): string[] => {
      const data = allNodes.find(n => n.id === nodeId)?.data as NodeData | undefined
      const def = data?.type ? nodeRegistry.get(data.type) : undefined
      if (!def) return []
      const ports = def.dynamicInputs ? def.dynamicInputs(data?.params ?? {}) : def.inputs
      const portIds = new Set(def.previewPorts ? def.previewPorts(data?.params ?? {}) : ports.map(p => p.id))
      return edges
        .filter(e => e.target === nodeId && portIds.has(e.targetHandle ?? ''))
        .map(e => e.source)
    }

    const visited = new Set<string>()
    const queue = portFedSources(id)
    while (queue.length > 0) {
      const srcId = queue.pop()!
      if (visited.has(srcId)) continue
      visited.add(srcId)
      const srcType = (allNodes.find(n => n.id === srcId)?.data as NodeData | undefined)?.type
      const srcDef = srcType ? nodeRegistry.get(srcType) : undefined
      if (!srcDef || srcDef.hidePreview) continue
      if (!srcDef.conditionalPreview) return true // found always-visual upstream
      // Conditional — keep searching its inputs
      queue.push(...portFedSources(srcId))
    }
    return false
  })())

  const baseNodeRef = useRef<HTMLDivElement>(null)
  const animatedPreview = !!definition?.conditionalPreview && !definition.hidePreview
  const previewWrapperRef = useRef<HTMLDivElement>(null)
  const animRef = useRef<number>(0)
  const mountedRef = useRef(false)

  // Animate preview expand/collapse — JS-driven for perfect sync
  useEffect(() => {
    const baseNode = baseNodeRef.current
    if (!baseNode || !animatedPreview) return
    cancelAnimationFrame(animRef.current)

    // An open preview pushes the header up by its own (square) height. Folded,
    // the header stays at that spot, so the node does not jump from the pointer.
    // `top`, not the margin: a negative margin would leave the node 0 px tall,
    // which React Flow treats as not measured yet.
    baseNode.style.top = collapsed && showPreview ? `-${baseNode.clientWidth}px` : ''
    if (collapsed) {
      baseNode.style.marginTop = '0px'
      mountedRef.current = false // the preview snaps into place when it returns
      return
    }
    const wrapper = previewWrapperRef.current
    if (!wrapper) return

    const runAnimation = (from: number, to: number) => {
      let start = 0
      const duration = 300
      // Direction comes from intent, not from the two heights: when the effect
      // re-runs on an already-open wrapper (React StrictMode re-runs effects on
      // mount in dev; any quick false→true flip before the collapse moves) the
      // expand goes from h to h, `to > from` read it as a collapse, and the
      // opacity faded to 0 — an open but invisible thumbnail.
      const expanding = showPreview

      const tick = (now: number) => {
        if (!start) start = now
        const t = Math.min((now - start) / duration, 1)
        const e = 1 - Math.pow(1 - t, 3) // ease-out cubic
        const val = from + (to - from) * e

        wrapper.style.maxHeight = val + 'px'
        wrapper.style.opacity = String(expanding ? e : 1 - e)
        baseNode.style.marginTop = -val + 'px'

        if (t < 1) animRef.current = requestAnimationFrame(tick)
      }
      animRef.current = requestAnimationFrame(tick)
    }

    if (showPreview) {
      // Expanding — wait for canvas to render if needed
      const waitAndExpand = () => {
        const h = wrapper.scrollHeight
        if (h > 0) {
          if (!mountedRef.current) {
            // First mount: snap
            mountedRef.current = true
            wrapper.style.maxHeight = h + 'px'
            wrapper.style.opacity = '1'
            baseNode.style.marginTop = -h + 'px'
          } else {
            runAnimation(parseFloat(wrapper.style.maxHeight) || 0, h)
          }
        } else {
          // Canvas not yet rendered — poll next frame
          animRef.current = requestAnimationFrame(waitAndExpand)
        }
      }
      waitAndExpand()
    } else {
      // Collapsing
      if (!mountedRef.current) {
        mountedRef.current = true
        wrapper.style.maxHeight = '0px'
        wrapper.style.opacity = '0'
        baseNode.style.marginTop = '0px'
      } else {
        const from = parseFloat(wrapper.style.maxHeight) || 0
        if (from > 0) {
          runAnimation(from, 0)
        }
      }
    }

    return () => cancelAnimationFrame(animRef.current)
  }, [showPreview, collapsed, animatedPreview])

  // React Flow measures the handles again only when the node changes SIZE, so
  // anything that moves a handle inside the same outline must ask for it, or the
  // wire keeps ending where the circle used to be. Two things do: folding, and
  // a param row changing form at the same 50 px height (slider, wired with a
  // known value, wired without one).
  const updateNodeInternals = useUpdateNodeInternals()
  const wiredLayout = edges.filter((e) => e.target === id).map((e) => {
    const source = allNodes.find((n) => n.id === e.source)
    const sourceWired = new Set(edges.filter((o) => o.target === e.source).map((o) => o.targetHandle ?? ''))
    return `${e.targetHandle}:${(source && resolveConstantSource(source, sourceWired)?.kind) ?? 'live'}`
  }).join()
  const foldedLayout = collapsed
    ? `${showPreview}|${edges.filter((e) => e.source === id || e.target === id).map((e) => e.id).join()}`
    : ''
  useEffect(() => { updateNodeInternals(id) }, [foldedLayout, wiredLayout, id, updateNodeInternals])

  if (!definition) {
    return (
      <div className={ds.shaderNode.errorState}>
        Unknown node: {nodeData.type}
      </div>
    )
  }

  const allParams = resolveParams(definition, currentValues)

  // Build sets of connected port IDs for this node
  const connectedInputs = new Set(
    edges.filter((e) => e.target === id).map((e) => e.targetHandle)
  )
  const connectedOutputs = new Set(
    edges.filter((e) => e.source === id).map((e) => e.sourceHandle)
  )

  /** The wire into `param`: who drives it, and the value when that is a plain constant. */
  const wiredInfo = (param: NodeParameter) => {
    const edge = edges.find((e) => e.target === id && e.targetHandle === param.id)
    const sourceNode = edge ? allNodes.find((n) => n.id === edge.source) : undefined
    if (!edge || !sourceNode) return null
    const label = nodeRegistry.get(sourceNode.data.type)?.label || sourceNode.data.type
    const sourceWired = new Set(
      edges.filter((e) => e.target === sourceNode.id).map((e) => e.targetHandle ?? ''),
    )
    const constant = resolveConstantSource(sourceNode, sourceWired)
    const matches = constant && ((param.type === 'color') === (constant.kind === 'color'))
    return { label, output: edge.sourceHandle ?? '', constant: matches ? constant : null }
  }

  /** The Wired Param Row for a wired param with a constant source; null when we cannot say. */
  const wiredRow = (param: NodeParameter, handle: React.ReactNode) => {
    const info = wiredInfo(param)
    if (!info?.constant) return null
    const value: WiredValue = { mode: 'constant', value: info.constant.value }
    return (
      <WiredParamRow
        key={param.id}
        label={param.label}
        kind={param.type === 'color' ? 'color' : 'float'}
        source={{ node: info.label, output: info.output }}
        value={value}
        range={[param.min ?? 0, param.max ?? 1]}
        formatValue={formatterFor(param)}
        handle={handle}
        className="nodrag"
      />
    )
  }

  // Resolve inputs: use dynamicInputs when available
  const resolvedInputs = definition.dynamicInputs
    ? definition.dynamicInputs(currentValues)
    : definition.inputs

  // SRT (framework transform) params render in the Transform section below.
  // NOT gated on `connectable`: non-connectable SRT params (e.g. the
  // `srt_translateSpace` enum) must render here too — the bodyParams pass
  // excludes everything `srt_`, so gating this on connectable dropped them from
  // BOTH lists and they rendered nowhere. `isParamVisible` still hides
  // `hidden:true` ones (gradient parks its SRT params that way).
  const srtParams = allParams.filter(
    (p) => p.id.startsWith('srt_') && isParamVisible(p, currentValues, allParams)
  )

  // Everything else renders inline in DECLARED ORDER, with a left handle on
  // connectable params (so all inputs are wireable). One ordered pass keeps
  // authoring order (e.g. Tile Mode before Cell Size) and lets each param pick
  // its own control — colors render as swatch pickers, not sliders.
  // color_constant's `color` param is excluded — its node body IS the inline
  // picker (rendered below), so it must not also appear as a generic row.
  // A node whose body component draws its own input handles also draws the
  // connectable params beside them, and any body draws the params marked
  // `drawnByBody`; the generic section keeps the rest.
  const portsByComponent = !!definition.portsRenderedByComponent
  const PortsBody = portsByComponent ? NODE_BODIES[definition.type] : undefined
  const bodyParams = allParams.filter(
    (p) =>
      !p.id.startsWith('srt_') &&
      isParamVisible(p, currentValues, allParams) &&
      !(definition.type === 'color_constant' && p.type === 'color') &&
      !(portsByComponent && p.connectable) &&
      !(p.drawnByBody && (portsByComponent || definition.component))
  )

  const connectableIds = new Set(
    allParams
      .filter((p) => p.connectable && isParamVisible(p, currentValues, allParams))
      .map((p) => p.id)
  )

  // Pure inputs: those NOT shadowed by a connectable param, and never an
  // internal port (wired only by multi-pass expansion).
  const pureInputs = resolvedInputs.filter((inp) => !connectableIds.has(inp.id) && !inp.internal)

  // The generic +/- row edits `inputCount`, so only a node that has it gets one.
  const hasDynamicInputs = allParams.some((p) => p.id === 'inputCount')

  // color_constant: resolve the `color` param as an RGBA tuple for the
  // inline picker below (pad legacy 3-tuple saves with a=1).
  // The picker keeps a stable value internally (its resync effect keys on the
  // numeric value, not this array's identity), so a fresh array here is fine.
  const colorConstantValue: Rgba | null = (() => {
    if (definition.type !== 'color_constant') return null
    const colorParamDef = allParams.find((p) => p.id === 'color')
    const raw = (currentValues.color as number[] | undefined) ?? (colorParamDef?.default as number[] | undefined) ?? [1, 0, 1, 1]
    return [raw[0] ?? 0, raw[1] ?? 0, raw[2] ?? 0, raw[3] ?? 1]
  })()

  // ONE STORAGE Offset Space: srt_translateX/Y always store the WORLD offset;
  // the GLOBAL coords-view switch (GizmoViewControl → settingsStore.gizmoView)
  // is a VIEW — in 'node' view the offset sliders display/edit the offset
  // along the node's rotated+scaled axes and convert back to world on write
  // (ir/srt.ts). Switching never changes the render. Raw world values are
  // shown when either offset param is wire-driven.
  const srtRotDeg = (currentValues.srt_rotate as number) ?? 0
  const srtSx = (currentValues.srt_scaleX as number) ?? (currentValues.srt_scale as number) ?? 1
  const srtSy = (currentValues.srt_scaleY as number) ?? (currentValues.srt_scale as number) ?? 1
  const offsetNodeView =
    gizmoView === 'node' &&
    // Framework-spatial only: hand-rolled SRT (reeded) stores NODE-frame
    // offsets already — converting them would double-apply the frame.
    !!definition?.spatial &&
    allParams.some((p) => p.id === 'srt_translateX' && !p.hidden) &&
    !connectedInputs.has('srt_translateX') && !connectedInputs.has('srt_translateY')
  const nodeViewOffsets = offsetNodeView
    ? worldOffsetToNode(
        (currentValues.srt_translateX as number) ?? 0,
        (currentValues.srt_translateY as number) ?? 0,
        srtRotDeg, srtSx, srtSy,
      )
    : null

  // Wired Transform params: while the section is collapsed their handles stay
  // mounted, gathered on the header's dot (see TransformSection). The source
  // label is the lookup the connected body rows use, plus the output port.
  const wiredSrt: TransformWire[] = srtParams
    .filter((p) => p.connectable && connectedInputs.has(p.id))
    .map((p) => {
      const edge = edges.find((e) => e.target === id && e.targetHandle === p.id)
      const sourceNode = edge ? allNodes.find((n) => n.id === edge.source) : undefined
      const sourceLabel = sourceNode
        ? nodeRegistry.get(sourceNode.data.type)?.label || sourceNode.data.type
        : edge?.source ?? ''
      return {
        id: p.id,
        label: p.label,
        source: edge?.sourceHandle ? `${sourceLabel}.${edge.sourceHandle}` : sourceLabel,
        color: getPortColor(p.type),
      }
    })

  /** Folded node: one entry per wired port on this side, with what is at the other end. */
  const foldedWires = (side: 'in' | 'out'): CollapsedWire[] => {
    const wires = new Map<string, CollapsedWire>()
    for (const e of edges) {
      const own = side === 'in' ? e.targetHandle : e.sourceHandle
      if ((side === 'in' ? e.target : e.source) !== id || !own) continue
      const other = allNodes.find((n) => n.id === (side === 'in' ? e.source : e.target))
      const otherPort = side === 'in' ? e.sourceHandle : e.targetHandle
      const end = `${(other && nodeRegistry.get(other.data.type)?.label) ?? ''}.${otherPort ?? ''}`
      const known = wires.get(own)
      if (known) { known.ends.push(end); continue }
      const port = side === 'in'
        ? resolvedInputs.find((p) => p.id === own) ?? allParams.find((p) => p.id === own)
        : definition.outputs.find((p) => p.id === own)
      wires.set(own, { id: own, label: port?.label ?? own, ends: [end], color: getPortColor(port?.type ?? 'default') })
    }
    return [...wires.values()]
  }

  return (
    <BaseNode ref={baseNodeRef} data-collapsed={collapsed || undefined} className={cn('min-w-node', nodeErrors.length > 0 && 'ring-2 ring-error')}>
      {/* A duplicate-name warning is the header's first item: its 24 px slot sits flush (pl-xs).
          group/title: hovering anywhere on the header reveals the rename pencil. */}
      <BaseNodeHeader
        ref={headerRef}
        className={cn('group/title', duplicateName && 'pl-xs!', collapsed && ds.nodeCard.headerCollapsed, wireOverHeader && ds.nodeCard.headerDropTarget)}
      >
        <NodeTitle
          title={definition.label}
          customName={nodeData.label}
          duplicate={duplicateName}
          onRename={onRename}
        />
        {nodeErrors.length > 0 && (
          <span
            className="text-error text-param shrink-0"
            title={nodeErrors.map((e) => e.message).join('\n')}
          >
            ⚠︎
          </span>
        )}
        <Tooltip content={{ message: collapsed ? 'Expand' : 'Collapse' }} align="end">
          <IconButton
            icon="chevronDown"
            data-slot="node-collapse"
            aria-label={collapsed ? 'Expand node' : 'Collapse node'}
            aria-expanded={!collapsed}
            className={cn(ds.nodeTitle.collapse, 'nodrag')}
            iconClassName={cn('transition-transform motion-reduce:transition-none', collapsed && ds.sectionHeader.chevronCollapsed)}
            onClick={() => setCollapsed(!collapsed)}
            onDoubleClick={(e) => e.stopPropagation()}
          />
        </Tooltip>
      </BaseNodeHeader>
      {collapsed ? (
        <CollapsedNodeWires inputs={foldedWires('in')} outputs={foldedWires('out')} onOpen={() => setCollapsed(false)} />
      ) : (<>
      {/* Preview: conditional nodes get animated wrapper, others render directly */}
      {!definition.hidePreview && (definition.conditionalPreview ? (
        <div
          ref={previewWrapperRef}
          className="overflow-hidden"
        >
          <NodePreview nodeId={id} />
        </div>
      ) : <NodePreview nodeId={id} />)}

      <BaseNodeContent>
        {/* Output handles (above inputs) */}
        {definition.outputs.map((output) => (
          <LabeledHandle
            key={output.id}
            type="source"
            position={Position.Right}
            id={output.id}
            title={output.label}
            handleColor={getPortColor(output.type)}
            connected={connectedOutputs.has(output.id)}
          />
        ))}

        {/* Ports drawn by the node's own body component, in place of the
            generic input rows — and above the parameter section below. */}
        {PortsBody && (
          <div className="w-full nodrag">
            <ErrorBoundary label={definition.type} fallback={<div className="text-fg-subtle text-xs px-2 py-1">⚠ display unavailable</div>}>
              <PortsBody nodeId={id} data={currentValues} />
            </ErrorBoundary>
          </div>
        )}

        {/* Pure input handles */}
        {!portsByComponent && pureInputs.map((input) => (
          <LabeledHandle
            key={input.id}
            type="target"
            position={Position.Left}
            id={input.id}
            title={input.label}
            handleColor={getPortColor(input.type)}
            connected={connectedInputs.has(input.id)}
          />
        ))}

        {/* Body params in DECLARED ORDER. Connectable → left handle (all inputs
            wireable); control by type: color = swatch picker, enum = dropdown,
            bool = checkbox, float/other = slider. nodrag so React Flow
            doesn't eat the first pointerdown on Radix triggers / pickers. */}
        {bodyParams.length > 0 && (
          <div className={cn(ds.shaderNode.paramDivider, "mt-xs pt-md flex flex-col gap-md nodrag")}>
            {bodyParams.map((param) => {
              const connectable = !!param.connectable
              const isConnected = connectable && connectedInputs.has(param.id)

              const displayValue = (currentValues[param.id] as number) ?? (param.default as number)
              const sourceLabel = isConnected ? (wiredInfo(param)?.label ?? '') : ''

              if (isConnected) {
                const row = wiredRow(param, (
                  <BaseHandle
                    type="target"
                    position={Position.Left}
                    id={param.id}
                    handleColor={getPortColor(param.type)}
                    connected
                    className="top-[16px]!"
                  />
                ))
                if (row) return row
              }

              let control
              if (isConnected) {
                control = (
                  <div className={cn(ds.nodeParameters.connectedHeader, "py-2xs")}>
                    <span className={ds.shaderNode.connectedLabel}>{param.label}</span>
                    <span className={ds.shaderNode.connectedSource}>{'← ' + sourceLabel}</span>
                  </div>
                )
              } else if (param.type === 'color') {
                const raw = (currentValues[param.id] as number[] | undefined) ?? (param.default as number[] | undefined) ?? [0, 0, 0, 1]
                const rgba: Rgba = [raw[0] ?? 0, raw[1] ?? 0, raw[2] ?? 0, raw[3] ?? 1]
                control = (
                  <RgbaColorPicker
                    label={param.label}
                    mode="popover"
                    value={rgba}
                    onChange={(v) => handleParamChange(param.id, v)}
                  />
                )
              } else if (param.type === 'enum' && param.options) {
                control = param.control === 'anchor-grid' ? (
                  <AnchorGrid param={param} value={(currentValues[param.id] as string) ?? (param.default as string)} onChange={(v) => nodeData.type === 'fragment_output' && param.id === 'anchor' ? setOutputAnchor(id, v) : handleParamChange(param.id, v)} />
                ) : param.control === 'segmented' ? (
                  <SegmentedControl param={param} value={(currentValues[param.id] as string) ?? (param.default as string)} onChange={(v) => handleParamChange(param.id, v)} />
                ) : (
                  <EnumSelect param={param} value={(currentValues[param.id] as string) ?? (param.default as string)} onChange={(v) => handleParamChange(param.id, v)} onPreview={(v) => handleParamPreview(param.id, v)} />
                )
              } else if (param.type === 'bool') {
                control = (
                  <BoolCheckbox param={param} value={(currentValues[param.id] as boolean) ?? (param.default as boolean)} onChange={(v) => handleParamChange(param.id, v)} />
                )
              } else {
                control = (
                  <FloatSlider param={param} value={displayValue} onChange={(value) => handleParamChange(param.id, value)} disabled={isConnected} />
                )
              }

              // Slider rows (and their "← source" form) take Figma's fixed 50 px
              // Connectable Param Row; a warning under the slider may grow it.
              const sliderRow = param.type !== 'color' && param.type !== 'enum' && param.type !== 'bool'
              const warning = param.warnAbove != null && !isConnected && displayValue > param.warnAbove
              return (
                <div key={param.id} className={sliderRow ? cn(ds.connectableParamRow.sliderRow, warning && 'h-auto min-h-[50px]') : ds.connectableParamRow.root}>
                  {connectable && (
                    <BaseHandle
                      type="target"
                      position={Position.Left}
                      id={param.id}
                      handleColor={getPortColor(param.type)}
                      connected={isConnected}
                      className={isConnected ? "top-1/2!" : sliderRow && !warning ? "top-[16px]!" : "top-[10px]!"}
                    />
                  )}
                  {/* auto-height frame: holds any control (dropdown, anchor grid, colour)
                      plus the warning line under a slider */}
                  <div className="flex flex-col pl-handle-offset pr-handle-offset gap-xs flex-1 min-w-0">
                    {control}
                    {/* Warning stacks BELOW the control. As a flex-row sibling of the
                        slider it stole horizontal space and squished it below full width.
                        w-0 min-w-full: the hint wraps at the node's width instead of setting it
                        (a long line widened the node, and only while the warning showed). */}
                    {warning && (
                      <span className={cn(ds.shaderNode.warnText, "pb-2xs w-0 min-w-full")}>
                        High value — may impact performance
                        {param.warnHint && (
                          <>
                            <br />
                            {param.warnHint}
                          </>
                        )}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* +/- buttons, under the values they add and remove */}
        {hasDynamicInputs && (
          <div className={ds.shaderNode.dynamicInputRow}>
            <IconButton
              icon="minus"
              onClick={handleRemoveInput}
              disabled={inputCount <= 2}
              className={inputCount <= 2
                ? ds.button.solidDisabled
                : ds.button.solid}
            />
            <span className={ds.shaderNode.dynamicInputCount}>
              {inputCount}
            </span>
            <IconButton
              icon="plus"
              onClick={handleAddInput}
              disabled={inputCount >= maxInputCount}
              className={inputCount >= maxInputCount
                ? ds.button.solidDisabled
                : ds.button.solid}
            />
          </div>
        )}

        {/* Framework SRT transform params */}
        {srtParams.length > 0 && (
          <div className={cn(ds.shaderNode.paramDivider, "mt-xs pt-xs")}>
            <TransformSection nodeId={id} open={transformOpen} onToggle={setTransformOpen} wired={wiredSrt}>
            {srtParams.map((param) => {
              const connectable = !!param.connectable
              const isConnected = connectable && connectedInputs.has(param.id)
              const displayValue = (currentValues[param.id] as number) ?? (param.default as number)
              // Control by type — mirrors bodyParams. Non-slider controls
              // (enum dropdown) get the auto-height frame; the fixed-height
              // innerFrame is tuned for sliders and clips a dropdown.
              const isSlider = param.type !== 'enum' && param.type !== 'bool'
              if (isConnected) {
                const row = wiredRow(param, (
                  <BaseHandle
                    type="target"
                    position={Position.Left}
                    id={param.id}
                    handleColor={getPortColor(param.type)}
                    connected
                    className="top-[16px]!"
                  />
                ))
                if (row) return row
              }
              let control
              if (param.type === 'enum' && param.options) {
                control = param.control === 'segmented' ? (
                  <SegmentedControl param={param} value={(currentValues[param.id] as string) ?? (param.default as string)} onChange={(v) => handleParamChange(param.id, v)} />
                ) : (
                  <EnumSelect param={param} value={(currentValues[param.id] as string) ?? (param.default as string)} onChange={(v) => handleParamChange(param.id, v)} onPreview={(v) => handleParamPreview(param.id, v)} />
                )
              } else if (param.type === 'bool') {
                control = (
                  <BoolCheckbox param={param} value={(currentValues[param.id] as boolean) ?? (param.default as boolean)} onChange={(v) => handleParamChange(param.id, v)} />
                )
              } else if (nodeViewOffsets && (param.id === 'srt_translateX' || param.id === 'srt_translateY')) {
                // Node view: this slider shows/edits the offset along the
                // node's axes; one drag rewrites BOTH world params (one write —
                // see handleParamsChange).
                const isX = param.id === 'srt_translateX'
                control = (
                  <FloatSlider
                    param={param}
                    value={isX ? nodeViewOffsets.tx : nodeViewOffsets.ty}
                    onChange={(value) => {
                      const w = nodeOffsetToWorld(
                        isX ? value : nodeViewOffsets.tx,
                        isX ? nodeViewOffsets.ty : value,
                        srtRotDeg, srtSx, srtSy,
                      )
                      handleParamsChange({ srt_translateX: w.tx, srt_translateY: w.ty })
                    }}
                    disabled={isConnected}
                  />
                )
              } else {
                control = (
                  <FloatSlider param={param} value={displayValue} onChange={(value) => handleParamChange(param.id, value)} disabled={isConnected} />
                )
              }
              return (
                <div key={param.id} className={cn(isSlider ? ds.connectableParamRow.sliderRow : ds.connectableParamRow.root, "nodrag")}>
                  {connectable && (
                    <BaseHandle
                      type="target"
                      position={Position.Left}
                      id={param.id}
                      handleColor={getPortColor(param.type)}
                      connected={isConnected}
                      className={isSlider ? "top-[16px]!" : undefined}
                    />
                  )}
                  <div className={isSlider ? ds.connectableParamRow.innerFrame : "flex flex-col pl-handle-offset pr-handle-offset gap-xs flex-1 min-w-0"}>
                    {control}
                  </div>
                </div>
              )
            })}
            </TransformSection>
          </div>
        )}

        {/* Custom component (if provided) */}
        {definition.component && (
          <div className={cn(
            // A body component that draws nothing right now takes no room.
            "w-full empty:hidden",
            !definition.hidePreview && "mt-xs pt-md",
            !definition.hidePreview && bodyParams.length === 0 && ds.shaderNode.paramDivider,
          )}>
            <ErrorBoundary label={definition.type} fallback={<div className="text-fg-subtle text-xs px-2 py-1">⚠ display unavailable</div>}>
              <definition.component nodeId={id} data={currentValues} />
            </ErrorBoundary>
          </div>
        )}

        {/* Color node: the node body IS the inline picker (no swatch/popover) —
            the `color` param is excluded from regularParams above so it isn't
            also rendered as a generic NodeParameters row. */}
        {definition.type === 'color_constant' && colorConstantValue && (
          <div className={cn("w-full mt-xs pt-md", ds.shaderNode.paramDivider)}>
            <RgbaColorPicker
              mode="inline"
              value={colorConstantValue}
              onChange={(rgba) => handleParamChange('color', rgba)}
            />
          </div>
        )}

      </BaseNodeContent>
      </>)}
    </BaseNode>
  )
})

ShaderNode.displayName = 'ShaderNode'
