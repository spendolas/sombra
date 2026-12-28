/**
 * Renderer abstraction interfaces for the WebGPU migration.
 *
 * Both ShaderRenderer (main canvas) and PreviewRenderer (offscreen thumbnails)
 * are implemented by backend-specific classes (WebGL2, future WebGPU).
 * Consumers interact with these interfaces only — never with gl.* directly.
 */

import type { RenderPlan } from '../compiler/glsl-generator'
import type { UniformUpload } from '../webgl/preview-renderer'

// Re-export for convenience — consumers import from here
export type { RenderPlan, UniformUpload }

/**
 * Quality tier controlling DPR scaling and FPS caps.
 * Moved here from src/webgl/renderer.ts so it's backend-agnostic.
 */
export type QualityTier = 'adaptive' | 'low' | 'medium' | 'high'

// ---------------------------------------------------------------------------
// Main renderer interface (DOM canvas, multi-pass, animation loop)
// ---------------------------------------------------------------------------

/** Anything the GPU can sample from: a decoded image, canvas, ImageBitmap or a playing video. */
export type ImageSource = HTMLImageElement | HTMLCanvasElement | ImageBitmap | HTMLVideoElement

/** Live pointer state fed to the Mouse node. x,y are 0–1 over the canvas, y DOWN (DOM order);
 *  vx,vy are canvas-fractions per second. */
export interface PointerState {
  x: number; y: number; vx: number; vy: number; active: boolean
  /** 0-1, eased by the feed; without it `active` counts as 0 or 1. */
  presence?: number
  /** Pen pressure 0-1; without it (mouse, finger) it equals presence. */
  pressure?: number
}
export const pointerPresence = (p: PointerState) => p.presence ?? (p.active ? 1 : 0)
export const pointerPressure = (p: PointerState) => p.pressure ?? pointerPresence(p)

export interface ShaderRenderer {
  /** Initialize the renderer on a canvas element. Async for WebGPU adapter/device. */
  init(canvas: HTMLCanvasElement): Promise<void>

  /** Release all GPU resources. */
  dispose(): void

  /**
   * Register a callback invoked AFTER the renderer auto-recovers from GPU
   * device/context loss (fresh device or restored GL context). All GPU-side
   * state is gone at that point — the consumer must re-apply the render plan
   * and re-upload image textures.
   */
  onDeviceLost(callback: () => void): void

  /** Apply a compiled render plan (from the compiler output). */
  updateRenderPlan(plan: RenderPlan): { success: boolean; error?: string }

  /** Upload uniform values (fast path — no recompile). */
  updateUniforms(uniforms: Array<{ name: string; value: number | number[] }>): void

  /** Upload (or replace) an image texture for a sampler uniform. A video source may be
   *  passed again each frame: same-size uploads reuse the texture instead of recreating it. */
  uploadImageTexture(samplerName: string, image: ImageSource): void

  /** Feed the Mouse node (u_mouse, u_mouse_vel, u_mouse_active). No recompile. Returns
   *  whether the compiled scene reads the pointer at all (false → nothing was done, and
   *  no frame was requested). Optional: a renderer that lacks it just has no pointer. */
  setPointer?(p: PointerState): boolean

  /** Delete an image texture by sampler name. */
  deleteImageTexture(samplerName: string): void

  /** Render a frame. Computes time/resolution/DPR internally. */
  render(): void

  /**
   * Capture the current canvas as a compact static thumbnail data URL.
   * Intended for embedding into `.sombra` files and confirmation dialogs.
   */
  captureThumbnail(): string | null

  /** Clear canvas to black (used on compile failure). */
  clear(): void

  /** Toggle continuous animation mode. */
  setAnimated(animated: boolean): void

  /** Hint animation speed for adaptive FPS (adaptive tier only). */
  setAnimationSpeed(speed: number): void

  /** Set the quality/performance tier. */
  setQualityTier(tier: QualityTier): void

  /** Optional: register a callback fired after the renderer probes the master
   *  output's alpha (post-compile, and on settled uniform changes). `hasAlpha` is
   *  true when the output has alpha < 1 somewhere. Backends without a probe
   *  (WebGL2) omit this, so consumers default to "has alpha" (switcher shown). */
  onOutputAlpha?(callback: (hasAlpha: boolean) => void): void

  /** Set the 9-point anchor for coordinate origin. */
  setAnchor(anchor: [number, number]): void

  /** Editor-only, optional: set the preview background mode. checker/solid make
   *  the canvas opaque and paint the background into it (so the browser never
   *  composites a transparent canvas over the page — which flickers on AMD/Metal);
   *  see-through ('none') keeps it transparent. WebGL2 fallback omits this and
   *  relies on the DOM PreviewBackdrop instead. */
  setBackgroundComposite?(bg: { mode: 'checker' | 'solid' | 'none'; color: string } | null): void

  /** Notify of a change (triggers snap-to-static DPR for quality snapshot). */
  notifyChange(): void

  /** Request a single render frame (for static/non-animated graphs). */
  requestRender(): void

  /** Start the continuous animation loop. Idempotent: a no-op while a loop is
   *  already running. */
  startAnimation(): void

  /** Stop the continuous animation loop. */
  stopAnimation(): void

  /** When set, render() uses fn() for u_time. null restores the built-in wall
   *  clock. Used by the embed player to own a pausable clock; the editor and
   *  viewer never call it. Implemented on both backends. */
  setTimeSource?(fn: (() => number) | null): void

  /** Mark all multi-pass render passes as dirty. */
  markAllDirty(): void

  /** Dev/perf only, WebGPU-only: per-pass GPU durations (ns) from the most recent
   *  timestamp-query readback, or null when timestamps are inactive or no frame
   *  has completed a readback. Opt-in via createShaderRenderer's enableTimestamps. */
  getPassTimingsNs?(): number[] | null

  /** Dev/perf only, WebGPU-only: whether timestamp queries are actually running
   *  (opt-in AND supported by the adapter). */
  timestampsActive?(): boolean

  /** Dev/perf only: monotonic count of frames actually drawn/presented. The
   *  editor HUD samples deltas over an interval to derive DELIVERED FPS (which is
   *  capped by the render loop's target — see getTargetFps). Cheap always-on
   *  counter; implemented on both backends. */
  getFrameCount?(): number

  /** Dev/perf only: the render loop's current target-FPS cap (30/45/60). The HUD
   *  shows delivered vs. this target so a capped reading isn't mistaken for the
   *  uncapped ceiling. */
  getTargetFps?(): number

  /** Which backend is active. */
  readonly backend: 'webgl2' | 'webgpu'
}

// ---------------------------------------------------------------------------
// Preview renderer interface (offscreen, async readback)
// ---------------------------------------------------------------------------

/** Pass data for multi-pass preview rendering. */
export interface PreviewPassSource {
  fragmentShader: string
  uniforms: UniformUpload[]
  inputTextures: Record<string, number>
  /**
   * Target scale for this pass, relative to the preview raster size. Mirrors
   * RenderPass.resolution so a thumbnail matches what the main canvas shows.
   */
  resolution?: number
}

export interface PreviewRenderer {
  /** Initialize the offscreen renderer. Async for WebGPU device. */
  init(): Promise<void>

  /** Release all GPU resources. */
  dispose(): void

  /**
   * Render a single-pass preview and return the thumbnail.
   * Returns Promise for WebGPU async readback; WebGL2 wraps sync result.
   */
  renderPreview(
    fragmentShader: string,
    uniforms: UniformUpload[],
  ): Promise<ImageBitmap | null>

  /**
   * Render a multi-pass preview chain and return the thumbnail.
   * Returns Promise for WebGPU async readback; WebGL2 wraps sync result.
   */
  renderMultiPassPreview(
    passes: PreviewPassSource[],
  ): Promise<ImageBitmap | null>

  /** Forward main canvas resolution for pixel-based uniform calculations. */
  setMainResolution(width: number, height: number): void

  /**
   * Upload/delete image-node textures. WebGL2 only: GL contexts can't share
   * textures, so the preview context needs its own copies. The WebGPU preview
   * reads the main renderer's textures via a provider and omits these.
   */
  uploadImageTexture?(samplerName: string, image: HTMLImageElement): void
  deleteImageTexture?(samplerName: string): void

  /** Which backend is active. */
  readonly backend: 'webgl2' | 'webgpu'
}
