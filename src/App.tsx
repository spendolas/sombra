import { useState, useEffect, useRef, useCallback } from 'react'
import { ReactFlowProvider } from '@xyflow/react'
import type { Connection } from '@xyflow/react'
import type { ShaderRenderer, PreviewRenderer, QualityTier } from './renderer/types'
import { createShaderRenderer, createPreviewRenderer, isWebGL2Forced } from './renderer/create-renderer'
import { uploadImageWhenReady } from './renderer/upload-image'
import type { RenderPlan, RenderPass } from './compiler/glsl-generator'
import { PreviewScheduler } from './renderer/preview-scheduler'
import { useLiveCompiler } from './compiler'
import { setPreviewCanvasSize } from './utils/preview-canvas-size'
import { isTextEntry } from './utils/text-entry'
import { pointerHeld } from './stores/edit-history'
import { useGraphStore } from './stores/graphStore'
import { useSettingsStore } from './stores/settingsStore'
import { useCompilerStore } from './stores/compilerStore'
import { usePreviewStore } from './stores/previewStore'
import { useRendererStore } from './stores/rendererStore'
import { effectiveBackground } from './utils/preview-background'
import { createDefaultGraph } from './utils/test-graph'
import { nodeRegistry } from './nodes/registry'
import { ShaderNode } from './components/ShaderNode'
import { anchorToVec2 } from './nodes/output/fragment-output'
import { setCaptureThumbnailImpl } from './dev-bridge'

// Module-level constant — prevents React Flow from remounting all nodes on re-render
const NODE_TYPES = { shaderNode: ShaderNode } as const
import { FlowCanvas } from './components/FlowCanvas'
import { PreviewPanel } from './components/PreviewPanel'
import { FloatingPreview } from './components/FloatingPreview'
import { FullWindowOverlay } from './components/FullWindowOverlay'
import { PreviewGizmoOverlay } from './components/PreviewGizmoOverlay'
import { SrtGizmoOverlay } from './components/SrtGizmoOverlay'
import { CommandPalette } from './components/CommandPalette'
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from '@/components/ui/resizable'
import { PerfView } from '@/components/perf/PerfView'
import { isPerfViewEnabled } from '@/perf/perf-enabled'

// Read once at module eval — the `?perf=1` param never changes within a session,
// so the render branch below is constant and FlowCanvas never remounts mid-session.
const PERF_ON = isPerfViewEnabled()

/** Apply a compile result to a renderer (shared by handleCompile + pending replay). */
function applyCompileResult(
  r: ShaderRenderer,
  result: {
    success: boolean
    fragmentShader: string
    userUniforms?: Array<{ name: string; value: number | number[] }>
    isTimeLiveAtOutput?: boolean
    qualityTier?: string
    passes?: RenderPass[]
    wgsl?: RenderPlan['wgsl']
    /** Mirrors RenderPlan.slotCount (glsl-generator.ts) — the WebGL2 renderer
     *  caps on this, not on pass count. */
    slotCount?: number
  },
) {
  const plan: RenderPlan = {
    success: true,
    passes: result.passes || [{
      index: 0,
      fragmentShader: result.fragmentShader,
      vertexShader: '',
      userUniforms: (result.userUniforms ?? []) as RenderPlan['userUniforms'],
      inputTextures: {},
      isTimeLive: result.isTimeLiveAtOutput ?? false,
    }],
    errors: [],
    isTimeLiveAtOutput: result.isTimeLiveAtOutput ?? false,
    qualityTier: result.qualityTier ?? 'adaptive',
    vertexShader: '',
    fragmentShader: result.fragmentShader,
    userUniforms: (result.userUniforms ?? []) as RenderPlan['userUniforms'],
    wgsl: result.wgsl,
    slotCount: result.slotCount,
  }

  const updateResult = r.updateRenderPlan(plan)
  if (!updateResult.success) {
    console.error('[Sombra] Renderer rejected render plan:', updateResult.error)
    // Surface it — otherwise the canvas just silently keeps the old shader
    useCompilerStore.getState().setErrors([
      {
        message: `Renderer rejected shader: ${updateResult.error ?? 'unknown error'}`,
        severity: 'error' as const,
      },
    ])
    return
  }
  if (result.userUniforms?.length) {
    r.updateUniforms(result.userUniforms.map(u => ({ name: u.name, value: u.value })))
  }
  const isAnimated = result.isTimeLiveAtOutput ?? false
  r.setAnimated(isAnimated)
  if (isAnimated) {
    const timeNode = useGraphStore.getState().nodes.find(n => n.data.type === 'time')
    const speed = (timeNode?.data.params?.speed as number) ?? 1.0
    r.setAnimationSpeed(speed)
  }
  r.setQualityTier((result.qualityTier ?? 'adaptive') as QualityTier)
  const outputNode = useGraphStore.getState().nodes.find(n => n.data.type === 'fragment_output')
  r.setAnchor(anchorToVec2((outputNode?.data.params?.anchor as string) ?? 'center'))
  r.notifyChange()
  if (!isAnimated) {
    r.requestRender()
  }
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<ShaderRenderer | null>(null)

  // The live main renderer, exposed to React so the dev-only Perf HUD (?perf=1)
  // can profile the EDITOR'S ACTUAL on-screen render (no shadow canvas/device).
  // Null until the async factory resolves; the HUD shows "waiting" until then.
  // Untouched by the no-flag prod path beyond one extra render when it resolves.
  const [mainRenderer, setMainRenderer] = useState<ShaderRenderer | null>(null)

  // Keep the live preview-canvas CSS size available to graphStore.setOutputAnchor
  // (it compensates pinned gradients atomically with the anchor change).
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const update = () => {
      const r = canvas.getBoundingClientRect()
      setPreviewCanvasSize(r.width, r.height)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(canvas)
    return () => ro.disconnect()
  }, [])

  // Buffer for compile results that arrive before the renderer is ready.
  // The Worker compile may complete while the async factory is still resolving.
  // We store the result and replay it once the renderer is available.
  const pendingCompileRef = useRef<{
    success: boolean
    fragmentShader: string
    userUniforms?: Array<{ name: string; value: number | number[] }>
    isTimeLiveAtOutput?: boolean
    qualityTier?: string
    passes?: RenderPass[]
  } | null>(null)

  // Last successful compile result — replayed onto a fresh device after
  // GPU device/context loss (all GPU-side state is gone at that point).
  const lastCompileResultRef = useRef<typeof pendingCompileRef.current>(null)

  // Bumped on device loss: the preview renderer + scheduler share the main
  // renderer's GPUDevice, so they must be rebuilt on the replacement device.
  const [previewEpoch, setPreviewEpoch] = useState(0)
  // Bumped when the main renderer finishes its async init, so the image-texture
  // sync effect runs against it even if `nodes` settled long before.
  const [rendererEpoch, setRendererEpoch] = useState(0)

  // Target refs for canvas reparenting
  const dockTargetRef = useRef<HTMLDivElement>(null)
  const floatTargetRef = useRef<HTMLDivElement>(null)
  const fullTargetRef = useRef<HTMLDivElement>(null)

  // Preview mode state
  const previewMode = useSettingsStore((s) => s.previewMode)
  const previousPreviewMode = useSettingsStore((s) => s.previousPreviewMode)
  const splitDirection = useSettingsStore((s) => s.splitDirection)
  const setPreviewMode = useSettingsStore((s) => s.setPreviewMode)
  const splitPct = useSettingsStore((s) => splitDirection === 'vertical' ? s.verticalSplitPct : s.horizontalSplitPct)
  const setSplitPct = useSettingsStore((s) => s.setSplitPct)
  const splitSwapped = useSettingsStore((s) => splitDirection === 'vertical' ? s.verticalSplitSwapped : s.horizontalSplitSwapped)
  const previewBackground = useSettingsStore((s) => s.previewBackground)

  // Push preview-background changes to the renderer: checker/solid → opaque
  // canvas painting the bg in; see-through → transparent canvas. No-op on WebGL2.
  // See-through only applies in floating; elsewhere it renders as checker.
  useEffect(() => {
    rendererRef.current?.setBackgroundComposite?.(effectiveBackground(previewBackground, previewMode))
  }, [previewBackground, previewMode])

  // Command palette state (ephemeral UI — not persisted)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const mousePositionRef = useRef({ x: 0, y: 0 })
  const [paletteMousePos, setPaletteMousePos] = useState({ x: 0, y: 0 })

  // React Flow integration
  const nodes = useGraphStore((state) => state.nodes)
  const edges = useGraphStore((state) => state.edges)
  const onNodesChange = useGraphStore((state) => state.onNodesChange)
  const onEdgesChange = useGraphStore((state) => state.onEdgesChange)
  const addNode = useGraphStore((state) => state.addNode)
  const replaceEdge = useGraphStore((state) => state.replaceEdge)
  const setNodes = useGraphStore((state) => state.setNodes)
  const setEdges = useGraphStore((state) => state.setEdges)

  // Handle new connections between nodes
  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return
      if (!connection.sourceHandle || !connection.targetHandle) return

      // Resolve source port type for edge coloring
      const sourceNode = nodes.find((n) => n.id === connection.source)
      let sourcePortType: string | undefined
      if (sourceNode) {
        const def = nodeRegistry.get(sourceNode.data.type)
        const port = def?.outputs.find((p) => p.id === connection.sourceHandle)
        sourcePortType = port?.type
      }

      const newEdge = {
        id: `${connection.source}-${connection.sourceHandle}-${connection.target}-${connection.targetHandle}`,
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle,
        targetHandle: connection.targetHandle,
        type: 'typed',
        data: {
          sourcePort: connection.sourceHandle,
          targetPort: connection.targetHandle,
          sourcePortType,
        },
      }

      // Single wire per input: this also drops the wire that was there, in one undo step.
      replaceEdge(null, newEdge)
    },
    [nodes, replaceEdge]
  )

  const nodeTypes = NODE_TYPES

  const captureThumbnail = useCallback(async (): Promise<string | null> => {
    // Grab the live main-canvas preview directly — the canvas IS the shader the
    // user sees. This is synchronous and rAF-free, unlike the earlier
    // preview-re-render loop which stalled in a backgrounded tab (rAF throttled)
    // and depended on the preview renderer + a fresh compile being ready.
    return rendererRef.current?.captureThumbnail() ?? null
  }, [])

  // Load default graph only when no persisted graph exists
  useEffect(() => {
    if (nodes.length === 0) {
      const testGraph = createDefaultGraph()
      setNodes(testGraph.nodes)
      setEdges(testGraph.edges)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only run on mount
  }, [])

  // Initialize shader renderer (WebGPU preferred, WebGL2 fallback)
  useEffect(() => {
    if (!canvasRef.current) return
    let disposed = false
    let renderer: ShaderRenderer | null = null

    // Under ?perf=1 only, enable per-pass GPU timestamp-query on the editor's OWN
    // renderer so the Perf HUD reads real on-screen per-pass costs. No flag = no
    // opts = byte-identical to prod. WebGL2 fallback ignores enableTimestamps.
    createShaderRenderer(canvasRef.current, undefined, PERF_ON ? { enableTimestamps: true } : undefined).then((r) => {
      if (disposed) { r.dispose(); return }
      renderer = r
      rendererRef.current = r
      setMainRenderer(r)

      // Record AMD (WebGPU only) so the editor can warn before see-through, the
      // one mode that keeps a transparent canvas (which flickers on AMD/Metal).
      useRendererStore.getState().setIsAmd(
        r.backend === 'webgpu' && (r as unknown as { isAmd?: boolean }).isAmd === true,
      )

      // Seed the background composite: checker/solid paint into the (opaque)
      // canvas; see-through keeps it transparent. No-op on WebGL2 fallback.
      r.setBackgroundComposite?.(effectiveBackground(
        useSettingsStore.getState().previewBackground,
        useSettingsStore.getState().previewMode,
      ))

      // Host the master output's alpha-presence in compilerStore (runtime signal).
      // WebGPU probes it post-compile / on settled uniform changes; WebGL2 has no
      // probe so it stays true (switcher shown). The background switcher hides when
      // the output is fully opaque (checker/solid/see-through would be no-ops).
      r.onOutputAlpha?.((hasAlpha) => useCompilerStore.getState().setOutputHasAlpha(hasAlpha))

      // Expose the renderer on the dev bridge (`.backend` plus full instance
      // for automation — e.g. exercising device-loss recovery)
      const sombra = (window as unknown as Record<string, unknown>).__sombra as Record<string, unknown> | undefined
      if (sombra) sombra.renderer = r
      setCaptureThumbnailImpl(captureThumbnail)

      // Recovery: fires after the renderer rebuilt itself on a fresh
      // device/context — replay the plan, re-upload images, rebuild previews.
      r.onDeviceLost(() => {
        const last = lastCompileResultRef.current
        if (last) applyCompileResult(r, last)
        for (const node of useGraphStore.getState().nodes) {
          if (node.data.type !== 'image') continue
          const imageData = node.data.params?.imageData as string | undefined
          if (!imageData) continue
          const samplerName = `u_${node.id.replace(/-/g, '_')}_image`
          const img = new Image()
          img.onload = () => rendererRef.current?.uploadImageTexture(samplerName, img)
          img.src = imageData
        }
        setPreviewEpoch((e) => e + 1)
      })

      // Replay any compile result that arrived while the factory was resolving.
      if (pendingCompileRef.current) {
        applyCompileResult(r, pendingCompileRef.current)
        pendingCompileRef.current = null
      }

      setRendererEpoch((e) => e + 1)
      r.startAnimation()
    })

    return () => {
      disposed = true
      renderer?.dispose()
      rendererRef.current = null
      setMainRenderer(null)
      setCaptureThumbnailImpl(null)
    }
  }, [captureThumbnail])

  // Initialize preview scheduler for per-node thumbnails
  // Waits for the main renderer so we can share its GPUDevice when available.
  const schedulerRef = useRef<PreviewScheduler | null>(null)
  const previewRendererRef = useRef<PreviewRenderer | null>(null)
  useEffect(() => {
    let disposed = false
    let scheduler: PreviewScheduler | null = null
    let previewRenderer: PreviewRenderer | null = null

    // Poll for the main renderer (it initializes asynchronously in a sibling effect).
    // Once available, create the preview renderer sharing its device.
    const tryInit = () => {
      if (disposed) return
      const mainRenderer = rendererRef.current
      if (!mainRenderer) {
        requestAnimationFrame(tryInit)
        return
      }
      createPreviewRenderer(mainRenderer).then((pr) => {
        if (disposed) { pr.dispose(); return }
        previewRenderer = pr
        scheduler = new PreviewScheduler(pr)
        schedulerRef.current = scheduler
        previewRendererRef.current = pr
        scheduler.start()
        // Feed the current graph state so previews render on initial load
        const { nodes: currentNodes, edges: currentEdges } = useGraphStore.getState()
        scheduler.onGraphChange(currentNodes, currentEdges)
        // WebGL preview: seed image textures already in the graph — the image
        // sync effect may have run before this renderer existed
        if (previewRenderer.uploadImageTexture) {
          for (const n of currentNodes) {
            if (n.data.type !== 'image') continue
            const imageData = n.data.params?.imageData as string | undefined
            if (!imageData) continue
            const samplerName = `u_${n.id.replace(/-/g, '_')}_image`
            const nodeId = n.id
            const img = new Image()
            img.onload = () => {
              previewRendererRef.current?.uploadImageTexture?.(samplerName, img)
              schedulerRef.current?.invalidateNode(nodeId)
            }
            img.src = imageData
          }
        }
      })
    }
    tryInit()

    return () => {
      disposed = true
      scheduler?.destroy()
      previewRenderer?.dispose()
      schedulerRef.current = null
      previewRendererRef.current = null
    }
    // previewEpoch bump = device loss: rebuild on the replacement GPUDevice
  }, [previewEpoch])

  // Feed graph changes to the preview scheduler
  useEffect(() => {
    schedulerRef.current?.onGraphChange(nodes, edges)
  }, [nodes, edges])

  // Sync main canvas resolution to the preview renderer AND previewStore —
  // the store is the single source of truth for live u_resolution consumers
  // (e.g. ImageUploader overlay math); the ResizeObserver follows the canvas
  // element across preview-mode reparenting automatically.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const w = Math.floor(width * dpr)
        const h = Math.floor(height * dpr)
        schedulerRef.current?.setMainResolution(w, h)
        usePreviewStore.getState().setMainCanvasSize(w, h)
      }
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])

  // Feed the preview pointer to the Mouse node (u_mouse*). Listens on window and measures
  // against the canvas rect, so the preview's gizmo overlay cannot swallow it. A scene with no
  // Mouse node makes setPointer a no-op (it returns false before storing or requesting a frame).
  useEffect(() => {
    let last: { x: number; y: number; t: number } | null = null
    let idle = 0
    const send = (x: number, y: number, vx: number, vy: number, active: boolean) =>
      rendererRef.current?.setPointer?.({ x, y, vx, vy, active })
    const onMove = (e: PointerEvent) => {
      const canvas = canvasRef.current
      if (!canvas || !rendererRef.current?.setPointer) return
      const r = canvas.getBoundingClientRect()
      const inside = r.width > 0 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
      if (!inside) { if (last) { last = null; send(0.5, 0.5, 0, 0, false) } return }
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height
      const t = performance.now()
      const dt = last ? Math.max(1, t - last.t) / 1000 : 0
      send(x, y, last ? (x - last.x) / dt : 0, last ? (y - last.y) / dt : 0, true)
      last = { x, y, t }
      clearTimeout(idle)
      idle = window.setTimeout(() => send(x, y, 0, 0, true), 80)   // stopped: velocity back to 0
    }
    window.addEventListener('pointermove', onMove)
    return () => { window.removeEventListener('pointermove', onMove); clearTimeout(idle) }
  }, [])

  // Reparent canvas into the active target container
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const targetMap = {
      docked: dockTargetRef.current,
      floating: floatTargetRef.current,
      fullwindow: fullTargetRef.current,
    }
    const target = targetMap[previewMode]
    if (target && canvas.parentElement !== target) {
      target.appendChild(canvas)
    }
  }, [previewMode, splitDirection])

  // Undo/redo keybindings (Cmd+Z / Cmd+Shift+Z, and Ctrl+Y)
  const undo = useGraphStore((state) => state.undo)
  const redo = useGraphStore((state) => state.redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Match physical key position (e.code), not the produced character (e.key),
      // so the shortcut fires on any keyboard layout (e.g. Cyrillic, AZERTY).
      // e.code is also shift/case-independent, so redo (Shift+Z) needs no extra care.
      const ctrlY = e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyY'
      if (e.altKey || !(ctrlY || ((e.metaKey || e.ctrlKey) && e.code === 'KeyZ'))) return
      // Don't hijack native text undo while typing in a field
      if (isTextEntry(e.target)) return
      e.preventDefault()
      // Mid-drag the drag still owns the value and would write it straight back.
      if (pointerHeld()) return
      if (ctrlY || e.shiftKey) redo()
      else undo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [undo, redo])

  // Track mouse position for command palette node placement
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      mousePositionRef.current = { x: e.clientX, y: e.clientY }
    }
    window.addEventListener('mousemove', onMouseMove)
    return () => window.removeEventListener('mousemove', onMouseMove)
  }, [])

  // Cmd+K / Cmd+/ opens command palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Physical key position (e.code) so it works on any keyboard layout
      if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyK' || e.code === 'Slash')) {
        // Don't trigger when typing in inputs
        const tag = (e.target as HTMLElement)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
        e.preventDefault()
        setCommandPaletteOpen((prev) => {
          if (!prev) setPaletteMousePos({ ...mousePositionRef.current })
          return !prev
        })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // F toggles fullwindow, Esc exits fullwindow
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Don't trigger when typing in inputs
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return

      // Physical key position (e.code) so it works on any keyboard layout
      if (e.code === 'KeyF') {
        if (previewMode === 'fullwindow') {
          setPreviewMode(previousPreviewMode === 'fullwindow' ? 'docked' : previousPreviewMode)
        } else {
          setPreviewMode('fullwindow')
        }
      } else if (e.key === 'Escape' && previewMode === 'fullwindow') {
        setPreviewMode(previousPreviewMode === 'fullwindow' ? 'docked' : previousPreviewMode)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [previewMode, previousPreviewMode, setPreviewMode])

  // Live compiler - updates shader when graph changes
  const handleCompile = useCallback(
    (result: {
      success: boolean
      fragmentShader: string
      userUniforms?: Array<{ name: string; value: number | number[] }>
      isTimeLiveAtOutput?: boolean
      qualityTier?: string
      passes?: RenderPass[]
      wgsl?: RenderPlan['wgsl']
      slotCount?: number
    }) => {
      if (result.success) {
        // Store shaders for debug/export (GLSL always, WGSL when IR succeeds)
        const cs = useCompilerStore.getState()
        const wgslPasses = result.wgsl?.passes
        cs.setShaders('', result.fragmentShader, wgslPasses?.[wgslPasses.length - 1]?.shaderCode)
        cs.markCompileSuccess()
      }

      if (result.success) {
        lastCompileResultRef.current = result
      }

      if (result.success && rendererRef.current) {
        applyCompileResult(rendererRef.current, result)
      } else if (result.success) {
        // Renderer not ready yet — buffer the result for replay after factory resolves.
        // This is the normal case on initial load: the Worker compile finishes
        // before the async renderer factory has resolved.
        pendingCompileRef.current = result
      } else {
        // Compilation failed — clear canvas to black so stale shader doesn't bleed through
        rendererRef.current?.clear()
      }
    },
    []
  )

  const handleUniformUpdate = useCallback(
    (uniforms: Array<{ name: string; value: number | number[] }>) => {
      if (rendererRef.current) {
        rendererRef.current.updateUniforms(uniforms)
        rendererRef.current.notifyChange()
        const timeNode = useGraphStore.getState().nodes.find(n => n.data.type === 'time')
        if (timeNode) {
          const speed = (timeNode.data.params?.speed as number) ?? 1.0
          rendererRef.current.setAnimationSpeed(speed)
        }
      }
    },
    []
  )

  const handleRendererUpdate = useCallback(
    (update: { qualityTier: string; anchor: string }) => {
      rendererRef.current?.setQualityTier(update.qualityTier as QualityTier)
      rendererRef.current?.setAnchor(anchorToVec2(update.anchor))
    },
    []
  )

  // Enable IR→WGSL compilation when WebGPU is available (and not forced off —
  // otherwise a spurious IR failure would banner-error a working WebGL render)
  const useIR = typeof navigator !== 'undefined' && !!navigator.gpu && !isWebGL2Forced()
  useLiveCompiler(handleCompile, handleUniformUpdate, handleRendererUpdate, useIR)

  // Sync image node textures to the main renderer
  const prevImageSamplersRef = useRef<Map<string, string>>(new Map())
  const imageSyncRendererRef = useRef<ShaderRenderer | null>(null)
  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer) return
    // A new renderer holds no textures yet: forget what the previous one had.
    if (imageSyncRendererRef.current !== renderer) {
      imageSyncRendererRef.current = renderer
      prevImageSamplersRef.current = new Map()
    }

    // Build current map: samplerName → imageData (base64 hash via length+prefix)
    const currentMap = new Map<string, string>()
    for (const node of nodes) {
      if (node.data.type !== 'image') continue
      const imageData = node.data.params?.imageData as string | undefined
      if (!imageData) continue
      const samplerName = `u_${node.id.replace(/-/g, '_')}_image`
      currentMap.set(samplerName, imageData)
    }

    // Delete textures that are no longer active
    for (const [samplerName] of prevImageSamplersRef.current) {
      if (!currentMap.has(samplerName)) {
        renderer.deleteImageTexture(samplerName)
        // WebGL preview context holds its own copies (no cross-context sharing)
        previewRendererRef.current?.deleteImageTexture?.(samplerName)
      }
    }

    // Upload new or changed textures
    for (const node of nodes) {
      if (node.data.type !== 'image') continue
      const samplerName = `u_${node.id.replace(/-/g, '_')}_image`
      const imageData = currentMap.get(samplerName)
      if (!imageData) continue
      const prev = prevImageSamplersRef.current.get(samplerName)
      if (prev === imageData) continue // unchanged

      const nodeId = node.id
      const img = new Image()
      img.onload = () => {
        // WebGL preview context needs its own copy (WebGPU preview reads the
        // main renderer's textures via provider and omits this method)
        previewRendererRef.current?.uploadImageTexture?.(samplerName, img)
        // Thumbnails may have rendered (or bailed) before the texture existed —
        // re-render this node and everything downstream once it's live.
        const current = rendererRef.current
        if (current) uploadImageWhenReady(current, samplerName, img, () => schedulerRef.current?.invalidateNode(nodeId))
      }
      img.src = imageData
    }

    prevImageSamplersRef.current = currentMap
  }, [nodes, rendererEpoch])

  // Determine center split direction based on mode
  const isDocked = previewMode === 'docked'

  // When flag absent, `rootClass` is byte-identical to today's — zero structural
  // change. When present, the editor fills its split panel instead of the window.
  const rootClass = PERF_ON
    ? 'h-full w-full grid grid-cols-1 bg-surface'
    : 'h-screen w-screen grid grid-cols-1 bg-surface'

  const editorTree = (
    <div className={rootClass}>
        {/* Hidden canvas holder — canvas is always mounted here initially */}
        <div className="hidden">
          <canvas
            ref={canvasRef}
            className="w-full h-full block object-fill"
          />
        </div>

        {/* Canvas + Preview split fills the window — the Nodes palette is now a
            floaty overlay inside FlowCanvas; Properties panel was retired. */}
        <ResizablePanelGroup direction={splitDirection} className={isDocked && splitSwapped ? (splitDirection === 'vertical' ? '!flex-col-reverse' : '!flex-row-reverse') : undefined} onLayoutChanged={(layout) => { if (layout.preview != null) setSplitPct(splitDirection, layout.preview) }}>
          <ResizablePanel id="canvas" defaultSize={isDocked ? `${100 - splitPct}%` : '100%'} minSize="30%">
            <div className="relative w-full h-full">
              <FlowCanvas
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                onAddNode={addNode}
              />
            </div>
          </ResizablePanel>
          {isDocked && (
            <>
              <ResizableHandle />
              <ResizablePanel id="preview" defaultSize={`${splitPct}%`} minSize="10%">
                <PreviewPanel targetRef={dockTargetRef} />
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>

        {/* Floating preview — rendered outside panel layout */}
        {previewMode === 'floating' && (
          <FloatingPreview targetRef={floatTargetRef} />
        )}

        {/* Full window overlay — covers everything */}
        {previewMode === 'fullwindow' && (
          <FullWindowOverlay targetRef={fullTargetRef} />
        )}

        {/* Preview gizmo overlay — draggable control points for the selected
            node's gizmo (if any), tracking the live canvas rect across all
            three preview targets regardless of previewMode. */}
        <PreviewGizmoOverlay
          dockTargetRef={dockTargetRef}
          floatTargetRef={floatTargetRef}
          fullTargetRef={fullTargetRef}
        />

        {/* SRT transform gizmo — plain v0 (QA the one-storage SRT model);
            resolveSRT() owns all the math. Toggled from the preview toolbar. */}
        <SrtGizmoOverlay
          dockTargetRef={dockTargetRef}
          floatTargetRef={floatTargetRef}
          fullTargetRef={fullTargetRef}
        />

        {/* Command palette overlay */}
        {commandPaletteOpen && (
          <CommandPalette onClose={() => setCommandPaletteOpen(false)} mousePosition={paletteMousePos} />
        )}
      </div>
  )

  return (
    <ReactFlowProvider>
      {PERF_ON ? (
        // Dev-only (`?perf=1`): split the window — editor left, slim live-graph
        // Perf HUD right. FlowCanvas stays at the same JSX position inside
        // editorTree; PERF_ON is constant per session, so no mid-session remount.
        <ResizablePanelGroup direction="horizontal" className="h-screen w-screen bg-surface">
          <ResizablePanel id="editor" defaultSize="68%" minSize="30%">
            {editorTree}
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel id="perf" defaultSize="32%" minSize="20%">
            <PerfView mode="editor" renderer={mainRenderer} />
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        editorTree
      )}
    </ReactFlowProvider>
  )
}

export default App
