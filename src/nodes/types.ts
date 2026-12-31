/**
 * Core type definitions for the Sombra node system
 */

import type { KnobOverrides } from './knob-overrides'

/**
 * Port data types supported by the shader system
 */
export type PortType =
  | 'float'      // Single floating point value
  | 'vec2'       // 2D vector
  | 'vec3'       // 3D vector (RGB color)
  | 'vec4'       // 4D vector (RGBA color)
  | 'color'      // RGBA (vec4-backed), UI shows color picker
  | 'sampler2D'  // Texture sampler (future)
  | 'curve'      // An editable 0-1 curve. Never reaches the shader: resolved before codegen (compiler/graph-prep.ts)

/**
 * Definition of an input or output port on a node
 */
export interface PortDefinition {
  id: string           // Unique identifier within the node (e.g., "input", "color1")
  label: string        // Display name for the port
  type: PortType       // Data type
  default?: unknown    // Default value when port is unconnected
  textureInput?: boolean  // When true + wired, triggers a pass boundary (multi-pass rendering)
  /**
   * Wired by the framework, never by the user — a multiPass chain input that
   * the expansion connects itself (Stack's `backdrop`). Refused on connect and
   * pruned on load (`userInputs` in resolve-dynamic.ts); never drawn as a
   * handle.
   */
  internal?: boolean
  /** An effect's Field input: strength is the source's brightness times its alpha (field/field-input.ts). */
  isField?: boolean
}

/**
 * Parameters that can be tweaked in the node UI
 */
export interface NodeParameter {
  id: string                    // Unique identifier (e.g., "scale", "strength")
  label: string                 // Display name
  type: 'float' | 'vec2' | 'vec3' | 'color' | 'enum' | 'bool'
  // `color` params are RGBA (vec4-backed) — default may be a legacy 3-tuple
  // (padded to opaque a=1.0 at uniform-upload time, see padColorUniformValue)
  // or a full 4-tuple RGBA value.
  // `bool` params store a JS boolean, always `updateMode: 'recompile'` — read via
  // ctx.params.<id> in glsl()/ir() to branch codegen, like `enum`. Never a uniform.
  default: number | string | boolean | [number, number] | [number, number, number] | [number, number, number, number]
    // A structured default (Stack's layer list) for a `hidden` recompile param
    // that carries real data. Materialised through `defaultParams` /
    // `cloneParamDefault` (default-params.ts), which deep-clone it.
    | ReadonlyArray<Readonly<Record<string, unknown>>>
  min?: number                  // For numeric types
  max?: number                  // For numeric types
  step?: number                 // Step increment for sliders
  /** How the number is shown and typed. 'percent': 1 reads "100%". The stored value is unchanged. */
  display?: 'percent'
  options?: Array<{ value: string; label: string }>  // For enum type
  /**
   * Alternate UI control for an enum param. 'anchor-grid' renders a 3×3
   * pin-position toggle grid instead of a dropdown — requires exactly 9
   * options in row-major order (tl..br). 'segmented' renders a segmented
   * button row (all options visible at once) — best for 2–3 options.
   */
  control?: 'anchor-grid' | 'segmented'
  showWhen?: Record<string, string | string[]>        // Only show when other params match (array = any of)
  connectable?: boolean                              // If true, renders as wirable handle + inline slider
  /** The node's own body (`component`, or portsRenderedByComponent) draws this control, so skip the generic row. */
  drawnByBody?: boolean
  /** The value at which this setting does nothing. A wired Field input slides the setting from here to its own value. */
  fieldRest?: number
  hidden?: boolean                                   // If true, param is not rendered in UI (internal state)
  warnAbove?: number                                  // Show performance hint when unwired value exceeds this
  warnHint?: string                                   // Extra advisory line shown under the warnAbove message (e.g. name a cheaper node)
  /**
   * Controls how a parameter change is handled by the compiler and renderer.
   *
   * - 'recompile': value is baked into GLSL source at codegen time.
   *   Any change requires full shader recompilation.
   *   Use for: enum modes, structural counts, branch-shaping params.
   *
   * - 'uniform': value is emitted as a GLSL uniform and uploaded at runtime.
   *   Changes require only a uniform upload — no recompile.
   *   Use for: scale, strength, offset, frequency, amplitude, numeric multipliers.
   *
   * - 'renderer': value controls renderer settings (FPS, DPR) only.
   *   Changes require no recompile or uniform upload — just renderer state.
   *   Use for: quality tiers, render mode switches.
   */
  updateMode: 'recompile' | 'uniform' | 'renderer'
  /**
   * For a 'recompile' param whose value holds more than the code depends on:
   * the part it does depend on. Only a change in that part recompiles. The rest
   * must reach the shader through uniform params (the ramp nodes' stops).
   */
  structure?: (value: unknown) => unknown
  /** false = a uniform that is never an embed knob. */
  knob?: false
  /**
   * Extra fields copied onto this param's embed knob (src/embed/manifest.ts).
   * Used by the ramp stops (ramp-stops.ts): `group: 'stops'`, `index` = order
   * by position, `position` = the stop's position at publish time.
   */
  knobMeta?: { group: string; index: number; position?: number }
}

/**
 * Context passed to GLSL generator functions
 */
export interface GLSLContext {
  nodeId: string                           // Unique node instance ID
  inputs: Record<string, string>           // Input port IDs -> variable names
  outputs: Record<string, string>          // Output port IDs -> variable names
  params: Record<string, unknown>          // Parameter values
  uniforms: Set<string>                    // Global uniforms to declare
  functions: string[]                      // Global function declarations (outside main)
  functionRegistry: Map<string, string>    // Deduplicated shared functions (key -> GLSL code)
  textureSamplers?: Record<string, string> // portId → sampler2D uniform name (multi-pass)
  imageSamplers?: Set<string>              // Image node sampler2D uniform names
  /**
   * The node's own-content coordinate: `auto_uv` with the framework SRT applied
   * ("finished spot"). Present for spatial nodes. A node that COMPUTES its own
   * coordinates (e.g. warp's noise field) reads THIS instead of re-deriving the
   * SRT transform — polling the single source (ir/srt.ts). Single-pass it equals
   * the SRT'd `coords`; in texture mode (where `coords` is remapped to screen_uv
   * for sampling) it is a separately-computed SRT'd auto_uv. Set by the compiler.
   */
  spatialCoords?: string
  /** Set only when `coords` was defaulted to the NATIVE screen UV (texture mode, unwired)
   *  and the node has a vec2 output: that same position in y-down pattern space. A node
   *  exporting a coordinate derives it from this and keeps sampling from native `coords`. */
  coordsYDown?: string
  /** Set only when the node's Field input is wired: the 0..1 strength. The settings are already scaled by it. */
  fieldStrength?: string
  /** True when compiling for a node mini-preview thumbnail (fixed 80×80, centre
   *  anchor). Nodes may render a canonical, placement-independent view — e.g. the
   *  gradient shows itself centred + fitted rather than at its pinned position. */
  isPreview?: boolean
}

/**
 * Spatial transform configuration for framework-managed SRT
 */
export interface SpatialConfig {
  transforms: Array<'scale' | 'scaleXY' | 'rotate' | 'translate'>
  order?: 'SRT' | 'TRS' | 'RST'  // default: 'SRT'
}

/**
 * Generate framework SRT param definitions from a SpatialConfig.
 * Include these in the node's `params` array via spread: `...getSpatialParams(spatial)`.
 */
export function getSpatialParams(spatial: SpatialConfig): NodeParameter[] {
  const params: NodeParameter[] = []
  for (const transform of spatial.transforms) {
    switch (transform) {
      case 'scale':
        params.push({
          id: 'srt_scale', label: 'Scale', type: 'float', default: 1.0,
          min: 0.05, max: 5, step: 0.01, display: 'percent',
          connectable: true, updateMode: 'uniform',
        })
        break
      case 'scaleXY':
        params.push(
          {
            id: 'srt_scaleX', label: 'Scale X', type: 'float', default: 1.0,
            min: 0.05, max: 5, step: 0.01, display: 'percent',
            connectable: true, updateMode: 'uniform',
          },
          {
            id: 'srt_scaleY', label: 'Scale Y', type: 'float', default: 1.0,
            min: 0.05, max: 5, step: 0.01, display: 'percent',
            connectable: true, updateMode: 'uniform',
          },
        )
        break
      case 'rotate':
        params.push({
          id: 'srt_rotate', label: 'Rotate', type: 'float', default: 0,
          min: -180, max: 180, step: 1,
          connectable: true, updateMode: 'uniform',
        })
        break
      case 'translate':
        params.push(
          {
            id: 'srt_translateX', label: 'Offset X', type: 'float', default: 0,
            min: -500, max: 500, step: 1,
            connectable: true, updateMode: 'uniform',
          },
          {
            id: 'srt_translateY', label: 'Offset Y', type: 'float', default: 0,
            min: -500, max: 500, step: 1,
            connectable: true, updateMode: 'uniform',
          },
        )
        break
    }
  }
  // NOTE: the World/node coords view is a GLOBAL switch (GizmoViewControl →
  // settingsStore.gizmoView), not a per-node param. `srt_translateSpace` no
  // longer exists as a param; the key survives only as the one-storage
  // migration marker in saved graphs (utils/srt-migration.ts).
  return params
}

/**
 * A single draggable control point exposed by a node's preview gizmo overlay.
 * `xParam`/`yParam` reference NodeParameter ids whose values (CSS px relative
 * to the gizmo's anchor) are read/written as the handle is dragged.
 */
export interface GizmoPoint {
  id: string                                   // Unique identifier within the gizmo
  xParam: string                                // NodeParameter id holding the point's x
  yParam: string                                // NodeParameter id holding the point's y
  role?: 'point' | 'center'                     // Visual/behavioral role of the handle
  shape?: 'circle' | 'diamond' | 'square'       // Marker shape (default: circle)
  /**
   * Coordinate space of xParam/yParam:
   *  - 'px' (default): CSS px relative to the canvas centre, Y-up (frozen, fixed size).
   *  - 'uv': normalized 0..1 across the canvas, origin bottom-left, Y-up (matches
   *    `v_uv`; renormalizes on resize so the handle tracks its canvas landmark).
   * Aspect handles/outlines inherit the space of their referenced points.
   */
  space?: 'px' | 'uv'
  showWhen?: Record<string, string | string[]>  // Only show when other params match (array = any of)
}

/**
 * A derived handle that lets the user drag a scalar aspect ratio param
 * perpendicular to the line from `centerPoint` to `endPoint`. Its screen
 * position is computed from the two referenced GizmoPoints, not from its own
 * x/y params — see PreviewGizmoOverlay for the derivation.
 */
export interface GizmoAspectHandle {
  id: string
  shape?: 'circle' | 'diamond' | 'square'
  aspectParam: string                           // NodeParameter id holding the scalar aspect value
  centerPoint: string                           // GizmoPoint id
  endPoint: string                              // GizmoPoint id
  showWhen?: Record<string, string | string[]>
}

/**
 * A non-interactive shape outline drawn from `centerPoint`/`endPoint` and a
 * perpendicular `aspectParam`, e.g. to preview an ellipse/diamond gradient's
 * footprint on the canvas.
 */
export interface GizmoOutline {
  shape: 'ellipse' | 'diamond'
  centerPoint: string                           // GizmoPoint id
  endPoint: string                               // GizmoPoint id
  aspectParam: string                            // NodeParameter id holding the scalar aspect value
  showWhen?: Record<string, string | string[]>
}

/**
 * A node's own geometry on the canvas. Positions are px in reference units from
 * the middle of the pattern space (coords 0.5), y-DOWN, before the Transform.
 */
export interface GizmoFigure {
  /** SVG path data of the outline. */
  path: string
  /** Params the outline depends on. A wired one has no known value, so the outline is not drawn. */
  uses: string[]
  handles: GizmoFigureHandle[]
}

export interface GizmoFigureHandle {
  id: string
  title: string
  marker?: 'circle' | 'diamond' | 'square'
  at: { x: number; y: number }
  /** Params this handle depends on. It is not shown while one of them is wired. */
  uses: string[]
  /** The params to write when the handle is dragged to a position. */
  drag: (to: { x: number; y: number }) => Record<string, number>
}

/**
 * Declares a node's preview gizmo: draggable overlay handles bound to its
 * point params. Rendered by the (future) gizmo overlay above the preview canvas.
 */
export interface GizmoConfig {
  points: GizmoPoint[]
  /** An outline and handles worked out from the node's own numbers (Shape), for params that are not plain points. */
  figure?: (value: (paramId: string) => number, params: Record<string, unknown>) => GizmoFigure
  connectors?: Array<{ from: string; to: string }>  // Lines drawn between point ids, by GizmoPoint.id
  aspectHandles?: GizmoAspectHandle[]                 // Perpendicular aspect-ratio drag handles
  /** No handles while this input is wired: the wire places the node then. */
  hideWhenWired?: string
  outline?: GizmoOutline[]                            // Drawn shape outline(s) (e.g. ellipse/diamond footprint)
  showWhen?: Record<string, string | string[]>       // Only show the whole gizmo when other params match
}

/**
 * Generic `showWhen` matcher shared by param visibility (ShaderNode.tsx's
 * `isParamVisible`) and gizmo/gizmo-point visibility (PreviewGizmoOverlay).
 * All key/value pairs must match `currentValues`, falling back to each
 * param's declared default (via `allParams`) when a key is unset. An array
 * value matches if the current value is any of its entries.
 */
export function matchesShowWhen(
  showWhen: Record<string, string | string[]> | undefined,
  currentValues: Record<string, unknown>,
  allParams: NodeParameter[],
): boolean {
  if (!showWhen) return true
  return Object.entries(showWhen).every(([key, val]) => {
    const current = currentValues[key] ?? allParams.find((p) => p.id === key)?.default
    return Array.isArray(val) ? val.includes(current as string) : current === val
  })
}

/**
 * Register a shared GLSL function. Skips if key already registered.
 * Use this instead of pushing to functions[] directly.
 */
export function addFunction(ctx: GLSLContext, key: string, code: string): void {
  if (!ctx.functionRegistry.has(key)) {
    ctx.functionRegistry.set(key, code)
  }
}

/**
 * Complete definition of a node type
 */
export interface NodeDefinition {
  type: string                             // Node type identifier (e.g., "simplex_noise")
  label: string                            // Display name (e.g., "Simplex Noise")
  category: string                         // Category for organization (e.g., "Noise", "Math")
  /**
   * Name an unlabelled instance publishes its embed knobs under, when it must
   * differ from `label`. Set it to the old label when renaming a node: knob keys
   * are derived from the name, and host pages address knobs by key.
   */
  knobNodeName?: string

  /**
   * Replaced by another node: saved graphs that hold it still load and render,
   * but the nodes panel and Cmd+K no longer offer it.
   */
  retired?: boolean

  inputs: PortDefinition[]                 // Input ports
  outputs: PortDefinition[]                // Output ports
  params?: NodeParameter[]                 // Tweakable parameters

  /**
   * Optional function returning per-instance inputs based on current params.
   * Used by nodes with variable port count (e.g., Arithmetic with 2-8 inputs).
   * When present, compiler and UI use this instead of static `inputs`.
   */
  dynamicInputs?: (params: Record<string, unknown>) => PortDefinition[]

  /**
   * Per-instance parameters, the counterpart to `dynamicInputs`.
   *
   * A node whose parameter COUNT varies per instance (one opacity per layer,
   * say) cannot express that with the static `params` array. Declaring them here
   * makes them real params: connectable, uniform-backed, and animatable, rather
   * than literals baked into the shader on every edit.
   *
   * As with `dynamicInputs`, a static `params` array must ALSO be provided as a
   * fallback — several call sites read it before a node instance exists.
   */
  dynamicParams?: (params: Record<string, unknown>) => NodeParameter[]

  /**
   * Generate GLSL code for this node
   * @param ctx Context with node ID, port mappings, parameter values
   * @returns GLSL code snippet (variable declarations + calculations)
   */
  glsl: (ctx: GLSLContext) => string

  /**
   * Generate IR (Intermediate Representation) for this node.
   * When present, the IR path can be used alongside glsl() for dual-target codegen.
   * The IR is lowered to GLSL or WGSL by the respective backends.
   * Added in Phase 1a of the WebGPU migration.
   */
  ir?: (ctx: import('../compiler/ir/types').IRContext) => import('../compiler/ir/types').IRNodeOutput

  /**
   * The node's body component draws its own INPUT handles (and the controls
   * beside them), so the generic chrome must not: ShaderNode then skips the
   * pure-input handle rows, the `inputCount` +/- row, and every connectable
   * param row, and renders the node's body component in their place — above
   * the generic parameter section, which still draws the node's remaining
   * visible, non-connectable params at the bottom. Output handles stay
   * generic. The component's handle ids must equal the port / param ids, or
   * edges drop on reload. The component itself is looked up UI-side
   * (src/components/node-bodies.ts) so node definitions stay free of React —
   * the compile worker imports them.
   */
  portsRenderedByComponent?: boolean

  /**
   * Optional custom React component for node body
   * If not provided, default UI with parameter controls is used
   */
  component?: React.ComponentType<{ nodeId: string; data: Record<string, unknown> }>

  /**
   * Framework-managed spatial transforms (SRT).
   * When present, the compiler auto-injects scale/rotate/translate uniforms and GLSL.
   */
  spatial?: SpatialConfig

  /**
   * Optional description for tooltips/help
   */
  description?: string

  /**
   * Hide the auto-generated mini-preview thumbnail on this node.
   * Use for nodes that have their own preview (e.g., Image) or where preview is meaningless (e.g., Time).
   */
  hidePreview?: boolean

  /**
   * Show preview only when at least one input is connected.
   * Use for scalar math nodes (Arithmetic, Trig, etc.) whose preview
   * is only meaningful when a visual pattern is wired in.
   */
  conditionalPreview?: boolean

  /**
   * For `conditionalPreview` nodes: which of THIS instance's input ports count
   * as content when deciding whether to show the preview. Default: every input
   * port. A port can exist and stay wired without contributing — a hidden
   * Stack layer keeps its wire but is not composited — and a preview of
   * nothing should not show.
   */
  previewPorts?: (params: Record<string, unknown>) => string[]

  /**
   * Texture filtering for this node's FBO output in multi-pass chains.
   * 'nearest' preserves hard edges (e.g., pixel blocks from Pixelate).
   * Defaults to 'linear' if not set.
   */
  textureFilter?: 'linear' | 'nearest'

  /**
   * Declares that this node needs several sequential render passes.
   *
   * The compiler assigns one pass depth per node, so an effect that must store an
   * intermediate result — a separable Gaussian blur filtering horizontally then
   * vertically — cannot express itself in a single generator call. Declaring
   * `multiPass` makes the compiler expand the node into a chain of virtual nodes
   * before partitioning (see src/compiler/expand-passes.ts); the generator is then
   * invoked once per pass and can read its index from `params.__subPass`.
   *
   * `from` is the output port feeding the next pass, `to` the textureInput port
   * receiving it. Expansion is skipped when `to` is unwired.
   */
  multiPass?: {
    count: (params: Record<string, unknown>) => number
    from: string
    to: string
    /**
     * Whether expansion requires the chain input to be wired. Default true.
     *
     * Blur filters an upstream texture, so with nothing wired there is nothing
     * to filter and extra passes would only re-read a blank target — hence the
     * default. A node that GENERATES its chain (compositing layers onto a
     * running result, where sub-pass 0 starts from transparent) sets this false:
     * its `to` port is wired by the expansion itself and never by the user.
     */
    requiresWiredSource?: boolean

    /**
     * Which of this node's incoming edges reach which sub-pass. Default: all
     * edges reach all sub-passes.
     *
     * That default is right for blur — a connectable radius must reach both
     * axes, or the two disagree and the result is anisotropic. It is wrong for a
     * node whose inputs belong to specific steps: duplicating every layer's
     * source onto every sub-pass binds all N textures into all N passes, which
     * is the sampler explosion a sequential chain exists to avoid.
     *
     * Called once per (edge, sub-pass) pair — for sub-pass 0 (the initial-edge
     * copy, filtering edges already targeting the authored node id, in
     * expand-passes.ts) AND for every sub-pass after it (the duplication
     * loop). Return false to withhold that edge from that sub-pass.
     *
     * WARNING: because sub-pass 0 is filtered too, a handle rejected at EVERY
     * index (0 and every later k) is not merely withheld from some sub-passes —
     * the edge is dropped from the graph entirely, and the port silently falls
     * back to its stored default. The natural idiom is a whitelist keyed on
     * `passIndex` (e.g. `handle === \`layer_${passIndex}\``), but a whitelist
     * rejects every handle it doesn't recognise — so a routed node with a
     * GLOBAL connectable param meant to reach every sub-pass (a single `gain`
     * wired once) would lose that wire with no error. A routing function must
     * return `true` for any handle it does not recognise, unless it genuinely
     * intends that input to be discarded.
     *
     * `params` is the authored node instance's own params at both call sites —
     * NOT the per-sub-pass params the expander later injects `__subPass` into.
     * Use the `passIndex` argument to key routing decisions; `params.__subPass`
     * is never present here.
     */
    routeEdge?: (
      targetHandle: string,
      passIndex: number,
      params: Record<string, unknown>,
    ) => boolean

    /**
     * Target scale for sub-pass `passIndex`, as a fraction of canvas size.
     * Default 1.0; above 1.0 supersamples. A pyramid returns something like
     * `[1, 0.5, 0.25][passIndex]`. Range is clamped to (0, 4] downstream.
     */
    resolution?: (passIndex: number, params: Record<string, unknown>) => number
  }

  /**
   * Declares draggable control points for this node, rendered by the preview
   * gizmo overlay (handles + inline sliders' on-canvas counterpart). Point
   * params are read/written in the same CSS-px-relative-to-anchor space as
   * the SRT translate params — see `src/utils/gizmo-coords.ts`.
   */
  gizmo?: GizmoConfig
}

/**
 * Type coercion rules for connecting mismatched port types
 */
export type CoercionRule = {
  from: PortType
  to: PortType
  glsl: (varName: string) => string  // GLSL conversion expression
}

/**
 * Describes a user-defined GLSL uniform extracted during codegen.
 * One per unwired 'uniform'-mode param per active node.
 */
export interface UniformSpec {
  /** GLSL uniform name, e.g. "u_abc123_scale" */
  name: string
  /** GLSL type — determines which gl.uniform* call to use */
  glslType: 'float' | 'vec2' | 'vec3' | 'vec4'
  /** Current value at compile time — used for initial upload after updateShader() */
  value: number | number[]
  /** React Flow node ID (unsanitized) */
  nodeId: string
  /** NodeParameter.id */
  paramId: string
}

/**
 * Runtime node instance data (stored in React Flow)
 */
export interface NodeData extends Record<string, unknown> {
  type: string                      // References NodeDefinition.type
  params: Record<string, unknown>   // Current parameter values
  label?: string                    // Optional custom label
  /** Per-knob embed overrides (custom name, hidden), keyed by param id. See knob-overrides.ts. */
  knobs?: KnobOverrides
  /** Editor-only view state (see NodeUiState). Never read by the compiler. */
  ui?: NodeUiState
}

/**
 * Editor view state stored on a node: how the user left its body, so it looks
 * the same after a reload or a file round-trip. Not shader content: it is in no
 * compile / uniform / renderer key, no compact share hash, no manifest, and no
 * undo history (graphStore.setSectionCollapsed; undo/redo carry it over).
 *
 * Absent means "every section at its default" — an untouched graph has no `ui`.
 */
export interface NodeUiState {
  /**
   * Section id → collapsed. Only values that differ from the section's default
   * are stored (the Transform section, id 'transform', defaults to collapsed).
   */
  collapsed?: Record<string, boolean>
}

/**
 * Edge connection data
 */
export interface EdgeData extends Record<string, unknown> {
  sourcePort: string       // Source output port ID
  targetPort: string       // Target input port ID
  sourcePortType?: string  // Port type for edge coloring
}
