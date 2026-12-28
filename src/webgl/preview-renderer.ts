/**
 * Offscreen WebGL2 renderer for per-node preview thumbnails.
 * Uses a single offscreen canvas + FBO to render subgraph shaders
 * and read pixels back as ImageBitmaps for zero-copy canvas display.
 */

import type { PreviewRenderer as IPreviewRenderer } from '../renderer/types'
import { passTargetSize } from '../renderer/pass-size'
import { getPreviewSize, previewDprFor } from '../renderer/preview-size'

const VERTEX_SHADER = `#version 300 es
precision highp float;

in vec2 a_position;
out vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`


/** Frozen reference size — must match the main renderer's REFERENCE_SIZE. */
const REFERENCE_SIZE = 512

export interface UniformUpload {
  name: string
  value: number | number[]
}

export class WebGL2PreviewRenderer implements IPreviewRenderer {
  readonly backend = 'webgl2' as const

  private gl!: WebGL2RenderingContext
  private vao!: WebGLVertexArrayObject
  private fbo!: WebGLFramebuffer
  private fboTexture!: WebGLTexture
  private vertexShader!: WebGLShader
  private programCache = new Map<string, WebGLProgram>()
  private cacheOrder: string[] = []
  /** Roomy enough that a deep animated chain never recompiles shaders per frame. */
  private readonly MAX_CACHE = 256
  /** Current raster edge (device px); follows the screen DPR via syncSize(). */
  private size = getPreviewSize()
  private get dpr() { return previewDprFor(this.size) }
  private readBuf = new Uint8Array(this.size * this.size * 4)
  private startTime = Date.now()
  /** Reusable OffscreenCanvas for zero-copy ImageBitmap conversion (separate from WebGL canvas) */
  private canvas2d = new OffscreenCanvas(this.size, this.size)
  private ctx2d = this.canvas2d.getContext('2d')!

  async init(): Promise<void> {
    // Offscreen WebGL canvas (never added to DOM)
    const canvas = new OffscreenCanvas(this.size, this.size)
    const gl = canvas.getContext('webgl2')
    if (!gl) throw new Error('WebGL2 not supported for preview renderer')
    this.gl = gl

    // Quad VAO
    const vao = gl.createVertexArray()!
    gl.bindVertexArray(vao)
    const buf = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1,  1, -1, -1, 1,
      -1,  1,  1, -1,  1, 1,
    ]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)
    this.vao = vao

    // Compile the shared vertex shader once
    this.vertexShader = this.compileShader(gl.VERTEX_SHADER, VERTEX_SHADER)

    // FBO + texture
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.size, this.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    this.fboTexture = tex

    const fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.fbo = fbo
  }

  /**
   * Follow the screen's DPR: when the raster edge changes, reallocate the
   * readback buffer, the FBO texture and the bitmap canvas. Intermediate pass
   * FBOs are resized by ensurePassFBOs against the per-pass sizes.
   */
  private syncSize(): void {
    const want = getPreviewSize()
    if (want === this.size) return
    this.size = want
    const gl = this.gl
    this.readBuf = new Uint8Array(want * want * 4)
    this.canvas2d.width = want
    this.canvas2d.height = want
    gl.bindTexture(gl.TEXTURE_2D, this.fboTexture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, want, want, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.bindTexture(gl.TEXTURE_2D, null)
  }

  /**
   * Update the main canvas resolution so pixel-based uniforms
   * (e.g. ribWidth) compute the same UV fractions as the full render.
   */
  setMainResolution(_width: number, _height: number) {
    // No-op: preview now uses this.size for all uniforms
  }

  // Image-node textures. WebGL contexts can't share textures (unlike the
  // WebGPU preview, which reads the main renderer's GPUDevice via a
  // provider), so images are uploaded into this context separately.
  private imageTextures = new Map<string, WebGLTexture>()

  uploadImageTexture(samplerName: string, image: HTMLImageElement): void {
    const gl = this.gl
    if (gl.isContextLost()) return

    const existing = this.imageTextures.get(samplerName)
    if (existing) gl.deleteTexture(existing)

    const tex = gl.createTexture()
    if (!tex) return

    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.bindTexture(gl.TEXTURE_2D, null)

    this.imageTextures.set(samplerName, tex)
  }

  deleteImageTexture(samplerName: string): void {
    const gl = this.gl
    const tex = this.imageTextures.get(samplerName)
    if (tex) {
      if (!gl.isContextLost()) gl.deleteTexture(tex)
      this.imageTextures.delete(samplerName)
    }
  }

  /** Thumbnails show what a centred, present pointer does; without one a Field on it would be blank. */
  private setPointerAtRest(program: WebGLProgram): void {
    const gl = this.gl!
    const at = (name: string) => gl.getUniformLocation(program, name)
    gl.uniform2f(at('u_mouse'), 0.5, 0.5)
    gl.uniform1f(at('u_mouse_active'), 1)
    gl.uniform1f(at('u_mouse_pressure'), 1)
  }

  /**
   * True if the shader declares an image-node sampler (`u_*_image`) with no
   * texture uploaded yet. We scan the source rather than ACTIVE_UNIFORMS
   * because an empty image node declares the sampler but never samples it, so
   * the driver strips it from the active list — yet the node still renders its
   * gray placeholder, diverging from WebGPU (whose preview bails on the
   * unfilled binding and shows no thumbnail). Bailing here matches WebGPU;
   * invalidateNode() re-renders once the texture uploads. Pass-boundary
   * samplers are `u_passN_tex`, so `_image` uniquely identifies image nodes.
   */
  private hasMissingImageTexture(fragmentShader: string): boolean {
    const re = /\buniform\s+sampler2D\s+(u_\w+_image)\b/g
    let m: RegExpExecArray | null
    while ((m = re.exec(fragmentShader)) !== null) {
      if (!this.imageTextures.has(m[1])) return true
    }
    return false
  }

  /** Bind image textures whose sampler uniform exists in the program. Returns next free unit. */
  private bindImageTextures(program: WebGLProgram, startUnit: number): number {
    const gl = this.gl
    let unit = startUnit
    for (const [samplerName, tex] of this.imageTextures) {
      const loc = gl.getUniformLocation(program, samplerName)
      if (!loc) continue
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.uniform1i(loc, unit)
      unit++
    }
    return unit
  }

  /**
   * Render a fragment shader and return an ImageBitmap, or null on compile error.
   */
  async renderPreview(fragmentShader: string, uniforms: UniformUpload[]): Promise<ImageBitmap | null> {
    this.syncSize()
    const gl = this.gl

    // Get or compile program (LRU cache)
    let program = this.programCache.get(fragmentShader) ?? null
    if (program) {
      // Move to end of LRU order on hit
      const idx = this.cacheOrder.indexOf(fragmentShader)
      if (idx !== -1) {
        this.cacheOrder.splice(idx, 1)
        this.cacheOrder.push(fragmentShader)
      }
    } else {
      program = this.buildProgram(fragmentShader)
      if (!program) return null
      if (this.cacheOrder.length >= this.MAX_CACHE) {
        const evict = this.cacheOrder.shift()!
        const old = this.programCache.get(evict)
        if (old) gl.deleteProgram(old)
        this.programCache.delete(evict)
      }
      this.programCache.set(fragmentShader, program)
      this.cacheOrder.push(fragmentShader)
    }

    // Image texture may not be uploaded yet — bail, invalidateNode() retries.
    if (this.hasMissingImageTexture(fragmentShader)) return null

    gl.useProgram(program)

    // Upload built-in uniforms
    const uTime = gl.getUniformLocation(program, 'u_time')
    if (uTime) gl.uniform1f(uTime, (Date.now() - this.startTime) / 1000)

    const uRes = gl.getUniformLocation(program, 'u_resolution')
    if (uRes) gl.uniform2f(uRes, this.size, this.size)

    const uRefSize = gl.getUniformLocation(program, 'u_ref_size')
    if (uRefSize) gl.uniform1f(uRefSize, REFERENCE_SIZE)

    this.setPointerAtRest(program)

    const uDpr = gl.getUniformLocation(program, 'u_dpr')
    if (uDpr) gl.uniform1f(uDpr, this.dpr)

    const uFrameScale = gl.getUniformLocation(program, 'u_frame_scale')
    if (uFrameScale) gl.uniform1f(uFrameScale, this.dpr)

    const uVp = gl.getUniformLocation(program, 'u_viewport')
    if (uVp) gl.uniform2f(uVp, this.size, this.size)

    const uAnchor = gl.getUniformLocation(program, 'u_anchor')
    if (uAnchor) gl.uniform2f(uAnchor, 0.5, 0.5)

    // Upload user uniforms
    for (const u of uniforms) {
      const loc = gl.getUniformLocation(program, u.name)
      if (!loc) continue
      if (typeof u.value === 'number') {
        gl.uniform1f(loc, u.value)
      } else if (u.value.length === 2) {
        gl.uniform2f(loc, u.value[0], u.value[1])
      } else if (u.value.length === 3) {
        gl.uniform3f(loc, u.value[0], u.value[1], u.value[2])
      } else if (u.value.length === 4) {
        gl.uniform4f(loc, u.value[0], u.value[1], u.value[2], u.value[3])
      }
    }

    // Bind image-node textures (units from 0 — single pass has no input textures)
    this.bindImageTextures(program, 0)

    // Render to FBO
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.viewport(0, 0, this.size, this.size)
    gl.bindVertexArray(this.vao)
    gl.drawArrays(gl.TRIANGLES, 0, 6)

    // Read pixels
    gl.readPixels(0, 0, this.size, this.size, gl.RGBA, gl.UNSIGNED_BYTE, this.readBuf)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)

    // Convert to ImageBitmap via reusable OffscreenCanvas (zero PNG encoding)
    // WebGL reads bottom-up, so flip vertically
    const imageData = new ImageData(this.size, this.size)
    for (let y = 0; y < this.size; y++) {
      const srcRow = (this.size - 1 - y) * this.size * 4
      const dstRow = y * this.size * 4
      imageData.data.set(this.readBuf.subarray(srcRow, srcRow + this.size * 4), dstRow)
    }
    return this.renderToImageBitmap(imageData)
  }

  /**
   * Convert ImageData to ImageBitmap via a reusable OffscreenCanvas.
   * transferToImageBitmap() is synchronous and avoids PNG encoding entirely.
   */
  private renderToImageBitmap(imageData: ImageData): ImageBitmap {
    this.ctx2d.putImageData(imageData, 0, 0)
    return this.canvas2d.transferToImageBitmap()
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this.gl
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) || 'Unknown error'
      gl.deleteShader(shader)
      throw new Error(`Shader compile error: ${log}`)
    }
    return shader
  }

  private buildProgram(fragmentSource: string): WebGLProgram | null {
    const gl = this.gl
    let fragShader: WebGLShader
    try {
      fragShader = this.compileShader(gl.FRAGMENT_SHADER, fragmentSource)
    } catch (e) {
      console.warn('[preview-renderer] shader compile error:', e instanceof Error ? e.message : e)
      return null
    }

    const program = gl.createProgram()!
    gl.attachShader(program, this.vertexShader)
    gl.attachShader(program, fragShader)
    gl.linkProgram(program)
    gl.deleteShader(fragShader)

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('[preview-renderer] program link error:', gl.getProgramInfoLog(program))
      gl.deleteProgram(program)
      return null
    }

    return program
  }

  /**
   * Render a multi-pass preview chain. One FBO per intermediate pass, sized to
   * that pass's own RenderPass.resolution — relay passes read from
   * non-adjacent passes, so ping-pong (index % 2) aliases sources and creates
   * GL feedback loops. Mirrors the main renderer and the WebGPU preview
   * (commit f4aabdf). [P8]
   */
  async renderMultiPassPreview(
    passes: Array<{ fragmentShader: string; uniforms: UniformUpload[]; inputTextures: Record<string, number>; resolution?: number }>,
  ): Promise<ImageBitmap | null> {
    const gl = this.gl
    if (passes.length === 0) return null

    // Single pass → delegate to existing method
    if (passes.length === 1) {
      return this.renderPreview(passes[0].fragmentShader, passes[0].uniforms)
    }

    this.syncSize()

    // Preview floors at 4px rather than the main renderer's 1px: a 1x1
    // intermediate carries no usable signal at thumbnail scale, and previews are
    // advisory. Deliberate divergence from the main renderers.
    const sizes = passes.map((p) =>
      passTargetSize(p.resolution, this.size, this.size, this.dpr, this.size * 4, 4))
    // One FBO per intermediate pass (lazy, grows and is reused across calls),
    // each at its own pass's target size.
    this.ensurePassFBOs(sizes.slice(0, passes.length - 1))

    const time = (Date.now() - this.startTime) / 1000

    for (let i = 0; i < passes.length; i++) {
      const pass = passes[i]
      const isLast = i === passes.length - 1

      // Get or compile program (LRU cache)
      let program = this.programCache.get(pass.fragmentShader) ?? null
      if (program) {
        const idx = this.cacheOrder.indexOf(pass.fragmentShader)
        if (idx !== -1) {
          this.cacheOrder.splice(idx, 1)
          this.cacheOrder.push(pass.fragmentShader)
        }
      } else {
        program = this.buildProgram(pass.fragmentShader)
        if (!program) return null
        if (this.cacheOrder.length >= this.MAX_CACHE) {
          const evict = this.cacheOrder.shift()!
          const old = this.programCache.get(evict)
          if (old) gl.deleteProgram(old)
          this.programCache.delete(evict)
        }
        this.programCache.set(pass.fragmentShader, program)
        this.cacheOrder.push(pass.fragmentShader)
      }

      // Image texture may not be uploaded yet — bail, invalidateNode() retries.
      if (this.hasMissingImageTexture(pass.fragmentShader)) return null

      // Bind target: last pass → main FBO, intermediate → its own pass FBO
      let tw = this.size, th = this.size, tdpr = this.dpr
      if (isLast) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.passFBOs[i].framebuffer)
        tw = this.passFBOs[i].width
        th = this.passFBOs[i].height
        tdpr = sizes[i]?.dpr ?? this.dpr
      }

      gl.viewport(0, 0, tw, th)
      gl.useProgram(program)

      // Built-in uniforms
      const uTime = gl.getUniformLocation(program, 'u_time')
      if (uTime) gl.uniform1f(uTime, time)
      const uRes = gl.getUniformLocation(program, 'u_resolution')
      if (uRes) gl.uniform2f(uRes, tw, th)
      this.setPointerAtRest(program)
      const uRefSize = gl.getUniformLocation(program, 'u_ref_size')
      if (uRefSize) gl.uniform1f(uRefSize, REFERENCE_SIZE)
      const uDpr = gl.getUniformLocation(program, 'u_dpr')
      if (uDpr) gl.uniform1f(uDpr, tdpr)
      const uFrameScale = gl.getUniformLocation(program, 'u_frame_scale')
      if (uFrameScale) gl.uniform1f(uFrameScale, tdpr)
      const uVp = gl.getUniformLocation(program, 'u_viewport')
      if (uVp) gl.uniform2f(uVp, tw, th)
      const uAnchor = gl.getUniformLocation(program, 'u_anchor')
      if (uAnchor) gl.uniform2f(uAnchor, 0.5, 0.5)

      // User uniforms
      for (const u of pass.uniforms) {
        const loc = gl.getUniformLocation(program, u.name)
        if (!loc) continue
        if (typeof u.value === 'number') gl.uniform1f(loc, u.value)
        else if (u.value.length === 2) gl.uniform2f(loc, u.value[0], u.value[1])
        else if (u.value.length === 3) gl.uniform3f(loc, u.value[0], u.value[1], u.value[2])
        else if (u.value.length === 4) gl.uniform4f(loc, u.value[0], u.value[1], u.value[2], u.value[3])
      }

      // Bind input textures from previous passes (absolute pass indices)
      let texUnit = 0
      for (const [samplerName, sourcePassIdx] of Object.entries(pass.inputTextures)) {
        const sourceFbo = this.passFBOs[sourcePassIdx]
        if (!sourceFbo) continue
        gl.activeTexture(gl.TEXTURE0 + texUnit)
        gl.bindTexture(gl.TEXTURE_2D, sourceFbo.texture)
        const samplerLoc = gl.getUniformLocation(program, samplerName)
        if (samplerLoc) gl.uniform1i(samplerLoc, texUnit)
        texUnit++
      }

      // Image-node textures after pass inputs
      this.bindImageTextures(program, texUnit)

      // Draw
      gl.bindVertexArray(this.vao)
      gl.drawArrays(gl.TRIANGLES, 0, 6)
    }

    // Clean up texture bindings
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, null)

    // Read pixels from main FBO (last pass wrote here)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.readPixels(0, 0, this.size, this.size, gl.RGBA, gl.UNSIGNED_BYTE, this.readBuf)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)

    const imageData = new ImageData(this.size, this.size)
    for (let y = 0; y < this.size; y++) {
      const srcRow = (this.size - 1 - y) * this.size * 4
      const dstRow = y * this.size * 4
      imageData.data.set(this.readBuf.subarray(srcRow, srcRow + this.size * 4), dstRow)
    }
    return this.renderToImageBitmap(imageData)
  }

  // Per-pass FBOs for multi-pass preview (shared, grown on demand) [P8]
  private passFBOs: Array<{ framebuffer: WebGLFramebuffer; texture: WebGLTexture; width: number; height: number }> = []

  /**
   * One FBO per intermediate pass, at that pass's own size.
   *
   * Grows on demand AND resizes in place: a pass whose declared scale changed
   * needs a new texture, and the previous grow-only version would have kept
   * rendering into the old one.
   */
  private ensurePassFBOs(sizes: Array<{ width: number; height: number }>) {
    const gl = this.gl
    while (this.passFBOs.length < sizes.length) {
      const tex = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.size, this.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.bindTexture(gl.TEXTURE_2D, null)

      const fb = gl.createFramebuffer()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
      this.passFBOs.push({ framebuffer: fb, texture: tex, width: this.size, height: this.size })
    }

    for (let i = 0; i < sizes.length; i++) {
      const slot = this.passFBOs[i]
      const want = sizes[i]
      if (slot.width === want.width && slot.height === want.height) continue
      gl.bindTexture(gl.TEXTURE_2D, slot.texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, want.width, want.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.bindTexture(gl.TEXTURE_2D, null)
      slot.width = want.width
      slot.height = want.height
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  dispose() {
    const gl = this.gl
    for (const prog of this.programCache.values()) gl.deleteProgram(prog)
    this.programCache.clear()
    gl.deleteFramebuffer(this.fbo)
    gl.deleteTexture(this.fboTexture)
    for (const fbo of this.passFBOs) {
      gl.deleteFramebuffer(fbo.framebuffer)
      gl.deleteTexture(fbo.texture)
    }
    this.passFBOs = []
    for (const tex of this.imageTextures.values()) gl.deleteTexture(tex)
    this.imageTextures.clear()
    gl.deleteShader(this.vertexShader)
  }
}
