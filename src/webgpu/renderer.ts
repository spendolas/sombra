/**
 * WebGPU fullscreen quad renderer — single-pass and multi-pass.
 *
 * Implements ShaderRenderer using the WebGPU API. Reads the `plan.wgsl.passes`
 * array from the RenderPlan produced by the IR compiler.
 *
 * Multi-pass: intermediate passes render to GPUTextures, which are sampled
 * by subsequent passes. The final pass renders to the canvas surface.
 *
 * Mirrors the WebGL2 renderer's animation loop, quality tiers, DPR capping,
 * and snap-to-static behavior.
 */

import { declaresUniformBinding } from '../renderer/uniform-binding'
import { REFERENCE_SIZE as SHARED_REFERENCE_SIZE } from '../renderer/constants'
import { captureCanvasThumbnail } from '../renderer/capture-thumbnail'
import type { RenderPlan } from '../compiler/glsl-generator'
import type { ShaderRenderer, QualityTier, ImageSource, PointerState } from '../renderer/types'
import { pointerPresence, pointerPressure } from '../renderer/types'
import { imageSourceSize } from '../renderer/image-source'
import type { UniformBufferLayout, TextureBinding } from '../compiler/ir/wgsl-assembler'
import { passTargetSize, type PassTargetSize } from '../renderer/pass-size'
import { generateMipmaps, mipLevelCount } from './mipmaps'
import { requestDeviceWithLimits } from '../renderer/request-device'

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

interface PipelineCacheEntry {
  pipeline: GPURenderPipeline
  lastUsed: number
}

interface ImageTextureEntry {
  texture: GPUTexture
  sampler: GPUSampler
  width: number
  height: number
}

/** Per-pass GPU state for multi-pass rendering. */
interface PassState {
  pipeline: GPURenderPipeline
  uniformBuffer: GPUBuffer
  uniformData: ArrayBuffer
  uniformFloat32: Float32Array
  uniformLayout: UniformBufferLayout
  textureBindingsMeta: TextureBinding[]
  uniformBindGroup: GPUBindGroup | null
  /** The module declares group 0 — when false there is no group 0 to bind. */
  readsUniforms: boolean
  textureBindGroup: GPUBindGroup | null
  inputTextures: Array<{ passIndex: number; samplerName: string }>
  isTimeLive: boolean
  textureFilter: 'linear' | 'nearest'
  /** Target scale for this pass. Undefined = full canvas resolution. */
  resolution?: number
  /**
   * Physical intermediate SLOT this pass renders into, or -1 when nothing
   * reads its output (always true of the final pass, which targets the
   * canvas instead). Undefined on a plan from an un-migrated compiler path —
   * callers fall back to one-slot-per-pass via `slotForPass()`. Multiple
   * passes may share a slot; see src/compiler/texture-slots.ts.
   */
  targetSlot?: number
}

/** Premultiplied source-over blend, baked into every canvas (final-pass)
 *  pipeline unconditionally. Over an opaque cleared background (checker/solid
 *  modes) it composites the premultiplied shader; over a transparent clear
 *  (see-through) it is mathematically identity (src.rgb·1 + 0·(1−a) = src.rgb),
 *  so see-through stays pixel-identical to a plain transparent canvas. Because
 *  the blend is constant, flipping background mode never rebuilds a pipeline —
 *  only the context alphaMode + the clear/checker change. */
const PREMULT_OVER: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
}
/** App surface colour (#0f0f1a) — opaque clear fallback. */
const SURFACE_RGB = { r: 0x0f / 255, g: 0x0f / 255, b: 0x1a / 255 }
/** Checker base colour (#2d2d44, surface-elevated) — cleared behind the drawn checker. */
const CHECKER_RGB = { r: 0x2d / 255, g: 0x2d / 255, b: 0x44 / 255 }

/** Procedural transparency checker, drawn opaque behind the shader in checker
 *  mode (the canvas is opaque then). Matches the DOM PreviewBackdrop exactly —
 *  surface-elevated #2d2d44 base + fg-muted #5a5a6e squares — and its 10 CSS-px
 *  tile: `squarePx` is 10·dpr device px, so the checker is dpr-invariant and
 *  identical to the CSS backdrop the WebGL2 fallback still paints. */
const CHECKER_WGSL = `
struct CheckerU { squarePx: f32, _pad0: f32, _pad1: f32, _pad2: f32 };
@group(0) @binding(0) var<uniform> cu: CheckerU;
@vertex fn vs_main(@location(0) pos: vec2f) -> @builtin(position) vec4f {
  return vec4f(pos, 0.0, 1.0);
}
@fragment fn fs_main(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let sq = max(cu.squarePx, 1.0);
  let cx = floor(fc.x / sq);
  let cy = floor(fc.y / sq);
  let s = (cx + cy) - 2.0 * floor((cx + cy) * 0.5);
  let base = vec3f(0.176, 0.176, 0.267);
  let alt  = vec3f(0.353, 0.353, 0.431);
  return vec4f(select(base, alt, s > 0.5), 1.0);
}`

/** Parse #rgb / #rrggbb / rgb()/rgba() to 0–1 RGB. Returns null on unknown format. */
function parseCssRgb(css: string): { r: number; g: number; b: number } | null {
  const s = css.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s)
  if (hex) {
    let h = hex[1]
    if (h.length === 3) h = h.split('').map((c) => c + c).join('')
    return { r: parseInt(h.slice(0, 2), 16) / 255, g: parseInt(h.slice(2, 4), 16) / 255, b: parseInt(h.slice(4, 6), 16) / 255 }
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(s)
  if (rgb) return { r: +rgb[1] / 255, g: +rgb[2] / 255, b: +rgb[3] / 255 }
  return null
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

export class WebGPUShaderRenderer implements ShaderRenderer {
  readonly backend = 'webgpu' as const

  private canvas!: HTMLCanvasElement
  private adapter!: GPUAdapter
  private device!: GPUDevice
  private context!: GPUCanvasContext
  private canvasFormat!: GPUTextureFormat

  /** Expose the GPUDevice for sharing with the preview renderer. */
  getDevice(): GPUDevice { return this.device }

  /** True on AMD GPUs, where a transparent (premultiplied) canvas composited
   *  over the page flickers under macOS/Chrome. The editor reads this to gate
   *  the see-through warning. */
  get isAmd(): boolean { return this.vendor === 'amd' }

  /** Expose uploaded image textures so the preview renderer can bind them too. */
  getImageTexture(samplerName: string): { texture: GPUTexture; sampler: GPUSampler } | null {
    return this.imageTextures.get(samplerName) ?? null
  }

  // Fullscreen quad
  private quadBuffer!: GPUBuffer

  // Single-pass state (kept for backward compat + simple path)
  private uniformBuffer: GPUBuffer | null = null
  private uniformData: ArrayBuffer | null = null
  private uniformFloat32: Float32Array | null = null
  private uniformLayout: UniformBufferLayout | null = null
  private pipeline: GPURenderPipeline | null = null
  private uniformBindGroup: GPUBindGroup | null = null
  /** Single-pass module declares group 0 (see declaresUniformBinding). */
  private singleReadsUniforms = true
  private textureBindGroup: GPUBindGroup | null = null
  private textureBindingsMeta: TextureBinding[] = []

  // Multi-pass state
  private passStates: PassState[] = []
  private intermediateTextures: GPUTexture[] = []
  private intermediateSamplers: GPUSampler[] = []
  // Anchor point for coordinate origin (9-point grid, default center)
  private anchor: [number, number] = [0.5, 0.5]
  /** Live pointer (Mouse node). Defaults: centred, still, inactive. */
  private pointer: PointerState = { x: 0.5, y: 0.5, vx: 0, vy: 0, active: false }

  private isMultiPass = false
  /** Map uniform name → pass indices for routing uniform updates (multi-pass re-emission). */
  private uniformPassMap = new Map<string, number[]>()
  /**
   * Safety ceiling on intermediate textures (memory guard, not a GPU limit —
   * each is a full-canvas RGBA8 render target). Compared against physical
   * SLOTS (`plan.wgsl.slotCount`), not pass count — a deep pass chain can
   * share far fewer textures than it has passes. Exceeding it fails the plan
   * loudly in updateMultiPass; the WebGL backend's FBO pool is uncapped.
   */
  private static readonly MAX_INTERMEDIATE_TEXTURES = 32
  /** Last allocated intermediate sizes, as a comparable key. */
  private lastIntermediateKey = ''
  /** `plan.wgsl.slotCount` for the current plan. Undefined on a plan from an
   *  un-migrated compiler path — `effectiveSlotCount()` then falls back to
   *  one slot per intermediate pass, today's behaviour. */
  private planSlotCount: number | undefined = undefined

  // Pipeline cache — keyed by WGSL source hash
  private pipelineCache = new Map<string, PipelineCacheEntry>()
  private static readonly PIPELINE_CACHE_MAX = 32

  // Image textures
  private imageTextures = new Map<string, ImageTextureEntry>()

  // Animation
  private startTime: number = Date.now()
  /** Embed player only (see setTimeSource): when set, u_time comes from here. */
  private timeSource: (() => number) | null = null
  private animationFrameId: number | null = null
  private animated = true
  private renderRequested = false
  private targetFps = 60
  private lastFrameTime = 0

  /** Monotonic count of frames actually submitted/presented (dev-only perf HUD
   *  reads deltas to derive delivered FPS). Cheap always-on counter. */
  private frameCount = 0

  // Quality tier
  private currentTier: QualityTier = 'adaptive'
  private ANIMATED_DPR_SCALE = 0.75
  private STATIC_DPR_SCALE = 1.0
  private currentDprScale = 1.0
  private lastAnimationSpeed = 1.0

  // Background compositing (editor preview only). setBackgroundComposite() is
  // called with the current preview background mode:
  //   checker / solid → opaque canvas, background painted INTO the canvas, so
  //     the browser never does transparent compositing over the page (which
  //     flickers on AMD/Metal — see the preview-banding findings doc).
  //   see-through ('none') → transparent (premultiplied) canvas; the UI shows
  //     through. On AMD this flickers (informed + accepted; the editor shows a
  //     warning). Embeds/viewer never call this → they stay premultiplied.
  private opaqueBackground = false
  private compositeBg = SURFACE_RGB
  private compositeChecker = false
  private checkerPipeline: GPURenderPipeline | null = null
  private checkerUniformBuffer: GPUBuffer | null = null
  private checkerBindGroup: GPUBindGroup | null = null
  /** adapter.info.vendor, lowercased ('amd' | 'apple' | 'intel' | …). '' if unavailable. */
  private vendor = ''

  // Output alpha probe (editor-only). After a compile / settled uniform change,
  // the final pass is re-rendered to a tiny offscreen target with a TRANSPARENT
  // clear (PREMULT_OVER over transparent is identity, so it preserves the shader's
  // own alpha), read back, and the min alpha decides whether the master output has
  // any transparency. Reported via onOutputAlpha → compilerStore.outputHasAlpha.
  private static readonly ALPHA_PROBE_SIZE = 32
  private static readonly ALPHA_PROBE_BYTES_PER_ROW = 256 // align(32*4, 256)
  private static readonly ALPHA_PROBE_THROTTLE_MS = 250
  private probeTexture: GPUTexture | null = null
  private probeReadBuffer: GPUBuffer | null = null
  private needsAlphaProbe = false
  private probing = false
  private lastAlphaProbeAt = 0
  private outputAlphaCallback: ((hasAlpha: boolean) => void) | null = null

  /** Fixed reference size for DPR-independent UV scaling (shared constant). */
  private static readonly REFERENCE_SIZE = SHARED_REFERENCE_SIZE

  // Resize
  private resizeObserver: ResizeObserver | null = null

  // Device lost
  private deviceLostCallback: (() => void) | null = null

  // GPU timestamp queries (opt-in, dev-only per-pass profiling). When
  // enableTimestamps is off, tsActive stays false and NONE of this machinery
  // engages — the render path is byte-identical to the default renderer.
  // setEnableTimestamps() must be called before init() (the device feature is
  // requested there).
  private enableTimestamps = false
  private tsActive = false
  private tsQuerySet: GPUQuerySet | null = null
  private tsResolveBuffer: GPUBuffer | null = null
  private tsReadBuffer: GPUBuffer | null = null
  private tsPassCount = 0
  private tsMapPending = false
  private lastPassTimingsNs: number[] | null = null

  /** Opt into GPU timestamp-query per-pass timing. MUST be called before init().
   *  No-op if the adapter lacks the `timestamp-query` feature. Dev/perf only. */
  setEnableTimestamps(v: boolean): void { this.enableTimestamps = v }

  /** Per-pass GPU durations (ns) from the most recent readback, or null when
   *  timestamps are inactive or no frame has completed a readback yet. */
  getPassTimingsNs(): number[] | null { return this.lastPassTimingsNs }

  /** True when timestamp queries are actually running (opt-in AND supported). */
  timestampsActive(): boolean { return this.tsActive }

  /** Monotonic count of frames actually presented. Dev/perf HUD samples deltas
   *  over an interval to compute delivered FPS. Always-on, negligible cost. */
  getFrameCount(): number { return this.frameCount }

  /** Current target FPS cap the animation loop throttles to (30/45/60). */
  getTargetFps(): number { return this.targetFps }

  // -----------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------

  private configuredAlphaMode: GPUCanvasAlphaMode | null = null

  async init(canvas: HTMLCanvasElement): Promise<void> {
    this.canvas = canvas

    const adapter = await navigator.gpu.requestAdapter()
    if (!adapter) throw new Error('WebGPU not supported — no adapter')
    this.adapter = adapter
    this.vendor = (adapter.info?.vendor ?? '').toLowerCase()

    // Opt-in GPU timestamp queries: only request the feature when both enabled
    // and supported. When inactive, keep the EXACT original device request so
    // the default path is byte-identical.
    const hasTs = !!adapter.features?.has('timestamp-query')
    this.tsActive = this.enableTimestamps && hasTs
    this.device = this.tsActive
      ? await requestDeviceWithLimits(adapter, { requiredFeatures: ['timestamp-query'] })
      : await requestDeviceWithLimits(adapter)
    this.canvasFormat = navigator.gpu.getPreferredCanvasFormat()

    // Get the context but DON'T configure yet — defer to first render.
    // In React StrictMode, two renderers race to init on the same canvas.
    // The disposed one's configure() would overwrite the active one.
    // By deferring, only the renderer that actually renders will configure.
    this.context = canvas.getContext('webgpu') as GPUCanvasContext
    if (!this.context) throw new Error('Failed to get WebGPU canvas context')

    this.setupFullscreenQuad()
    this.setupDeviceLostHandler()

    this.resizeObserver = new ResizeObserver(() => {
      if (this.isMultiPass) this.resizeIntermediateTextures()
      this.requestRender()
    })
    this.resizeObserver.observe(canvas)
  }

  /** Configure (or reconfigure) the canvas context. alphaMode tracks the current
   *  background mode — opaque for checker/solid, premultiplied for see-through.
   *  Called every render; reconfigures only when the mode actually flips. */
  private ensureContextConfigured(): void {
    const want: GPUCanvasAlphaMode = this.opaqueBackground ? 'opaque' : 'premultiplied'
    if (this.configuredAlphaMode === want) return
    this.context.configure({
      device: this.device,
      format: this.canvasFormat,
      alphaMode: want,
    })
    this.configuredAlphaMode = want
  }

  onDeviceLost(callback: () => void): void {
    this.deviceLostCallback = callback
  }

  onOutputAlpha(callback: (hasAlpha: boolean) => void): void {
    this.outputAlphaCallback = callback
  }

  dispose(): void {
    this.stopAnimation()
    this.resizeObserver?.disconnect()

    // Clean up GPU resources
    for (const entry of this.imageTextures.values()) {
      entry.texture.destroy()
    }
    this.imageTextures.clear()
    this.uniformBuffer?.destroy()
    this.uniformBuffer = null
    this.quadBuffer?.destroy()

    this.destroyMultiPassState()

    this.pipelineCache.clear()
    this.pipeline = null
    this.uniformBindGroup = null
    this.textureBindGroup = null
    this.probeTexture?.destroy()
    this.probeReadBuffer?.destroy()
    this.probeTexture = null
    this.probeReadBuffer = null
    this.destroyTimestampResources()

    // Release the GPUDevice itself — browsers cap devices per page, and
    // StrictMode double-init would otherwise leak one per mount cycle.
    // (The lost-handler ignores reason 'destroyed'. The shared preview
    // renderer is torn down alongside this in App.)
    this.device?.destroy()
  }

  // -----------------------------------------------------------------------
  // Init helpers
  // -----------------------------------------------------------------------

  private setupFullscreenQuad(): void {
    const vertices = new Float32Array([
      -1, -1, 1, -1, -1, 1,
      -1, 1, 1, -1, 1, 1,
    ])
    this.quadBuffer = this.device.createBuffer({
      size: vertices.byteLength,
      usage: GPUBufferUsage.VERTEX,
      mappedAtCreation: true,
    })
    new Float32Array(this.quadBuffer.getMappedRange()).set(vertices)
    this.quadBuffer.unmap()
  }

  private setupDeviceLostHandler(): void {
    this.device.lost.then((info: GPUDeviceLostInfo) => {
      console.warn('[Sombra WebGPU] Device lost:', info.reason, info.message)
      if (info.reason === 'destroyed') return

      this.stopAnimation()

      const requestFresh = this.tsActive
        ? requestDeviceWithLimits(this.adapter, { requiredFeatures: ['timestamp-query'] })
        : requestDeviceWithLimits(this.adapter)
      requestFresh.then((device: GPUDevice) => {
        this.device = device

        // Timestamp query resources belonged to the dead device — drop them.
        // The re-applied render plan recreates them on the fresh device.
        this.tsQuerySet = null
        this.tsResolveBuffer = null
        this.tsReadBuffer = null
        this.tsMapPending = false
        this.tsPassCount = 0

        // Fresh device: force a reconfigure at the current mode's alphaMode.
        this.configuredAlphaMode = null
        this.ensureContextConfigured()

        this.setupFullscreenQuad()
        this.setupDeviceLostHandler()

        // Clear caches — old GPU objects are invalid
        this.pipelineCache.clear()
        this.pipeline = null
        this.checkerPipeline = null
        this.checkerUniformBuffer = null
        this.checkerBindGroup = null
        this.probeTexture = null       // belonged to the dead device
        this.probeReadBuffer = null
        this.needsAlphaProbe = true    // re-probe on the fresh device
        this.uniformBindGroup = null
        this.textureBindGroup = null
        this.uniformBuffer = null
        this.destroyMultiPassState()
        // Image textures belonged to the dead device — drop them so binds
        // don't reference invalid objects; the consumer re-uploads below.
        this.imageTextures.clear()

        if (this.animated) this.startAnimation()

        // Fire AFTER recovery: the consumer re-applies the render plan and
        // re-uploads image textures onto the fresh device.
        this.deviceLostCallback?.()
      }).catch((err: unknown) => {
        console.error('[Sombra WebGPU] Failed to recover from device loss:', err)
      })
    })
  }

  // -----------------------------------------------------------------------
  // Shader / pipeline
  // -----------------------------------------------------------------------

  updateRenderPlan(plan: RenderPlan): { success: boolean; error?: string } {
    if (!plan.success || plan.passes.length === 0) {
      return { success: false, error: 'Invalid render plan' }
    }

    if (!plan.wgsl || !plan.wgsl.passes || plan.wgsl.passes.length === 0) {
      return { success: false, error: 'No WGSL data in render plan (IR unavailable)' }
    }

    const wgslPasses = plan.wgsl.passes

    let result: { success: boolean; error?: string }
    if (wgslPasses.length === 1) {
      // Single-pass fast path
      this.destroyMultiPassState()
      this.isMultiPass = false
      result = this.updateSinglePass(wgslPasses[0])
    } else {
      result = this.updateMultiPass(wgslPasses, plan.wgsl.slotCount)
    }
    // A new plan can change the output's transparency — re-probe on next render.
    if (result.success) {
      this.needsAlphaProbe = true
      // Size the timestamp query set to the pass count (both codegen paths land
      // here). Single-pass renders 1 pass → 2 queries; multi-pass N → 2N.
      this.ensureTimestampResources(wgslPasses.length)
    }
    return result
  }

  // -----------------------------------------------------------------------
  // GPU timestamp queries (opt-in, dev-only). All no-ops when tsActive=false.
  // -----------------------------------------------------------------------

  /** (Re)create the query set + resolve/readback buffers for `passCount` passes.
   *  Idempotent when the count is unchanged. No-op unless timestamps are active. */
  private ensureTimestampResources(passCount: number): void {
    if (!this.tsActive) return
    if (this.tsQuerySet && this.tsPassCount === passCount) return
    this.destroyTimestampResources()
    this.tsPassCount = passCount
    const count = 2 * passCount // begin + end per pass
    this.tsQuerySet = this.device.createQuerySet({ type: 'timestamp', count })
    this.tsResolveBuffer = this.device.createBuffer({
      size: count * 8, // u64 per query
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    })
    this.tsReadBuffer = this.device.createBuffer({
      size: count * 8,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    })
  }

  private destroyTimestampResources(): void {
    // A buffer mid-map cannot be destroyed cleanly; the pending mapAsync will
    // reject into readbackTimestamps' catch, which clears tsMapPending.
    this.tsQuerySet?.destroy()
    this.tsResolveBuffer?.destroy()
    this.tsReadBuffer?.destroy()
    this.tsQuerySet = null
    this.tsResolveBuffer = null
    this.tsReadBuffer = null
    this.tsPassCount = 0
  }

  /** Async, non-blocking readback of the resolved timestamps. A single in-flight
   *  map is allowed; frames while one is pending simply skip (results are a
   *  rolling sample, not every frame). Never awaited by render(). */
  private readbackTimestamps(passCount: number): void {
    const buf = this.tsReadBuffer
    if (!buf || this.tsMapPending) return
    this.tsMapPending = true
    buf.mapAsync(GPUMapMode.READ).then(() => {
      // The buffer may have been recreated (plan change / device loss) while the
      // map was in flight — discard the stale result in that case.
      if (this.tsReadBuffer !== buf) { this.tsMapPending = false; return }
      const t = new BigUint64Array(buf.getMappedRange().slice(0))
      buf.unmap()
      this.lastPassTimingsNs = Array.from({ length: passCount }, (_, i) =>
        Number(t[2 * i + 1] - t[2 * i]),
      )
      this.tsMapPending = false
    }).catch(() => { this.tsMapPending = false })
  }

  private updateSinglePass(wgslPass: NonNullable<RenderPlan['wgsl']>['passes'][number]): { success: boolean; error?: string } {
    const { shaderCode, uniformLayout, textureBindings } = wgslPass

    this.singleReadsUniforms = declaresUniformBinding(shaderCode)
    this.uniformLayout = uniformLayout
    this.textureBindingsMeta = textureBindings
    this.createUniformBuffer(uniformLayout.totalSize)

    const cacheKey = simpleHash(shaderCode)
    const cached = this.pipelineCache.get(cacheKey)
    if (cached) {
      cached.lastUsed = Date.now()
      this.pipeline = cached.pipeline
      this.rebuildBindGroups()
      return { success: true }
    }

    const shaderModule = this.device.createShaderModule({ code: shaderCode })
    this.logCompilationErrors(shaderModule)

    try {
      const pipeline = this.device.createRenderPipeline({
        layout: 'auto',
        vertex: {
          module: shaderModule,
          entryPoint: 'vs_main',
          buffers: [VERTEX_BUFFER_LAYOUT],
        },
        fragment: {
          module: shaderModule,
          entryPoint: 'fs_main',
          targets: [{ format: this.canvasFormat, blend: PREMULT_OVER }],
        },
        primitive: { topology: 'triangle-list' },
      })

      this.pipeline = pipeline
      this.pipelineCache.set(cacheKey, { pipeline, lastUsed: Date.now() })
      this.evictPipelineCache()
      this.rebuildBindGroups()

      return { success: true }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      console.error('[Sombra WebGPU] Pipeline creation failed:', msg)
      return { success: false, error: msg }
    }
  }

  private updateMultiPass(
    wgslPasses: NonNullable<RenderPlan['wgsl']>['passes'],
    slotCount?: number,
  ): { success: boolean; error?: string } {
    // Fail loudly instead of silently breaking: past this point every frame
    // would thrash the texture pool and the final canvas pass would never run.
    // Compare against SLOTS, not passes: a plan with `slotCount` reuses
    // textures across non-overlapping-lifetime passes, so a deep pass chain
    // can need far fewer physical textures than it has passes. Absent
    // `slotCount` (an un-migrated plan) falls back to the old one-per-pass count.
    const numIntermediatePasses = wgslPasses.length - 1
    const effectiveSlots = slotCount ?? numIntermediatePasses
    if (effectiveSlots > WebGPUShaderRenderer.MAX_INTERMEDIATE_TEXTURES) {
      return {
        success: false,
        error: `Graph needs ${effectiveSlots} intermediate render targets (max ${WebGPUShaderRenderer.MAX_INTERMEDIATE_TEXTURES}) — reduce effect chain depth`,
      }
    }

    this.destroyMultiPassState()
    this.isMultiPass = true
    this.pipeline = null  // Clear single-pass pipeline
    this.planSlotCount = slotCount

    const passStates: PassState[] = []
    const uniformPassMap = new Map<string, number[]>()

    for (let i = 0; i < wgslPasses.length; i++) {
      const wp = wgslPasses[i]
      const isLastPass = i === wgslPasses.length - 1

      // Create shader module
      const shaderModule = this.device.createShaderModule({ code: wp.shaderCode })
      this.logCompilationErrors(shaderModule)

      // Create pipeline — intermediate passes render to canvas format too
      // (intermediate textures use the same format for simplicity)
      let pipeline: GPURenderPipeline
      try {
        pipeline = this.device.createRenderPipeline({
          layout: 'auto',
          vertex: {
            module: shaderModule,
            entryPoint: 'vs_main',
            buffers: [VERTEX_BUFFER_LAYOUT],
          },
          fragment: {
            module: shaderModule,
            entryPoint: 'fs_main',
            targets: [{ format: isLastPass ? this.canvasFormat : 'rgba8unorm', blend: isLastPass ? PREMULT_OVER : undefined }],
          },
          primitive: { topology: 'triangle-list' },
        })
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        console.error(`[Sombra WebGPU] Pipeline creation failed for pass ${i}:`, msg)
        // Clean up already-created pass states
        for (const ps of passStates) ps.uniformBuffer.destroy()
        return { success: false, error: msg }
      }

      // Create uniform buffer for this pass
      const bufSize = wp.uniformLayout.totalSize
      const uniformBuffer = this.device.createBuffer({
        size: bufSize,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      })
      const uniformData = new ArrayBuffer(bufSize)
      const uniformFloat32 = new Float32Array(uniformData)

      // Map uniform names to this pass index (uniforms may appear in multiple passes due to re-emission)
      for (const name of wp.uniformLayout.offsets.keys()) {
        const existing = uniformPassMap.get(name)
        if (existing) existing.push(i)
        else uniformPassMap.set(name, [i])
      }

      passStates.push({
        pipeline,
        uniformBuffer,
        uniformData,
        uniformFloat32,
        uniformLayout: wp.uniformLayout,
        textureBindingsMeta: wp.textureBindings,
        uniformBindGroup: null,
        readsUniforms: declaresUniformBinding(wp.shaderCode),
        textureBindGroup: null,
        inputTextures: wp.inputTextures,
        isTimeLive: wp.isTimeLive,
        textureFilter: wp.textureFilter ?? 'linear',
        resolution: wp.resolution,
        targetSlot: wp.targetSlot,
      })
    }

    this.passStates = passStates
    this.uniformPassMap = uniformPassMap

    // Samplers are keyed by SOURCE PASS, never by slot (Ruling 1): two passes
    // sharing a slot can declare different filter hints (e.g. a nearest-
    // filtered pixelate sharing a slot with a linear-filtered blur), and
    // baking the wrong one into a shared sampler would silently soften or
    // sharpen the wrong pass with no error. Rebuilt whenever passes change;
    // unaffected by resize since filter hints don't depend on canvas size.
    this.buildIntermediateSamplers()

    // Build bind groups (intermediate textures will be created on first render)
    this.rebuildMultiPassBindGroups()

    return { success: true }
  }

  /** One sampler per pass that can be a texture-input SOURCE (every pass but
   *  the last), each using that pass's own filter hint. See Ruling 1 above. */
  private buildIntermediateSamplers(): void {
    this.intermediateSamplers = []
    for (let i = 0; i < this.passStates.length - 1; i++) {
      const filterMode = this.passStates[i].textureFilter === 'nearest' ? 'nearest' : 'linear'
      this.intermediateSamplers.push(this.device.createSampler({
        minFilter: filterMode as GPUFilterMode,
        magFilter: filterMode as GPUFilterMode,
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      }))
    }
  }

  /**
   * Slot a pass's output lives in. Falls back to the pass's own index (the
   * old one-texture-per-pass scheme) when `targetSlot` is absent — the plan
   * came from an un-migrated compiler path.
   */
  private slotForPass(passIndex: number): number {
    const slot = this.passStates[passIndex]?.targetSlot
    return slot === undefined ? passIndex : slot
  }

  /** Number of physical intermediate textures this plan needs. Falls back to
   *  one per intermediate pass when `planSlotCount` is absent. */
  private effectiveSlotCount(): number {
    const numIntermediate = this.passStates.length - 1
    if (numIntermediate <= 0) return 0
    return this.planSlotCount ?? numIntermediate
  }

  private destroyMultiPassState(): void {
    for (const ps of this.passStates) {
      ps.uniformBuffer.destroy()
    }
    this.passStates = []
    for (const tex of this.intermediateTextures) {
      tex.destroy()
    }
    this.intermediateTextures = []
    this.intermediateSamplers = []
    this.uniformPassMap.clear()
    this.lastIntermediateKey = ''
    this.planSlotCount = undefined
  }

  /**
   * Target size and matching u_dpr for every pass, honouring
   * RenderPass.resolution. `w`/`h` are the full render size in device px.
   */
  private passTargetSizes(w: number, h: number): PassTargetSize[] {
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * this.currentDprScale
    const maxTex = this.device.limits.maxTextureDimension2D
    return this.passStates.map((ps) => passTargetSize(ps.resolution, w, h, dpr, maxTex))
  }

  /** Pool identity: sizes, not one width/height pair. */
  private passSizeKey(sizes: PassTargetSize[]): string {
    return sizes.map((s) => `${s.width}x${s.height}`).join(',')
  }

  /**
   * Size for each intermediate SLOT (not pass): sized from whichever pass
   * owns it (any of them will do — passes only share a slot when
   * texture-slots.ts bucketed them under the same `sizeKey`), but verified
   * rather than assumed, since a wrong-pass slot wiring bug would otherwise
   * surface only as a silently mis-sized (and therefore visibly wrong)
   * texture with no error.
   */
  private slotTargetSizes(w: number, h: number, cap: number): PassTargetSize[] {
    const passSizes = this.passTargetSizes(w, h)
    const sizes: PassTargetSize[] = []
    const ownerOfSlot: number[] = []
    for (let i = 0; i < this.passStates.length - 1; i++) {
      const slot = this.slotForPass(i)
      if (slot < 0 || slot >= cap) continue
      const size = passSizes[i]
      const existing = sizes[slot]
      if (existing === undefined) {
        sizes[slot] = size
        ownerOfSlot[slot] = i
      } else if (existing.width !== size.width || existing.height !== size.height) {
        console.error(
          `[Sombra WebGPU] intermediate slot ${slot} sized by pass ${ownerOfSlot[slot]} ` +
          `(${existing.width}x${existing.height}) disagrees with pass ${i} (${size.width}x${size.height}) — ` +
          `texture-slot assignment should guarantee identical sizes per slot`,
        )
      }
    }
    // A slot with no owning pass shouldn't happen for a well-formed plan
    // (every slot is assigned by at least one pass), but still needs a size
    // to allocate a texture — fall back to full canvas size.
    for (let s = 0; s < cap; s++) {
      if (sizes[s] === undefined) sizes[s] = { width: w, height: h, dpr: 1 }
    }
    return sizes
  }

  /** Ensure intermediate textures exist and match each slot's target size. */
  private ensureIntermediateTextures(width: number, height: number): void {
    const numIntermediate = this.passStates.length - 1
    if (numIntermediate <= 0) return

    // Compare against the ALLOCATED count: comparing against the uncapped
    // slot count made this mismatch permanently for over-cap graphs — the
    // pool was destroyed and recreated every single frame.
    const cap = Math.min(this.effectiveSlotCount(), WebGPUShaderRenderer.MAX_INTERMEDIATE_TEXTURES)
    const sizes = this.slotTargetSizes(width, height, cap)
    const key = this.passSizeKey(sizes)
    if (this.intermediateTextures.length === cap && this.lastIntermediateKey === key) {
      return
    }

    // Destroy old. Samplers are NOT touched here — they're keyed by pass, not
    // slot, and don't depend on canvas size (see buildIntermediateSamplers).
    for (const tex of this.intermediateTextures) tex.destroy()
    this.intermediateTextures = []

    for (let slot = 0; slot < cap; slot++) {
      const texture = this.device.createTexture({
        size: [sizes[slot].width, sizes[slot].height],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      })
      this.intermediateTextures.push(texture)
    }

    this.lastIntermediateKey = key

    // Rebuild bind groups since texture views changed
    this.rebuildMultiPassBindGroups()
  }

  /**
   * Resize intermediate textures to match current canvas pixel size.
   * Called from ResizeObserver, applyTier, and notifyChange (mirrors WebGL resizeFBOs).
   */
  private resizeIntermediateTextures(): void {
    if (this.passStates.length <= 1) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * this.currentDprScale
    const w = Math.floor(this.canvas.clientWidth * dpr) || 1
    const h = Math.floor(this.canvas.clientHeight * dpr) || 1
    this.ensureIntermediateTextures(w, h)
  }

  private rebuildMultiPassBindGroups(): void {
    for (let i = 0; i < this.passStates.length; i++) {
      const ps = this.passStates[i]

      // Group 0: uniform buffer — only when the module declares it.
      ps.uniformBindGroup = ps.readsUniforms
        ? this.device.createBindGroup({
            layout: ps.pipeline.getBindGroupLayout(0),
            entries: [{
              binding: 0,
              resource: { buffer: ps.uniformBuffer },
            }],
          })
        : null

      // Group 1: textures (inter-pass + image)
      ps.textureBindGroup = this.buildPassTextureBindGroup(i, ps)
    }
  }

  private buildPassTextureBindGroup(_passIndex: number, ps: PassState): GPUBindGroup | null {
    if (ps.textureBindingsMeta.length === 0) return null

    const entries: GPUBindGroupEntry[] = []

    for (const binding of ps.textureBindingsMeta) {
      // Check if this is an inter-pass texture
      const passInput = ps.inputTextures.find(it => it.samplerName === binding.samplerName)
      if (passInput) {
        // Texture is indexed by the source pass's SLOT (may be shared with
        // other passes); the sampler stays indexed by the source PASS itself
        // (Ruling 1) so a shared slot can't smuggle in the wrong filter hint.
        const srcPassIdx = passInput.passIndex
        const slot = this.slotForPass(srcPassIdx)
        if (
          slot >= 0 &&
          slot < this.intermediateTextures.length &&
          srcPassIdx < this.intermediateSamplers.length
        ) {
          entries.push({
            binding: binding.textureBinding,
            resource: this.intermediateTextures[slot].createView(),
          })
          entries.push({
            binding: binding.samplerBinding,
            resource: this.intermediateSamplers[srcPassIdx],
          })
        } else {
          return null // Intermediate texture not yet allocated
        }
      } else {
        // Image texture
        const imgEntry = this.imageTextures.get(binding.samplerName)
        if (!imgEntry) return null // Image not uploaded yet
        entries.push({
          binding: binding.textureBinding,
          resource: imgEntry.texture.createView(),
        })
        entries.push({
          binding: binding.samplerBinding,
          resource: imgEntry.sampler,
        })
      }
    }

    if (entries.length === 0) return null

    try {
      return this.device.createBindGroup({
        layout: ps.pipeline.getBindGroupLayout(1),
        entries,
      })
    } catch {
      return null
    }
  }

  // Single-pass helpers

  private createUniformBuffer(size: number): void {
    if (this.uniformBuffer && this.uniformData && this.uniformData.byteLength === size) {
      return
    }
    this.uniformBuffer?.destroy()

    this.uniformBuffer = this.device.createBuffer({
      size,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    this.uniformData = new ArrayBuffer(size)
    this.uniformFloat32 = new Float32Array(this.uniformData)
  }

  private rebuildBindGroups(): void {
    if (!this.pipeline || !this.uniformBuffer) return

    this.uniformBindGroup = this.singleReadsUniforms
      ? this.device.createBindGroup({
          layout: this.pipeline.getBindGroupLayout(0),
          entries: [{
            binding: 0,
            resource: { buffer: this.uniformBuffer },
          }],
        })
      : null

    this.rebuildTextureBindGroup()
  }

  private rebuildTextureBindGroup(): void {
    if (!this.pipeline || this.textureBindingsMeta.length === 0) {
      this.textureBindGroup = null
      return
    }

    const entries: GPUBindGroupEntry[] = []
    let hasAllTextures = true

    for (const binding of this.textureBindingsMeta) {
      const imgEntry = this.imageTextures.get(binding.samplerName)
      if (!imgEntry) {
        hasAllTextures = false
        break
      }
      entries.push({
        binding: binding.textureBinding,
        resource: imgEntry.texture.createView(),
      })
      entries.push({
        binding: binding.samplerBinding,
        resource: imgEntry.sampler,
      })
    }

    if (!hasAllTextures || entries.length === 0) {
      this.textureBindGroup = null
      return
    }

    try {
      this.textureBindGroup = this.device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(1),
        entries,
      })
    } catch {
      this.textureBindGroup = null
    }
  }

  private logCompilationErrors(module: GPUShaderModule): void {
    module.getCompilationInfo().then((info) => {
      for (const msg of info.messages) {
        if (msg.type === 'error') {
          console.error(`[Sombra WebGPU] WGSL compile error (line ${msg.lineNum}): ${msg.message}`)
        } else if (msg.type === 'warning') {
          console.warn(`[Sombra WebGPU] WGSL warning (line ${msg.lineNum}): ${msg.message}`)
        }
      }
    })
  }

  private evictPipelineCache(): void {
    if (this.pipelineCache.size <= WebGPUShaderRenderer.PIPELINE_CACHE_MAX) return

    let oldestKey: string | null = null
    let oldestTime = Infinity
    for (const [key, entry] of this.pipelineCache) {
      if (entry.lastUsed < oldestTime && entry.pipeline !== this.pipeline) {
        oldestKey = key
        oldestTime = entry.lastUsed
      }
    }
    if (oldestKey) {
      this.pipelineCache.delete(oldestKey)
    }
  }

  // -----------------------------------------------------------------------
  // Uniforms
  // -----------------------------------------------------------------------

  updateUniforms(uniforms: Array<{ name: string; value: number | number[] }>): void {
    if (this.isMultiPass) {
      this.updateMultiPassUniforms(uniforms)
    } else {
      this.updateSinglePassUniforms(uniforms)
    }
    // A param can drive alpha (e.g. an opacity slider), so re-probe — throttled in
    // maybeProbeAlpha so a drag doesn't cause a readback storm.
    this.needsAlphaProbe = true
    this.requestRender()
  }

  private updateSinglePassUniforms(uniforms: Array<{ name: string; value: number | number[] }>): void {
    if (!this.uniformLayout || !this.uniformFloat32 || !this.uniformBuffer) return

    for (const { name, value } of uniforms) {
      const offset: number | undefined = this.uniformLayout.offsets.get(name)
      if (offset === undefined) continue

      const floatOffset = offset / 4
      if (typeof value === 'number') {
        this.uniformFloat32[floatOffset] = value
      } else if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          this.uniformFloat32[floatOffset + i] = value[i]
        }
      }
    }

    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData!)
  }

  private updateMultiPassUniforms(uniforms: Array<{ name: string; value: number | number[] }>): void {
    const dirtyPasses = new Set<number>()

    for (const { name, value } of uniforms) {
      const passIndices = this.uniformPassMap.get(name)
      if (!passIndices) continue

      for (const passIdx of passIndices) {
        const ps = this.passStates[passIdx]
        const offset = ps.uniformLayout.offsets.get(name)
        if (offset === undefined) continue

        const floatOffset = offset / 4
        if (typeof value === 'number') {
          ps.uniformFloat32[floatOffset] = value
        } else if (Array.isArray(value)) {
          for (let i = 0; i < value.length; i++) {
            ps.uniformFloat32[floatOffset + i] = value[i]
          }
        }
        dirtyPasses.add(passIdx)
      }
    }

    for (const passIdx of dirtyPasses) {
      const ps = this.passStates[passIdx]
      this.device.queue.writeBuffer(ps.uniformBuffer, 0, ps.uniformData)
    }
  }

  private writeSinglePassBuiltinUniforms(w: number, h: number, dpr: number, time: number): void {
    if (!this.uniformLayout || !this.uniformFloat32 || !this.uniformBuffer) return

    const set = (name: string, ...values: number[]) => {
      const offset = this.uniformLayout!.offsets.get(name)
      if (offset === undefined) return
      const base = offset / 4
      for (let i = 0; i < values.length; i++) {
        this.uniformFloat32![base + i] = values[i]
      }
    }

    set('u_time', time)
    set('u_resolution', w, h)
    set('u_dpr', dpr)
    set('u_frame_scale', dpr)
    set('u_ref_size', WebGPUShaderRenderer.REFERENCE_SIZE)
    set('u_viewport', w, h)
    set('u_anchor', this.anchor[0], this.anchor[1])
    set('u_mouse', this.pointer.x, this.pointer.y)
    set('u_mouse_vel', this.pointer.vx, this.pointer.vy)
    set('u_mouse_active', pointerPresence(this.pointer))
    set('u_mouse_pressure', pointerPressure(this.pointer))

    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData!)
  }

  private writeMultiPassBuiltinUniforms(w: number, h: number, dpr: number, time: number): void {
    const sizes = this.passTargetSizes(w, h)
    for (let i = 0; i < this.passStates.length; i++) {
      const ps = this.passStates[i]
      const set = (name: string, ...values: number[]) => {
        const offset = ps.uniformLayout.offsets.get(name)
        if (offset === undefined) return
        const base = offset / 4
        for (let j = 0; j < values.length; j++) {
          ps.uniformFloat32[base + j] = values[j]
        }
      }

      // The LAST pass draws to the swap-chain texture, which is always full
      // canvas size regardless of what it declared.
      const isLast = i === this.passStates.length - 1
      const tw = isLast ? w : (sizes[i]?.width ?? w)
      const th = isLast ? h : (sizes[i]?.height ?? h)
      const tdpr = isLast ? dpr : (sizes[i]?.dpr ?? dpr)

      set('u_time', time)
      set('u_resolution', tw, th)
      set('u_dpr', tdpr)
      set('u_frame_scale', tdpr)
      set('u_ref_size', WebGPUShaderRenderer.REFERENCE_SIZE)
      set('u_viewport', tw, th)
      set('u_anchor', this.anchor[0], this.anchor[1])
      set('u_mouse', this.pointer.x, this.pointer.y)
      set('u_mouse_vel', this.pointer.vx, this.pointer.vy)
      set('u_mouse_active', pointerPresence(this.pointer))
      set('u_mouse_pressure', pointerPressure(this.pointer))

      this.device.queue.writeBuffer(ps.uniformBuffer, 0, ps.uniformData)
    }
  }

  // -----------------------------------------------------------------------
  // Image textures
  // -----------------------------------------------------------------------

  uploadImageTexture(samplerName: string, image: ImageSource): void {
    const [iw, ih] = imageSourceSize(image)
    if (!iw || !ih) return   // a video with no decoded frame yet

    // Canvas / ImageBitmap / video: copy straight from the source (synchronous, so a video
    // can be re-uploaded every frame). A same-size texture is rewritten IN PLACE, which
    // keeps every bind group valid — no rebuild per frame.
    const direct = !(typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement)
    if (direct) {
      const existing = this.imageTextures.get(samplerName)
      if (existing && existing.width === iw && existing.height === ih) {
        this.device.queue.copyExternalImageToTexture(
          { source: image as GPUCopyExternalImageSource, flipY: true },
          { texture: existing.texture },
          [iw, ih],
        )
        generateMipmaps(this.device, existing.texture, mipLevelCount(iw, ih))
        this.requestRender()
        return
      }
    }

    const existing = this.imageTextures.get(samplerName)
    if (existing) {
      existing.texture.destroy()
    }

    const levels = mipLevelCount(iw, ih)
    const texture = this.device.createTexture({
      size: [iw, ih],
      mipLevelCount: levels,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING |
             GPUTextureUsage.COPY_DST |
             GPUTextureUsage.RENDER_ATTACHMENT,
    })

    const finish = () => {
      // Fill the mip chain so minification (small canvas, or pixelate/reeded) is clean.
      generateMipmaps(this.device, texture, levels)

      const sampler = this.device.createSampler({
        minFilter: 'linear',
        magFilter: 'linear',
        mipmapFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      })

      this.imageTextures.set(samplerName, { texture, sampler, width: iw, height: ih })

      if (this.isMultiPass) {
        this.rebuildMultiPassBindGroups()
      } else {
        this.rebuildTextureBindGroup()
      }
      this.requestRender()
    }

    if (direct) {
      this.device.queue.copyExternalImageToTexture(
        { source: image as GPUCopyExternalImageSource, flipY: true },
        { texture },
        [iw, ih],
      )
      finish()
      return
    }

    createImageBitmap(image, { imageOrientation: 'flipY' }).then((bitmap) => {
      this.device.queue.copyExternalImageToTexture(
        { source: bitmap },
        { texture },
        [bitmap.width, bitmap.height],
      )
      finish()
    }).catch((err) => {
      console.error('[Sombra WebGPU] Image upload failed:', err)
    })
  }

  /**
   * Feed the Mouse node. Returns whether the compiled scene reads the pointer; when it
   * does not, nothing is stored and no frame is requested (zero cost when unused).
   */
  setPointer(p: PointerState): boolean {
    const reads = (l: UniformBufferLayout | null | undefined) =>
      !!l && (l.offsets.has('u_mouse') || l.offsets.has('u_mouse_vel') || l.offsets.has('u_mouse_active') || l.offsets.has('u_mouse_pressure'))
    const used = this.isMultiPass ? this.passStates.some((ps) => reads(ps.uniformLayout)) : reads(this.uniformLayout)
    if (!used) return false
    this.pointer = p
    this.requestRender()
    return true
  }

  deleteImageTexture(samplerName: string): void {
    const entry = this.imageTextures.get(samplerName)
    if (entry) {
      entry.texture.destroy()
      this.imageTextures.delete(samplerName)
      if (this.isMultiPass) {
        this.rebuildMultiPassBindGroups()
      } else {
        this.rebuildTextureBindGroup()
      }
    }
  }

  // -----------------------------------------------------------------------
  // Render
  // -----------------------------------------------------------------------

  render(): void {
    this.ensureContextConfigured()

    // Update canvas size
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * this.currentDprScale
    const displayWidth = Math.floor(this.canvas.clientWidth * dpr)
    const displayHeight = Math.floor(this.canvas.clientHeight * dpr)
    if (this.canvas.width !== displayWidth || this.canvas.height !== displayHeight) {
      this.canvas.width = displayWidth
      this.canvas.height = displayHeight
    }

    const time = this.timeSource ? this.timeSource() : (Date.now() - this.startTime) / 1000

    if (this.isMultiPass) {
      this.renderMultiPass(displayWidth, displayHeight, dpr, time)
    } else {
      this.renderSinglePass(displayWidth, displayHeight, dpr, time)
    }

    // After the real frame, probe the output's alpha if pending (throttled).
    this.maybeProbeAlpha(time)
  }

  captureThumbnail(): string | null {
    // Render and read back in the same tick: the swapchain texture is only
    // sampleable before it is presented, so a stale grab reads an empty surface.
    this.render()
    return captureCanvasThumbnail(this.canvas)?.dataUrl ?? null
  }

  private renderSinglePass(w: number, h: number, dpr: number, time: number): void {
    if (!this.pipeline || (this.singleReadsUniforms && !this.uniformBindGroup)) return

    this.writeSinglePassBuiltinUniforms(w, h, dpr, time)

    // Gate the ENTIRE capture (timestampWrites + resolve + copy + readback) on
    // no readback being in flight. While a mapAsync holds tsReadBuffer mapped,
    // a copyBufferToBuffer into it is a validation error that invalidates the
    // whole command buffer → the frame is dropped → the output strobes. When a
    // readback is pending, this frame renders with NO instrumentation at all.
    const useTs = this.tsActive && this.tsQuerySet !== null && this.tsPassCount === 1 && !this.tsMapPending

    const currentTexture = this.context.getCurrentTexture()
    const encoder = this.device.createCommandEncoder()
    const passDesc: GPURenderPassDescriptor = {
      colorAttachments: [{
        view: currentTexture.createView(),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: this.opaqueBackground ? { ...this.compositeBg, a: 1 } : { r: 0, g: 0, b: 0, a: 0 },
      }],
    }
    if (useTs) {
      passDesc.timestampWrites = {
        querySet: this.tsQuerySet!,
        beginningOfPassWriteIndex: 0,
        endOfPassWriteIndex: 1,
      }
    }
    const pass = encoder.beginRenderPass(passDesc)

    if (this.opaqueBackground && this.compositeChecker) this.drawChecker(pass, dpr)
    pass.setPipeline(this.pipeline)
    if (this.uniformBindGroup) pass.setBindGroup(0, this.uniformBindGroup)
    if (this.textureBindGroup) {
      pass.setBindGroup(1, this.textureBindGroup)
    }
    pass.setVertexBuffer(0, this.quadBuffer)
    pass.draw(6)
    pass.end()

    if (useTs) {
      encoder.resolveQuerySet(this.tsQuerySet!, 0, 2, this.tsResolveBuffer!, 0)
      encoder.copyBufferToBuffer(this.tsResolveBuffer!, 0, this.tsReadBuffer!, 0, 2 * 8)
    }

    this.device.queue.submit([encoder.finish()])
    this.frameCount++

    if (useTs) this.readbackTimestamps(1)
  }

  private renderMultiPass(w: number, h: number, dpr: number, time: number): void {
    if (this.passStates.length === 0) return

    // Ensure intermediate textures are allocated and correctly sized
    this.ensureIntermediateTextures(w, h)

    // Write built-in uniforms to all passes
    this.writeMultiPassBuiltinUniforms(w, h, dpr, time)

    const passCount = this.passStates.length
    // See renderSinglePass: gate the whole capture on no readback in flight so
    // a copyBufferToBuffer never targets a mapped tsReadBuffer (→ strobe).
    const useTs = this.tsActive && this.tsQuerySet !== null && this.tsPassCount === passCount && !this.tsMapPending

    const encoder = this.device.createCommandEncoder()

    for (let i = 0; i < this.passStates.length; i++) {
      const ps = this.passStates[i]
      const isLastPass = i === this.passStates.length - 1

      // Determine render target
      let targetView: GPUTextureView
      if (isLastPass) {
        targetView = this.context.getCurrentTexture().createView()
      } else {
        const slot = this.slotForPass(i)
        // SKIP the pass, do not abandon the frame. A non-final pass may legally
        // carry slot -1 — the compiler emits that for a pass nothing reads — and
        // a `break` here would drop the final canvas pass with it, leaving a
        // black canvas where WebGL2 (which `continue`s at the same point)
        // composites normally. Neither backend may diverge on the same plan.
        if (slot < 0 || slot >= this.intermediateTextures.length) continue
        targetView = this.intermediateTextures[slot].createView()
      }

      const passDesc: GPURenderPassDescriptor = {
        colorAttachments: [{
          view: targetView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: (isLastPass && this.opaqueBackground) ? { ...this.compositeBg, a: 1 } : { r: 0, g: 0, b: 0, a: 0 },
        }],
      }
      if (useTs) {
        passDesc.timestampWrites = {
          querySet: this.tsQuerySet!,
          beginningOfPassWriteIndex: 2 * i,
          endOfPassWriteIndex: 2 * i + 1,
        }
      }
      const pass = encoder.beginRenderPass(passDesc)

      if (isLastPass && this.opaqueBackground && this.compositeChecker) this.drawChecker(pass, dpr)
      pass.setPipeline(ps.pipeline)
      if (ps.uniformBindGroup) pass.setBindGroup(0, ps.uniformBindGroup)
      if (ps.textureBindGroup) {
        pass.setBindGroup(1, ps.textureBindGroup)
      }
      pass.setVertexBuffer(0, this.quadBuffer)
      pass.draw(6)
      pass.end()
    }

    if (useTs) {
      const n = 2 * passCount
      encoder.resolveQuerySet(this.tsQuerySet!, 0, n, this.tsResolveBuffer!, 0)
      encoder.copyBufferToBuffer(this.tsResolveBuffer!, 0, this.tsReadBuffer!, 0, n * 8)
    }

    this.device.queue.submit([encoder.finish()])
    this.frameCount++

    if (useTs) this.readbackTimestamps(passCount)
  }

  clear(): void {
    if (!this.device) return
    this.ensureContextConfigured()

    const encoder = this.device.createCommandEncoder()
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
      }],
    })
    pass.end()
    this.device.queue.submit([encoder.finish()])
    this.setAnimated(false)
  }

  // -----------------------------------------------------------------------
  // Animation / quality tier
  // -----------------------------------------------------------------------

  setAnimated(animated: boolean): void {
    if (this.animated === animated) return
    this.animated = animated
    if (animated) {
      this.currentDprScale = this.ANIMATED_DPR_SCALE
      this.startAnimation()
    } else {
      this.stopAnimation()
      this.currentDprScale = this.STATIC_DPR_SCALE
      this.requestRender()
    }
  }

  setAnimationSpeed(speed: number): void {
    this.lastAnimationSpeed = speed
    if (this.currentTier !== 'adaptive') return
    if (speed < 0.05) this.targetFps = 30
    else if (speed < 0.15) this.targetFps = 45
    else this.targetFps = 60
  }

  setQualityTier(tier: QualityTier): void {
    if (this.currentTier === tier) return
    this.currentTier = tier
    this.applyTier()
  }

  setAnchor(anchor: [number, number]): void {
    this.anchor = anchor
    this.requestRender()
  }

  /** Editor-only: set the preview background mode. checker/solid make the canvas
   *  opaque and paint the background into it (no transparent compositing over the
   *  page → no AMD flicker); see-through ('none') keeps the canvas transparent so
   *  the UI shows through. The alphaMode flip is applied on the next render.
   *  Embeds/viewer never call this and stay transparent (premultiplied). */
  setBackgroundComposite(bg: { mode: 'checker' | 'solid' | 'none'; color: string } | null): void {
    if (!bg) return
    this.opaqueBackground = bg.mode !== 'none'
    this.compositeChecker = bg.mode === 'checker'
    if (bg.mode === 'solid') this.compositeBg = parseCssRgb(bg.color) ?? SURFACE_RGB
    else if (bg.mode === 'checker') this.compositeBg = CHECKER_RGB
    else this.compositeBg = SURFACE_RGB
    // Apply the alphaMode flip now rather than waiting for the next render — the
    // reconfigure is deterministic and avoids a one-frame frame at the wrong
    // alphaMode. Safe: only the live renderer receives this call (the disposed
    // StrictMode twin is never wired up), and the context exists post-init.
    if (this.context) this.ensureContextConfigured()
    this.requestRender()
  }

  /** Draw the opaque transparency checker (checker mode) behind the shader. The
   *  square size is 10·dpr device px, so the tile matches the CSS PreviewBackdrop
   *  on every display. Nulled resources rebuild lazily after device loss. */
  private drawChecker(pass: GPURenderPassEncoder, dpr: number): void {
    const pipeline = this.ensureCheckerPipeline()
    this.device.queue.writeBuffer(this.checkerUniformBuffer!, 0, new Float32Array([10 * dpr, 0, 0, 0]))
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, this.checkerBindGroup!)
    pass.setVertexBuffer(0, this.quadBuffer)
    pass.draw(6)
  }

  /** Lazily build the checker-fill pipeline (opaque, no blend) plus its
   *  squarePx uniform + bind group. Nulled on device loss so it rebuilds. */
  private ensureCheckerPipeline(): GPURenderPipeline {
    if (!this.checkerPipeline) {
      const module = this.device.createShaderModule({ code: CHECKER_WGSL })
      this.checkerPipeline = this.device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs_main', buffers: [VERTEX_BUFFER_LAYOUT] },
        fragment: { module, entryPoint: 'fs_main', targets: [{ format: this.canvasFormat }] },
        primitive: { topology: 'triangle-list' },
      })
      this.checkerUniformBuffer = this.device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      })
      this.checkerBindGroup = this.device.createBindGroup({
        layout: this.checkerPipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.checkerUniformBuffer } }],
      })
    }
    return this.checkerPipeline
  }

  // -----------------------------------------------------------------------
  // Output alpha probe
  // -----------------------------------------------------------------------

  /** Run a pending alpha probe (throttled) after a real frame. Fire-and-forget:
   *  the readback resolves async and calls back with the result. */
  private maybeProbeAlpha(time: number): void {
    if (!this.needsAlphaProbe || this.probing || !this.outputAlphaCallback) return
    const ready = this.isMultiPass ? this.passStates.length > 0 : !!this.pipeline
    if (!ready) return
    const now = Date.now()
    if (now - this.lastAlphaProbeAt < WebGPUShaderRenderer.ALPHA_PROBE_THROTTLE_MS) return

    this.needsAlphaProbe = false
    this.lastAlphaProbeAt = now
    this.probing = true
    this.probeOutputAlpha(time)
      .then((hasAlpha) => { this.outputAlphaCallback?.(hasAlpha) })
      .catch(() => { /* device lost / mapping failed — leave last value */ })
      .finally(() => { this.probing = false })
  }

  private ensureProbeResources(size: number): void {
    if (!this.probeTexture) {
      this.probeTexture = this.device.createTexture({
        size: [size, size],
        format: this.canvasFormat,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      })
    }
    if (!this.probeReadBuffer) {
      this.probeReadBuffer = this.device.createBuffer({
        size: WebGPUShaderRenderer.ALPHA_PROBE_BYTES_PER_ROW * size,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      })
    }
  }

  /**
   * Re-render the final pass to a tiny offscreen target with a transparent clear
   * and read back the minimum alpha. Reuses the live pipeline + bind groups; only
   * the built-in uniforms are rewritten to the probe resolution (so auto_uv spans
   * the whole frame) — params stay as-is. The shared uniform buffer is written per
   * submit in queue order, so the concurrent main frames stay correct.
   * Returns true if any sampled pixel has alpha < ~1.
   */
  private async probeOutputAlpha(time: number): Promise<boolean> {
    const SIZE = WebGPUShaderRenderer.ALPHA_PROBE_SIZE
    const bytesPerRow = WebGPUShaderRenderer.ALPHA_PROBE_BYTES_PER_ROW
    this.ensureProbeResources(SIZE)
    const tex = this.probeTexture
    const buf = this.probeReadBuffer
    if (!tex || !buf) return true

    let pipeline: GPURenderPipeline | null
    let uniformBindGroup: GPUBindGroup | null
    let readsUniforms: boolean
    let textureBindGroup: GPUBindGroup | null
    if (this.isMultiPass) {
      this.writeMultiPassBuiltinUniforms(SIZE, SIZE, 1, time)
      const last = this.passStates[this.passStates.length - 1]
      pipeline = last?.pipeline ?? null
      uniformBindGroup = last?.uniformBindGroup ?? null
      readsUniforms = last?.readsUniforms ?? true
      textureBindGroup = last?.textureBindGroup ?? null
    } else {
      this.writeSinglePassBuiltinUniforms(SIZE, SIZE, 1, time)
      pipeline = this.pipeline
      uniformBindGroup = this.uniformBindGroup
      readsUniforms = this.singleReadsUniforms
      textureBindGroup = this.textureBindGroup
    }
    if (!pipeline || (readsUniforms && !uniformBindGroup)) return true // can't probe → assume alpha (safe)

    const encoder = this.device.createCommandEncoder()
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: tex.createView(),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
      }],
    })
    pass.setPipeline(pipeline)
    if (uniformBindGroup) pass.setBindGroup(0, uniformBindGroup)
    if (textureBindGroup) pass.setBindGroup(1, textureBindGroup)
    pass.setVertexBuffer(0, this.quadBuffer)
    pass.draw(6)
    pass.end()
    encoder.copyTextureToBuffer(
      { texture: tex },
      { buffer: buf, bytesPerRow, rowsPerImage: SIZE },
      { width: SIZE, height: SIZE },
    )
    this.device.queue.submit([encoder.finish()])

    await buf.mapAsync(GPUMapMode.READ)
    let minAlpha = 255
    try {
      const data = new Uint8Array(buf.getMappedRange())
      for (let row = 0; row < SIZE; row++) {
        const base = row * bytesPerRow
        for (let col = 0; col < SIZE; col++) {
          const a = data[base + col * 4 + 3]
          if (a < minAlpha) minAlpha = a
        }
      }
    } finally {
      buf.unmap()
    }
    return minAlpha < 250 // < ~0.98 ⇒ output carries transparency
  }

  private applyTier(): void {
    switch (this.currentTier) {
      case 'adaptive':
        this.ANIMATED_DPR_SCALE = 0.75
        this.STATIC_DPR_SCALE = 1.0
        this.setAnimationSpeed(this.lastAnimationSpeed)
        break
      case 'low':
        this.ANIMATED_DPR_SCALE = 0.5
        this.STATIC_DPR_SCALE = 0.5
        this.targetFps = 30
        break
      case 'medium':
        this.ANIMATED_DPR_SCALE = 0.75
        this.STATIC_DPR_SCALE = 0.75
        this.targetFps = 45
        break
      case 'high':
        this.ANIMATED_DPR_SCALE = 1.0
        this.STATIC_DPR_SCALE = 1.0
        this.targetFps = 60
        break
    }
    this.currentDprScale = this.animated ? this.ANIMATED_DPR_SCALE : this.STATIC_DPR_SCALE
    if (this.isMultiPass) this.resizeIntermediateTextures()
    this.requestRender()
  }

  notifyChange(): void {
    if (!this.animated) return
    // Defensive only: while animating, the animated scale is what should be in
    // force. Nothing should be able to leave it at STATIC now, but restoring it
    // here is free and the resize is covered downstream.
    if (this.currentDprScale !== this.ANIMATED_DPR_SCALE) {
      this.currentDprScale = this.ANIMATED_DPR_SCALE
    }
    // There used to be a 2s "snap to static DPR" here: it raised the scale,
    // resized the intermediates, rendered ONE crisp frame, then reverted and
    // resized again WITHOUT re-rendering. Because it only ran while `animated` was
    // true, the animation loop overwrote that frame immediately — so it could never
    // deliver a crisp frame, and it could not be repaired by dropping the revert
    // either (that just leaves the scale raised while animating). All it actually
    // did was one wasted full-resolution multi-pass render plus two full
    // destroy/recreate cycles of the intermediate pool every 2 seconds, and an
    // intermittent one-frame flash when the loop skipped the following rAF.
    // Crispness on settle is already handled: setAnimated(false) restores
    // STATIC_DPR_SCALE and re-renders.
  }

  requestRender(): void {
    if (this.animated || this.renderRequested) return
    this.renderRequested = true
    requestAnimationFrame(() => {
      this.renderRequested = false
      this.render()
    })
  }

  markAllDirty(): void {
    // For multi-pass: forces re-render of all passes on next frame.
    // Since we currently render all passes every frame anyway, this is a no-op.
    // When dirty propagation is added, this will set all pass dirty flags.
    this.requestRender()
  }

  // -----------------------------------------------------------------------
  // Animation loop
  // -----------------------------------------------------------------------

  startAnimation(): void {
    // Idempotent. A second call while a loop runs used to stack another rAF
    // chain, and stopAnimation() cancels only the latest id — so the first
    // chain kept rendering after a stop.
    if (this.animationFrameId !== null) return
    this.lastFrameTime = performance.now()
    const animate = (timestamp: number) => {
      const elapsed = timestamp - this.lastFrameTime
      const interval = 1000 / this.targetFps
      if (elapsed >= interval) {
        this.lastFrameTime = timestamp - (elapsed % interval)
        this.render()
      }
      this.animationFrameId = requestAnimationFrame(animate)
    }
    this.animationFrameId = requestAnimationFrame(animate)
  }

  /** Embed player only: render() reads u_time from fn() instead of the wall
   *  clock; null restores the wall clock. The editor and viewer never call it. */
  setTimeSource(fn: (() => number) | null): void {
    this.timeSource = fn
  }

  stopAnimation(): void {
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId)
      this.animationFrameId = null
    }
  }
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const VERTEX_BUFFER_LAYOUT: GPUVertexBufferLayout = {
  arrayStride: 8,
  attributes: [{
    shaderLocation: 0,
    offset: 0,
    format: 'float32x2',
  }],
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

/** Simple string hash for pipeline cache keys. */
function simpleHash(str: string): string {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash |= 0
  }
  return hash.toString(36)
}
