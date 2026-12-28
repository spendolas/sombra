/**
 * Offscreen WebGPU renderer for per-node preview thumbnails.
 *
 * Uses the shared GPUDevice from the main renderer. Renders to an 80×80
 * GPUTexture, copies to a staging buffer, and reads back as ImageBitmap.
 *
 * Supports single-pass and multi-pass previews — one intermediate texture per
 * non-final pass, never ping-pong: relay passes can read non-adjacent passes,
 * which ping-pong (index % 2) would alias into GL/GPU feedback loops.
 */

import type { PreviewRenderer as IPreviewRenderer, UniformUpload } from '../renderer/types'
import type { UniformBufferLayout, TextureBinding } from '../compiler/ir/wgsl-assembler'
import { passTargetSize, type PassTargetSize } from '../renderer/pass-size'
import { declaresUniformBinding } from '../renderer/uniform-binding'
import { getPreviewSize, previewDprFor } from '../renderer/preview-size'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Row pitch for a readback of `size` px: 4 bytes/px, padded to 256 (WebGPU copy rule). */
const bytesPerRowFor = (size: number) => Math.ceil(size * 4 / 256) * 256

/** Frozen reference size — must match the main renderer's REFERENCE_SIZE. */
const REFERENCE_SIZE = 512

/** Roomy enough that a deep animated chain never recompiles shaders per frame. */
const MAX_PIPELINE_CACHE = 256

// ---------------------------------------------------------------------------
// WGSL preview pass data (richer than PreviewPassSource)
// ---------------------------------------------------------------------------

export interface WGSLPreviewPass {
  shaderCode: string
  uniformLayout: UniformBufferLayout
  textureBindings: TextureBinding[]
  inputTextures: Array<{ passIndex: number; samplerName: string }>
  userUniforms: UniformUpload[]
  /**
   * Target scale for this pass, relative to the preview raster size. Mirrors
   * RenderPass.resolution so a thumbnail matches what the main canvas shows.
   */
  resolution?: number
}

// ---------------------------------------------------------------------------
// Vertex shader (same fullscreen quad as main renderer)
// ---------------------------------------------------------------------------

const VERTEX_SHADER = `
struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) v_uv: vec2f,
}

@vertex
fn vs_main(@location(0) a_position: vec2f) -> VertexOutput {
  var out: VertexOutput;
  out.v_uv = a_position * 0.5 + 0.5;
  out.position = vec4f(a_position, 0.0, 1.0);
  return out;
}
`

const VERTEX_BUFFER_LAYOUT: GPUVertexBufferLayout = {
  arrayStride: 8,
  attributes: [{
    shaderLocation: 0,
    offset: 0,
    format: 'float32x2',
  }],
}

// ---------------------------------------------------------------------------
// Pipeline cache entry
// ---------------------------------------------------------------------------

interface PipelineCacheEntry {
  pipeline: GPURenderPipeline
  lastUsed: number
}

// ---------------------------------------------------------------------------
// Per-pass GPU state for multi-pass preview
// ---------------------------------------------------------------------------

interface PreviewPassState {
  pipeline: GPURenderPipeline
  uniformBuffer: GPUBuffer
  uniformData: ArrayBuffer
  uniformFloat32: Float32Array
  uniformLayout: UniformBufferLayout
  textureBindingsMeta: TextureBinding[]
  /** Null when the module declares no group 0 (see declaresUniformBinding). */
  uniformBindGroup: GPUBindGroup | null
  textureBindGroup: GPUBindGroup | null
  inputTextures: Array<{ passIndex: number; samplerName: string }>
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

export class WebGPUPreviewRenderer implements IPreviewRenderer {
  readonly backend = 'webgpu' as const

  private device: GPUDevice
  private quadBuffer!: GPUBuffer
  private vertexShaderModule!: GPUShaderModule
  /** Current raster edge (device px); follows the screen DPR via syncSize(). */
  private size = getPreviewSize()
  private get dpr() { return previewDprFor(this.size) }
  private get bytesPerRow() { return bytesPerRowFor(this.size) }
  private renderTexture!: GPUTexture
  private stagingBuffer!: GPUBuffer
  private pipelineCache = new Map<string, PipelineCacheEntry>()
  private cacheOrder: string[] = []
  private startTime = Date.now()

  // Render lock — only one render can use the staging buffer at a time.
  // Each render awaits this promise before starting, then replaces it.
  private renderLock: Promise<void> = Promise.resolve()

  /** Resolves image-node textures uploaded to the main renderer (shared device). */
  private imageTextureProvider: ((samplerName: string) => { texture: GPUTexture; sampler: GPUSampler } | null) | null = null

  constructor(device: GPUDevice) {
    this.device = device
  }

  setImageTextureProvider(provider: (samplerName: string) => { texture: GPUTexture; sampler: GPUSampler } | null): void {
    this.imageTextureProvider = provider
  }

  async init(): Promise<void> {
    // Fullscreen quad vertex buffer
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

    // Shared vertex shader module
    this.vertexShaderModule = this.device.createShaderModule({ code: VERTEX_SHADER })

    this.allocateTargets()
  }

  /** Render target + CPU-readback staging buffer for the current raster edge. */
  private allocateTargets(): void {
    this.renderTexture?.destroy()
    this.stagingBuffer?.destroy()
    this.renderTexture = this.device.createTexture({
      size: [this.size, this.size],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    })
    this.stagingBuffer = this.device.createBuffer({
      size: this.bytesPerRow * this.size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    })
  }

  /**
   * Follow the screen's DPR. Called under the render lock, so no render is
   * mid-flight on the buffers being replaced.
   */
  private syncSize(): void {
    const want = getPreviewSize()
    if (want === this.size) return
    this.size = want
    this.allocateTargets()
  }

  /**
   * No-op for WebGPU — preview uses DPR-derived size and REFERENCE_SIZE.
   */
  setMainResolution(): void {
    // No-op — preview uses DPR-derived size and REFERENCE_SIZE
  }

  // -----------------------------------------------------------------------
  // GLSL-compatible interface (for backward compat — scheduler delegates)
  // -----------------------------------------------------------------------

  /**
   * Render a single-pass preview from GLSL fragment shader.
   * This path is NOT used when the scheduler knows we're WebGPU —
   * it calls renderWGSLPreview() directly. Kept for interface compliance.
   */
  async renderPreview(): Promise<ImageBitmap | null> {
    // WebGPU preview renderer only supports WGSL path via renderWGSLPreview()
    console.warn('[WebGPU preview] renderPreview() called with GLSL — use renderWGSLPreview()')
    return null
  }

  /**
   * Multi-pass GLSL preview — not supported, use renderWGSLPreview().
   */
  async renderMultiPassPreview(): Promise<ImageBitmap | null> {
    console.warn('[WebGPU preview] renderMultiPassPreview() called with GLSL — use renderWGSLPreview()')
    return null
  }

  // -----------------------------------------------------------------------
  // WGSL preview path (called by scheduler when backend is 'webgpu')
  // -----------------------------------------------------------------------

  /**
   * Render a WGSL preview (single or multi-pass) and return an ImageBitmap.
   */
  async renderWGSLPreview(passes: WGSLPreviewPass[]): Promise<ImageBitmap | null> {
    if (passes.length === 0) return null

    // Serialize renders — only one can use the staging buffer at a time
    const prevLock = this.renderLock
    let unlock: () => void
    this.renderLock = new Promise(resolve => { unlock = resolve })

    try {
      await prevLock
      this.syncSize()
      if (passes.length === 1) {
        return await this.renderSinglePassWGSL(passes[0])
      }
      return await this.renderMultiPassWGSL(passes)
    } catch (e) {
      console.warn('[WebGPU preview] render error:', e instanceof Error ? e.message : e)
      return null
    } finally {
      unlock!()
    }
  }

  // -----------------------------------------------------------------------
  // Single-pass WGSL render
  // -----------------------------------------------------------------------

  private async renderSinglePassWGSL(pass: WGSLPreviewPass): Promise<ImageBitmap | null> {
    const pipeline = await this.getOrCreatePipeline(pass.shaderCode)
    if (!pipeline) return null

    // Create uniform buffer and write values
    const uniformBuffer = this.createPassUniformBuffer(pass.uniformLayout)
    const uniformFloat32 = new Float32Array(new ArrayBuffer(pass.uniformLayout.totalSize))
    this.writeBuiltinUniforms(uniformFloat32, pass.uniformLayout)
    this.writeUserUniforms(uniformFloat32, pass.uniformLayout, pass.userUniforms)
    this.device.queue.writeBuffer(uniformBuffer, 0, uniformFloat32.buffer)

    // Create bind groups — group 0 only when the module declares it.
    const uniformBindGroup = declaresUniformBinding(pass.shaderCode)
      ? this.device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
        })
      : null

    // Image-node textures (group 1) — shader declares them, so the draw is
    // invalid without a complete bind group. Texture may not be uploaded yet
    // (async decode on the main renderer) — bail gracefully, scheduler retries.
    let textureBindGroup: GPUBindGroup | null = null
    if (pass.textureBindings.length > 0) {
      const entries: GPUBindGroupEntry[] = []
      for (const binding of pass.textureBindings) {
        const img = this.imageTextureProvider?.(binding.samplerName)
        if (!img) { uniformBuffer.destroy(); return null }
        entries.push({ binding: binding.textureBinding, resource: img.texture.createView() })
        entries.push({ binding: binding.samplerBinding, resource: img.sampler })
      }
      try {
        textureBindGroup = this.device.createBindGroup({
          layout: pipeline.getBindGroupLayout(1),
          entries,
        })
      } catch {
        uniformBuffer.destroy()
        return null
      }
    }

    // Render
    const encoder = this.device.createCommandEncoder()
    const renderPass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this.renderTexture.createView(),
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
      }],
    })

    renderPass.setPipeline(pipeline)
    if (uniformBindGroup) renderPass.setBindGroup(0, uniformBindGroup)
    if (textureBindGroup) renderPass.setBindGroup(1, textureBindGroup)
    renderPass.setVertexBuffer(0, this.quadBuffer)
    renderPass.draw(6)
    renderPass.end()

    // Readback
    const bitmap = await this.readbackTexture(encoder)

    // Cleanup per-render uniform buffer
    uniformBuffer.destroy()

    return bitmap
  }

  // -----------------------------------------------------------------------
  // Multi-pass WGSL render
  // -----------------------------------------------------------------------

  private async renderMultiPassWGSL(passes: WGSLPreviewPass[]): Promise<ImageBitmap | null> {
    // Preview floors at 4px rather than the main renderer's 1px: a 1x1
    // intermediate carries no usable signal at thumbnail scale, and previews are
    // advisory. Deliberate divergence from the main renderers. The last pass's
    // entry here is computed but never used — it always keeps the full
    // preview readback target below.
    const sizes = passes.map((p) =>
      passTargetSize(p.resolution, this.size, this.size, this.dpr, this.size * 4, 4))

    // Allocate one intermediate texture per non-final pass (no ping-pong —
    // relay passes can read from non-adjacent passes, causing read-write
    // conflicts), each at that pass's own target size.
    const numIntermediate = passes.length - 1
    const intermediateTextures: GPUTexture[] = []
    for (let i = 0; i < numIntermediate; i++) {
      intermediateTextures.push(this.device.createTexture({
        size: [sizes[i].width, sizes[i].height],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      }))
    }
    const intermediateSampler = numIntermediate > 0 ? this.device.createSampler({
      magFilter: 'linear', minFilter: 'linear',
      addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
    }) : null

    const time = (Date.now() - this.startTime) / 1000
    const passStates: PreviewPassState[] = []

    // Build pass states
    for (let i = 0; i < passes.length; i++) {
      const pass = passes[i]
      const isLastPass = i === passes.length - 1
      const pipeline = await this.getOrCreatePipeline(pass.shaderCode)
      if (!pipeline) {
        // Cleanup already-created buffers
        for (const ps of passStates) ps.uniformBuffer.destroy()
        return null
      }

      const uniformBuffer = this.createPassUniformBuffer(pass.uniformLayout)
      const uniformData = new ArrayBuffer(pass.uniformLayout.totalSize)
      const uniformFloat32 = new Float32Array(uniformData)
      // Last pass is pinned to the full preview readback target —
      // it's the texture that gets read back, and a multiPass node's last
      // sub-pass can share this RenderPass, so its own declared scale must
      // not be allowed to shrink it.
      this.writeBuiltinUniforms(uniformFloat32, pass.uniformLayout, time, isLastPass ? undefined : sizes[i])
      this.writeUserUniforms(uniformFloat32, pass.uniformLayout, pass.userUniforms)
      this.device.queue.writeBuffer(uniformBuffer, 0, uniformData)

      const uniformBindGroup = declaresUniformBinding(pass.shaderCode)
        ? this.device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
          })
        : null

      // Build texture bind group: inter-pass textures + image-node textures.
      // The shader's group(1) layout requires EVERY declared binding — a
      // partial bind group is invalid, so bail if anything is unresolvable
      // (e.g. image not uploaded yet; scheduler retries later).
      let textureBindGroup: GPUBindGroup | null = null
      if (pass.textureBindings.length > 0) {
        const entries: GPUBindGroupEntry[] = []
        let complete = true
        for (const binding of pass.textureBindings) {
          const passInput = pass.inputTextures.find(it => it.samplerName === binding.samplerName)
          if (passInput && passInput.passIndex < intermediateTextures.length) {
            entries.push({
              binding: binding.textureBinding,
              resource: intermediateTextures[passInput.passIndex].createView(),
            })
            entries.push({
              binding: binding.samplerBinding,
              resource: intermediateSampler!,
            })
            continue
          }
          const img = this.imageTextureProvider?.(binding.samplerName)
          if (img) {
            entries.push({ binding: binding.textureBinding, resource: img.texture.createView() })
            entries.push({ binding: binding.samplerBinding, resource: img.sampler })
            continue
          }
          complete = false
          break
        }
        if (!complete) {
          for (const ps of passStates) ps.uniformBuffer.destroy()
          uniformBuffer.destroy()
          for (const t of intermediateTextures) t.destroy()
          return null
        }
        if (entries.length > 0) {
          try {
            textureBindGroup = this.device.createBindGroup({
              layout: pipeline.getBindGroupLayout(1),
              entries,
            })
          } catch {
            textureBindGroup = null
          }
        }
      }

      passStates.push({
        pipeline,
        uniformBuffer,
        uniformData,
        uniformFloat32,
        uniformLayout: pass.uniformLayout,
        textureBindingsMeta: pass.textureBindings,
        uniformBindGroup,
        textureBindGroup,
        inputTextures: pass.inputTextures,
      })
    }

    // Render all passes
    const encoder = this.device.createCommandEncoder()

    for (let i = 0; i < passStates.length; i++) {
      const ps = passStates[i]
      const isLastPass = i === passStates.length - 1

      // Determine render target
      let targetView: GPUTextureView
      if (isLastPass) {
        targetView = this.renderTexture.createView()
      } else {
        targetView = intermediateTextures[i].createView()
      }

      const renderPass = encoder.beginRenderPass({
        colorAttachments: [{
          view: targetView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        }],
      })

      renderPass.setPipeline(ps.pipeline)
      if (ps.uniformBindGroup) renderPass.setBindGroup(0, ps.uniformBindGroup)
      if (ps.textureBindGroup) {
        renderPass.setBindGroup(1, ps.textureBindGroup)
      }
      renderPass.setVertexBuffer(0, this.quadBuffer)
      renderPass.draw(6)
      renderPass.end()
    }

    // Readback from the render texture (last pass wrote here)
    const bitmap = await this.readbackTexture(encoder)

    // Cleanup per-render resources
    for (const ps of passStates) ps.uniformBuffer.destroy()
    for (const tex of intermediateTextures) tex.destroy()

    return bitmap
  }

  // -----------------------------------------------------------------------
  // Uniform helpers
  // -----------------------------------------------------------------------

  private createPassUniformBuffer(layout: UniformBufferLayout): GPUBuffer {
    return this.device.createBuffer({
      size: layout.totalSize,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
  }

  private writeBuiltinUniforms(
    float32: Float32Array,
    layout: UniformBufferLayout,
    time?: number,
    target?: PassTargetSize,
  ): void {
    const t = time ?? (Date.now() - this.startTime) / 1000
    const tw = target?.width ?? this.size
    const th = target?.height ?? this.size
    const tdpr = target?.dpr ?? this.dpr

    const set = (name: string, ...values: number[]) => {
      const offset = layout.offsets.get(name)
      if (offset === undefined) return
      const base = offset / 4
      for (let i = 0; i < values.length; i++) {
        float32[base + i] = values[i]
      }
    }

    set('u_time', t)
    set('u_resolution', tw, th)
    set('u_ref_size', REFERENCE_SIZE)
    set('u_dpr', tdpr)
    set('u_frame_scale', tdpr)
    set('u_viewport', tw, th)
    // Thumbnails show what a present pointer does; without one a Field on it would be blank.
    set('u_mouse', 0.5, 0.5)
    set('u_mouse_active', 1)
    set('u_mouse_pressure', 1)
    set('u_anchor', 0.5, 0.5)
  }

  private writeUserUniforms(
    float32: Float32Array,
    layout: UniformBufferLayout,
    uniforms: UniformUpload[],
  ): void {
    for (const u of uniforms) {
      const offset = layout.offsets.get(u.name)
      if (offset === undefined) continue
      const base = offset / 4
      if (typeof u.value === 'number') {
        float32[base] = u.value
      } else if (Array.isArray(u.value)) {
        for (let i = 0; i < u.value.length; i++) {
          float32[base + i] = u.value[i]
        }
      }
    }
  }

  // -----------------------------------------------------------------------
  // Texture readback
  // -----------------------------------------------------------------------

  private async readbackTexture(encoder: GPUCommandEncoder): Promise<ImageBitmap | null> {
    // A rejected draw throws nothing: the submit is dropped whole, copy
    // included, and the shared staging buffer still holds the PREVIOUS node's
    // pixels. Catch the rejection so they are never returned as this node's.
    // Push and pop sit in one synchronous stretch, so on this shared device the
    // scope cannot swallow the main renderer's errors.
    this.device.pushErrorScope('validation')
    encoder.copyTextureToBuffer(
      { texture: this.renderTexture },
      { buffer: this.stagingBuffer, bytesPerRow: this.bytesPerRow },
      [this.size, this.size],
    )

    this.device.queue.submit([encoder.finish()])
    const rejected = await this.device.popErrorScope()
    if (rejected) {
      console.warn('[WebGPU preview] draw rejected:', rejected.message)
      return null
    }

    await this.stagingBuffer.mapAsync(GPUMapMode.READ)
    const mapped = new Uint8Array(this.stagingBuffer.getMappedRange())

    // Strip row padding: copy this.size*4 bytes from each this.bytesPerRow-byte row
    // WebGPU Y=0 is top → no flip needed (unlike WebGL2)
    const pixels = new Uint8ClampedArray(this.size * this.size * 4)
    for (let y = 0; y < this.size; y++) {
      pixels.set(
        mapped.subarray(y * this.bytesPerRow, y * this.bytesPerRow + this.size * 4),
        y * this.size * 4,
      )
    }

    this.stagingBuffer.unmap()

    const imageData = new ImageData(pixels, this.size, this.size)
    return createImageBitmap(imageData)
  }

  // -----------------------------------------------------------------------
  // Pipeline cache
  // -----------------------------------------------------------------------

  private async getOrCreatePipeline(shaderCode: string): Promise<GPURenderPipeline | null> {
    const cached = this.pipelineCache.get(shaderCode)
    if (cached) {
      cached.lastUsed = Date.now()
      // Move to end of LRU
      const idx = this.cacheOrder.indexOf(shaderCode)
      if (idx !== -1) {
        this.cacheOrder.splice(idx, 1)
        this.cacheOrder.push(shaderCode)
      }
      return cached.pipeline
    }

    // Compile pipeline
    try {
      const fragmentModule = this.device.createShaderModule({ code: shaderCode })

      const pipeline = await this.device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: {
          module: this.vertexShaderModule,
          entryPoint: 'vs_main',
          buffers: [VERTEX_BUFFER_LAYOUT],
        },
        fragment: {
          module: fragmentModule,
          entryPoint: 'fs_main',
          targets: [{ format: 'rgba8unorm' }],
        },
        primitive: { topology: 'triangle-list' },
      })

      // LRU eviction
      if (this.cacheOrder.length >= MAX_PIPELINE_CACHE) {
        const evict = this.cacheOrder.shift()!
        this.pipelineCache.delete(evict)
      }

      this.pipelineCache.set(shaderCode, { pipeline, lastUsed: Date.now() })
      this.cacheOrder.push(shaderCode)
      return pipeline
    } catch (e) {
      console.warn('[WebGPU preview] pipeline compile error:', e instanceof Error ? e.message : e)
      return null
    }
  }

  // -----------------------------------------------------------------------
  // Cleanup
  // -----------------------------------------------------------------------

  dispose(): void {
    this.pipelineCache.clear()
    this.cacheOrder = []
    this.renderTexture?.destroy()
    this.stagingBuffer?.destroy()
    this.quadBuffer?.destroy()
  }
}
