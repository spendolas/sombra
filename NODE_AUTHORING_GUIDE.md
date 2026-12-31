# Node Authoring Guide

Reference for adding new nodes to the Sombra shader graph.

---

## 1. Quick Start

### Minimal node (copy-paste skeleton)

Create `src/nodes/<category>/<name>.ts`:

```ts
import type { NodeDefinition } from '../types'

export const myNode: NodeDefinition = {
  type: 'my_node',           // Unique snake_case ID
  label: 'My Node',          // Display name in palette
  category: 'Math',          // Palette group: Input | Math | Noise | Color | Output
  description: 'Does X',     // Tooltip text

  inputs: [
    { id: 'a', label: 'A', type: 'float', default: 0.0 },
  ],

  outputs: [
    { id: 'result', label: 'Result', type: 'float' },
  ],

  params: [
    { id: 'strength', label: 'Strength', type: 'float', default: 1.0, min: 0.0, max: 2.0, step: 0.1 },
  ],

  glsl: (ctx) => {
    const { inputs, outputs } = ctx
    return `float ${outputs.result} = ${inputs.a} * ${inputs.strength};`
  },
}
```

### Register it

In `src/nodes/index.ts`, add the import and array entry:

```ts
import { myNode } from './math/my-node'

export const ALL_NODES = [
  // ... existing nodes
  myNode,       // Add to the correct category group
]
```

That's it. The node appears in the palette, compiles to GLSL, and renders on the canvas automatically.

---

## 2. NodeDefinition Reference

### Top-level fields

| Field | Type | Required | Description |
|---|---|---|---|
| `type` | `string` | Yes | Unique identifier, snake_case (e.g. `'float_constant'`) |
| `label` | `string` | Yes | Display name in palette and node header |
| `category` | `string` | Yes | Palette grouping: `'Input'`, `'Math'`, `'Noise'`, `'Color'`, `'Post-process'`, `'Output'` |
| `description` | `string` | No | Tooltip in palette |
| `retired` | `boolean` | No | Still loads and renders in saved graphs, but is no longer offered in the panel or search |
| `inputs` | `PortDefinition[]` | Yes | Input ports (can be empty `[]`) |
| `outputs` | `PortDefinition[]` | Yes | Output ports |
| `params` | `NodeParameter[]` | No | Tweakable controls (sliders, dropdowns, color pickers) |
| `glsl` | `(ctx: GLSLContext) => string` | Yes | GLSL code generator |
| `dynamicInputs` | `(params) => PortDefinition[]` | No | Variable port count based on params |
| `dynamicParams` | `(params) => NodeParameter[]` | No | Per-instance param set (replaces `params`, which stays as the fallback) — see *Dynamic params* |
| `component` | `React.ComponentType` | No | Custom UI below standard controls |

### PortDefinition

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Unique within the node (e.g. `'value'`, `'coords'`) |
| `label` | `string` | Yes | Displayed next to the handle |
| `type` | `PortType` | Yes | Data type (see table below) |
| `default` | `unknown` | No | Value when unconnected. Special: `'auto_uv'` for vec2 inputs |

### NodeParameter

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Unique within params |
| `label` | `string` | Yes | UI label |
| `type` | `'float' \| 'vec2' \| 'vec3' \| 'color' \| 'enum' \| 'bool'` | Yes | Control type |
| `default` | `number \| string \| boolean \| [n,n] \| [n,n,n] \| [n,n,n,n]` | Yes | Initial value (`color` accepts a 3-tuple, alpha defaults to `1.0`, or a 4-tuple) |
| `min` | `number` | No | Slider minimum (float only) |
| `max` | `number` | No | Slider maximum (float only) |
| `step` | `number` | No | Slider step increment (float only) |
| `options` | `Array<{value, label}>` | No | Dropdown choices (enum only) |
| `connectable` | `boolean` | No | If true, renders as wirable handle + inline slider |
| `showWhen` | `Record<string, string>` | No | Only visible when other params match values |
| `hidden` | `boolean` | No | If true, stored in data but not rendered |
| `drawnByBody` | `boolean` | No | The node's own body draws this control, so there is no generic row for it |
| `structure` | `(value) => unknown` | No | With `updateMode: 'recompile'`: the part of the value the code depends on. A change that leaves it equal only uploads uniforms |
| `knob` | `false` | No | Keeps a uniform param out of the embed manifest |

### Port types

| Type | GLSL | Default format | Handle color (dark) | Handle color (light) |
|---|---|---|---|---|
| `float` | `float` | `1.0` | `#d4d4d8` | `#71717a` |
| `vec2` | `vec2` | `vec2(0.0, 0.0)` | `#34d399` | `#059669` |
| `vec3` | `vec3` | `vec3(0.0, 0.0, 0.0)` | `#60a5fa` | `#2563eb` |
| `vec4` | `vec4` | `vec4(0.0, 0.0, 0.0, 1.0)` | `#a78bfa` | `#7c3aed` |
| `color` | `vec4` (RGBA — distinct type, not a `vec3` alias) | `vec4(r, g, b, a)`; legacy 3-tuples pad `a=1.0` | `#fbbf24` | `#d97706` |
| `sampler2D` | `sampler2D` | — | `#f472b6` | `#db2777` |

### Type coercion (auto-conversion between connected ports)

| From | To | GLSL expression |
|---|---|---|
| `float` | `vec2` / `vec3` / `vec4` | `vec2(v)` / `vec3(v)` / `vec4(v)` |
| `vec2` | `vec3` | `vec3(v, 0.0)` |
| `vec2` | `vec4` | `vec4(v, 0.0, 1.0)` |
| `vec3` | `vec4` | `vec4(v, 1.0)` |
| `vec4` | `vec3` | `v.rgb` |
| `vec3` / `vec4` | `vec2` | `v.xy` |
| `vec3` | `color` | `vec4(v, 1.0)` (append alpha) |
| `color` | `vec3` | `v.rgb` (drop alpha) |
| `color` | `vec4` / `vec4` → `color` | no-op (same underlying shape) |

Full rule set (incl. `float`/`vec2` ↔ `color`) lives in `src/nodes/type-coercion.ts`.

---

## 3. Parameter Patterns

### Float slider

```ts
{ id: 'scale', label: 'Scale', type: 'float', default: 5.0, min: 0.1, max: 20.0, step: 0.1 }
```

Renders as label + numeric input + slider. Value accessed via `ctx.params.scale`.

### Enum dropdown

```ts
{
  id: 'operation', label: 'Operation', type: 'enum', default: 'add',
  options: [
    { value: 'add', label: 'Add' },
    { value: 'multiply', label: 'Multiply' },
  ],
}
```

Renders as label + shadcn Select. Value accessed via `ctx.params.operation`.

### Bool checkbox

```ts
{ id: 'preserveAlpha', label: 'Preserve Alpha', type: 'bool', default: false, updateMode: 'recompile' }
```

Renders as a checkbox. Like `enum`, a `bool` param is never `connectable` and
is not uploaded as a uniform — it's read directly via `ctx.params.<id>` in
`glsl()`/`ir()` to branch codegen (e.g. `ctx.params.preserveAlpha === true`),
the same pattern used for `enum` params. `updateMode: 'recompile'` is
required since the branch changes generated code, not just a value.

**See:** `src/nodes/color/invert.ts` for the `preserveAlpha` pattern.

### Color picker

```ts
{ id: 'color', label: 'Color', type: 'color', default: [1.0, 0.0, 1.0, 1.0] }
```

Default is `[r, g, b, a]` in 0-1 range (RGBA — `color` is vec4-backed).
A 3-tuple `[r, g, b]` is also accepted for legacy defaults; alpha pads to
`1.0`. Value accessed via `ctx.params.color`.

### Connectable param

```ts
{ id: 'factor', label: 'Factor', type: 'float', default: 0.5, min: 0.0, max: 1.0, step: 0.01, connectable: true }
```

Adds a wirable handle on the left side of the node. When unwired, uses slider value. When wired, receives source node's output. In your GLSL function, **always use `ctx.inputs.factor`** (never `ctx.params.factor`) — the compiler resolves it to either the slider value or the source variable.

**See:** `src/nodes/math/mix.ts` for simplest example.

### Field input (where and how strongly an effect applies)

For a node that changes a picture and has settings at which it does nothing. Add `FIELD_INPUT` (`src/nodes/field/field-input.ts`) to `inputs`, and `fieldRest` (the no-effect value) to each setting that makes up the effect:

```typescript
inputs: [{ id: 'source', /* ... */ }, FIELD_INPUT],
params: [{ id: 'strength', fieldRest: 0, /* connectable float */ }],
```

When the input is wired, both compilers slide those settings from `fieldRest` to the value the user set; read them through `ctx.inputs.<id>` as always. Never blend the result with the source. Any output can feed it: strength is brightness × alpha, held to 0..1. Unwired, nothing is emitted, so the shader is unchanged. `ctx.fieldStrength` holds the strength, only when wired, for a node that is not quite clean at rest (Reeded Glass). A node that must read the Field somewhere other than its own pixel takes it as a texture instead (Pixelate). Add the node to the list in `scripts/verify-field-gpu.ts`.

### Gizmo (preview control points)

Declare `gizmo?: GizmoConfig` on `NodeDefinition` to expose draggable on-canvas
control points over the live preview, rendered by `PreviewGizmoOverlay` for
whichever single node is selected on the canvas:

```ts
gizmo: {
  showWhen: { drawMode: 'pinned' },      // optional — gates the whole gizmo
  points: [
    { id: 'p0', xParam: 'p0x', yParam: 'p0y', shape: 'diamond', showWhen: { drawMode: 'pinned' } },
    { id: 'p1', xParam: 'p1x', yParam: 'p1y', shape: 'diamond', showWhen: { drawMode: 'pinned' } },
  ],
  connectors: [{ from: 'p0', to: 'p1' }],  // optional lines drawn between point ids
  aspectHandles: [
    // Perpendicular drag handle: writes a scalar `aspectParam`, position
    // derived from centerPoint→endPoint (not its own xParam/yParam).
    { id: 'asp', shape: 'square', aspectParam: 'aspect', centerPoint: 'p0', endPoint: 'p1',
      showWhen: { drawMode: 'pinned', gradientType: ['radial', 'angular', 'diamond'] } },
  ],
  outline: [
    // Non-interactive shape outline(s) — array so multiple shapes can be
    // gated by different param values (e.g. ellipse for radial/angular,
    // diamond for diamond) and render simultaneously if both match.
    { shape: 'ellipse', centerPoint: 'p0', endPoint: 'p1', aspectParam: 'aspect',
      showWhen: { drawMode: 'pinned', gradientType: ['radial', 'angular'] } },
    { shape: 'diamond', centerPoint: 'p0', endPoint: 'p1', aspectParam: 'aspect',
      showWhen: { drawMode: 'pinned', gradientType: 'diamond' } },
  ],
} satisfies GizmoConfig,
```

- Each `GizmoPoint` (`id`, `xParam`, `yParam`, `role?: 'point' | 'center'`,
  `shape?: 'circle' | 'diamond' | 'square'` (default circle), `showWhen?`)
  binds to a pair of ordinary `float` params — `xParam`/`yParam` must be
  regular `connectable: true, updateMode: 'uniform'` params like any other,
  read via `ctx.inputs.<id>` in `glsl()`/`ir()` exactly as with any
  connectable param. `id` is the point's own identifier (used by
  `connectors`/`aspectHandles`/`outline`), not a param id.
- Point values are **CSS px relative to the Output node's anchor**,
  **Y-up** — the same convention as the framework SRT `srt_translateX`/
  `srt_translateY` params. `src/utils/gizmo-coords.ts` (`pointPxToScreen`/
  `screenToPointPx`, exact inverses of each other) converts between that px
  space and on-screen coordinates over the preview canvas.
- For params that are not plain points (a size, a roundness), declare `figure`
  instead: a function from the node's values to an outline (SVG path) and handles,
  each with its position and a `drag` that returns the params to write. Positions
  are px from coords 0.5, y-down, before the Transform. `uses` lists the params a
  handle depends on; it is hidden while one is wired. See `shape-gizmo.ts`.
- `showWhen` on the top-level `GizmoConfig`, individual `GizmoPoint`s,
  `GizmoAspectHandle`s and `GizmoOutline`s uses the same matcher as param
  `showWhen` (`matchesShowWhen`) — gate the whole gizmo on a draw-mode param,
  then gate individual points/handles/outlines on a sub-mode (e.g. only show
  the aspect handle and ellipse outline for `gradientType: 'radial'|'angular'`).
- `connectors` draw thin lines between two point ids (by `GizmoPoint.id`,
  not param id) — purely visual, no behavior.
- `aspectHandles` (`GizmoAspectHandle[]`: `id`, `shape?`, `aspectParam`,
  `centerPoint`, `endPoint`, `showWhen?`) render a drag handle perpendicular
  to the `centerPoint`→`endPoint` line; dragging writes the scalar
  `aspectParam` (a plain `connectable` float param), not an x/y pair.
- `outline` (`GizmoOutline[]`: `shape: 'ellipse' | 'diamond'`, `centerPoint`,
  `endPoint`, `aspectParam`, `showWhen?`) draws a non-interactive shape
  footprint from the same center/end/aspect geometry — an array so a node
  can register multiple shapes gated by different `showWhen`s; each visible
  entry renders independently (see `PreviewGizmoOverlay.tsx`).
- Drag handling in `PreviewGizmoOverlay` deliberately avoids
  `setPointerCapture`: it binds `pointermove`/`pointerup`/`pointercancel` on
  `window` for the drag's lifetime so a release off-canvas is still caught
  (mirrors the existing ImageUploader gizmo). Follow the same
  window-listener approach for any new gizmo-driving UI rather than pointer
  capture.

**See:** `src/nodes/pattern/gradient.ts` for a full example — shared `p0`/`p1`
diamond points across all 4 gradient types, an `aspectHandles` entry, and a
2-entry `outline` array (ellipse for radial/angular, diamond for diamond).

### Conditional visibility (showWhen)

```ts
{ id: 'boxFreq', label: 'Box Freq', type: 'float', default: 1.0, connectable: true,
  showWhen: { noiseType: 'box' } }
```

Only visible when `params.noiseType === 'box'`. Keys/values are strings, matched with `===`.

**See:** `src/nodes/noise/noise.ts` for full example.

### Hidden param

```ts
{ id: 'inputCount', label: 'Input Count', type: 'float', default: 2, min: 2, max: 8, step: 1, hidden: true }
```

Not rendered in UI. Used for internal state like dynamic input count. ShaderNode.tsx auto-renders +/- buttons when `dynamicInputs` is defined.

### Dynamic inputs

```ts
dynamicInputs: (params) => {
  const count = Math.max(2, Math.min(8, Number(params.inputCount) || 2))
  return Array.from({ length: count }, (_, i) => ({
    id: `in_${i}`,
    label: String.fromCharCode(65 + i),  // A, B, C, D...
    type: 'float' as const,
    default: 0.0,
  }))
},
// Also provide static `inputs` as fallback:
inputs: [
  { id: 'in_0', label: 'A', type: 'float', default: 0.0 },
  { id: 'in_1', label: 'B', type: 'float', default: 0.0 },
],
```

The compiler calls `dynamicInputs(params)` when present, otherwise falls back to static `inputs`. ShaderNode.tsx renders the +/- buttons for a node that has an `inputCount` param.

**See:** `src/nodes/color/stack.ts` for full example. When each value should also be a slider, use dynamic connectable params instead (below), as Math does in `src/nodes/math/arithmetic.ts`.

### Dynamic params

```ts
params: layerParams({}),          // static fallback = the default instance
dynamicParams: layerParams,       // (params) => NodeParameter[] for THIS instance
```

When a node's parameter SET depends on its own stored state (Stack: one
opacity + mask per layer), declare it through `dynamicParams`. **Every site that
iterates a node's params must go through `resolveParams(def, node.data.params)`**
(`src/nodes/resolve-dynamic.ts`) — codegen (both generators), the compile keys,
connection validity, layout, file import, the node body, and the embed manifest
(`src/embed/manifest.ts`). Reading the static `def.params` instead is silent:
the shader still declares the uniform, but the reader never sees the param — the
manifest used to drop the knob of every non-default Stack layer that way.

Params that exist only through `dynamicParams` are never materialised into
`node.data.params` by `defaultParams()`; a uniform param's value is
`node.data.params[id] ?? param.default`, so the `default` can carry the value
when another stored param is its source of truth.

**See:** `src/nodes/color/stack.ts`.

**Color Ramp / Gradient stops** use the same mechanism: `dynamicParams` returns
the static params plus hidden uniform params for every stop — `stopParams()` in
`src/nodes/color/ramp-stops.ts`: its colour (`stop_<stopId>`, label `Stop <n>` by
position, `knobMeta: { group: 'stops', index, position }` for the embed
manifest), its place (`stoppos_<stopId>`) and a shifted midpoint
(`stopmid_<stopId>`). The last two have `knob: false`, which keeps a param out of
the embed manifest. `params.stops` stays the only stored copy; both generators
use `rampStatements()`, which throws if the compiler did not resolve a uniform.
`stops` is an `updateMode: 'recompile'` param with `structure`: a function that
returns the part of the value the code depends on (here the order, shared places,
and which stops have a midpoint), so a drag that leaves it alone only uploads.
Every reader of `params.stops` (both nodes and `ColorRampEditor`) goes
through `normalizeStops()`: stable alphanumeric stop ids (id-less legacy stops
resolve to `s<stored index>`), RGBA colours, the black→white fallback. New stops
get `newStopId()` — never reuse an id.

### Multi-pass nodes (`multiPass`)

An effect that cannot be expressed in a single generator call — e.g. a separable
blur that must filter horizontally, store the result, then filter vertically —
declares `multiPass` on `NodeDefinition`:

```ts
multiPass: {
  count: () => 2,     // number of sequential sub-passes
  from: 'color',      // output port feeding the next sub-pass
  to: 'source',       // textureInput port receiving it
}
```

The compiler expands the node into a chain of virtual nodes before partitioning
(`src/compiler/expand-passes.ts`) — `glsl()`/`ir()` runs once per sub-pass,
reading its index from `params.__subPass`. The first sub-pass keeps the
authored node id so incoming edges and error reporting line up; outgoing edges
move to the last sub-pass. Expansion is skipped when `to` is unwired.

**See:** `src/nodes/effect/blur.ts` — the one shipped example.

### Per-pass resolution

A `multiPass` node can render a sub-pass at a fraction (or multiple) of canvas size:

```ts
multiPass: {
  count: () => 3,
  from: 'color',
  to: 'source',
  resolution: (passIndex) => [1, 0.5, 0.25][passIndex] ?? 1,
}
```

Supported range is `[1/64, 4]`; above 1.0 supersamples. Values below `1/64` are
floored to it (`PASS_SCALE_MIN` in `src/renderer/pass-size.ts`) — `0.001` becomes
`0.015625`, silently, so don't reach for a scale as a way to disable a pass. The
framework scales `u_resolution`, `u_viewport` **and `u_dpr`** together, so
`auto_uv`, anchor pinning and every px-authored param (anything you multiply by
`u_dpr`) are unchanged — a scaled pass sees the same pattern, sampled more or less
finely. Within a pass, authoring in reference px and multiplying by `u_dpr` needs
no change at all.

Four caveats:

- **A sub-pass that lands in the plan's final pass is pinned to canvas size** —
  which, today, is every `multiPass` node's last sub-pass. `fragment_output` has
  no `textureInput` port, so it never opens a new pass — it joins whatever
  pass already feeds it. When a `multiPass` node's output reaches
  `fragment_output` with nothing else in between (the shape of every
  `multiPass` usage today), its last sub-pass lands in the plan's *final*
  pass, and both main renderers always render the final pass straight to the
  canvas at full resolution — a `resolution` returned for that index is
  silently ignored. Put another texture boundary downstream and the pinning
  moves to *that* pass instead; until you do, **put your full-resolution
  sub-pass last**, not first.
- **`u_viewport` is YOUR target's size, never your source's.** Scaling is free
  only where a pass and the pass it samples share a scale. At a *transition* —
  which is what a pyramid is made of — you are doing a resample, and the
  framework does not do it for you. `src/nodes/effect/blur.ts:122` derives its
  tap step as `dir / u_viewport`, one texel of its **own** target: a downsample
  sub-pass reading a full-size source takes taps 2 source texels apart, and an
  upsample reading a quarter-size source oversamples. There is no source-size
  uniform — the standard set is `u_time`, `u_resolution`, `u_dpr`, `u_ref_size`,
  `u_anchor`, `u_viewport`, `u_mouse` (`src/compiler/ir/wgsl-assembler.ts`) — and
  intermediates are plain `LINEAR` with **no mipmaps**, so one bilinear tap at 2×
  minification aliases. A pass that changes scale must handle the mismatch
  itself (e.g. a wider tap set, or a dedicated downsample kernel).
- A pass is a depth group: if another node shares the pass, the larger scale
  wins and a warning is logged.
- The `Resolution` node reports the *pass* size inside a scaled pass, not the
  canvas size.

**See:** `docs/superpowers/specs/2026-07-29-renderpass-resolution-design.md` for
the full uniform contract and why it holds exactly, not just approximately.

---

## 4. GLSL Generation Patterns

The `glsl(ctx)` function receives a `GLSLContext` and returns a GLSL code string. The compiler handles everything else — variable naming, input resolution, type coercion, and shader assembly.

### GLSLContext fields

| Field | Type | What it contains |
|---|---|---|
| `nodeId` | `string` | React Flow node ID (has hyphens) |
| `inputs` | `Record<string, string>` | Port/param IDs mapped to GLSL expressions |
| `outputs` | `Record<string, string>` | Port IDs mapped to output variable names |
| `params` | `Record<string, unknown>` | Raw parameter values |
| `uniforms` | `Set<string>` | Add uniform names here; compiler declares them |
| `functions` | `string[]` | Legacy; prefer `addFunction` instead |
| `functionRegistry` | `Map<string, string>` | Deduplicated GLSL functions |

### Pattern: Simple variable declaration

```ts
// Float Constant — src/nodes/input/float-constant.ts
glsl: (ctx) => {
  const value = ctx.params.value ?? 1.0
  const valueStr = Number.isInteger(value as number) ? `${value}.0` : `${value}`
  return `float ${ctx.outputs.value} = ${valueStr};`
}
```

### Pattern: Using uniforms

```ts
// Time — src/nodes/input/time.ts
glsl: (ctx) => {
  ctx.uniforms.add('u_time')
  return `float ${ctx.outputs.time} = u_time;`
}
```

Available uniforms: `u_time` (float), `u_resolution` (vec2), `u_mouse` (vec2), `u_ref_size` (float), `u_dpr` (float).

### Pattern: Multi-line GLSL

```ts
// UV Transform — src/nodes/input/uv-coords.ts
glsl: (ctx) => {
  ctx.uniforms.add('u_resolution')
  ctx.uniforms.add('u_ref_size')
  const uv = ctx.outputs.uv
  const c = `${uv}_c`       // Scoped temp variable
  const s = `${uv}_s`       // Scoped temp variable
  return `vec2 ${uv} = (v_uv - 0.5) * u_resolution / u_ref_size + 0.5;
${uv} -= 0.5;
${uv} *= vec2(${ctx.inputs.scaleX}, ${ctx.inputs.scaleY});
float ${c} = cos(${ctx.inputs.rotate});
float ${s} = sin(${ctx.inputs.rotate});
${uv} = vec2(${uv}.x * ${c} - ${uv}.y * ${s}, ${uv}.x * ${s} + ${uv}.y * ${c});
${uv} += vec2(${ctx.inputs.offsetX}, ${ctx.inputs.offsetY}) + 0.5;`
}
```

### Pattern: Function registration (addFunction)

```ts
import { addFunction } from '../types'

glsl: (ctx) => {
  addFunction(ctx, 'hash3', `float hash3(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}`)
  return `float ${ctx.outputs.value} = hash3(vec3(${ctx.inputs.coords}, 0.0));`
}
```

`addFunction` is idempotent — if 5 nodes register `hash3`, it appears in the shader once. **Never push to `ctx.functions` directly.**

### Pattern: Instance-unique functions

When multiple instances of the same node can exist simultaneously, include the node ID in the function key to avoid collisions:

```ts
// Fractal noise — src/nodes/noise/fractal.ts (simplified)
glsl: (ctx) => {
  const sanitizedId = ctx.nodeId.replace(/-/g, '_')
  const fbmKey = `fbm_${sanitizedId}`

  addFunction(ctx, fbmKey, `float ${fbmKey}(vec3 p, float oct, float lac, float g) {
  // ... loop body uses noiseFn
}`)

  return `float ${ctx.outputs.value} = ${fbmKey}(...);`
}
```

This is only needed when the function body varies per instance (e.g., different noise type selected via enum). If the function body is always identical, use a shared key.

### Pattern: auto_uv sentinel

For nodes that accept UV coordinates but should work without explicit wiring:

```ts
inputs: [
  { id: 'coords', label: 'Coords', type: 'vec2', default: 'auto_uv' },
]
```

When unconnected, the compiler generates frozen-reference UV inline:
```glsl
vec2 node_X_auto_uv = (v_uv - 0.5) * u_resolution / u_ref_size + 0.5;
```

### Pitfall: coordinate outputs are y-down on both backends

Pattern coordinates (`auto_uv` and any `uv` / `coords` OUTPUT a downstream node can use as a field coordinate) have a **top-left origin on both backends**. `fragCoord('yDown')` gives that on both. `fragCoord('native')` is each backend's own framebuffer orientation (GLSL bottom-left, WGSL top-left) and is for indexing a texture that was itself rendered in that orientation. An effect that moves, tiles or grids its source should work out **where to sample in y-down space** (offsets, centres, tile counts and `u_anchor` are all y-down) and convert the finished position once, at the `textureSample`: `nativeUvToYDown()` for a 0..1 UV, `nativeToYDown()` for a pixel position (both are their own inverse), `framebufferY(v, 'yDown')` for a bare offset. In hand-written `glsl()` that is `1.0 - uv.y`, `u_resolution.y - p.y` and `-v.y`. Adding a y-down offset to a native UV is wrong on WebGL2 only, and often only away from the defaults. Gates: `npm run verify:uv-orientation:gpu` (coordinate outputs) and `npm run verify:picture-parity:gpu` (every effect's picture, scenes built from the registry).

### Pattern: Enum-driven GLSL

```ts
glsl: (ctx) => {
  const op = (ctx.params.operation as string) || 'add'
  const symbol = { add: '+', subtract: '-', multiply: '*', divide: '/' }[op] || '+'
  return `float ${ctx.outputs.result} = ${ctx.inputs.in_0} ${symbol} ${ctx.inputs.in_1};`
}
```

### Pattern: Connectable params with loop bounds

GLSL requires constant loop bounds. Use a fixed max with early break:

```ts
// Octaves can be wired to a dynamic value
addFunction(ctx, fbmKey, `float ${fbmKey}(vec3 p, float oct, ...) {
  for (int i = 0; i < 8; i++) {
    if (float(i) >= oct) break;   // Runtime octaves with early exit
    ...
  }
}`)
```

---

## 5. Gotchas

| Issue | Wrong | Right |
|---|---|---|
| Float literals | `return '... = 5;'` | `return '... = 5.0;'` (GLSL ES 3.0 requires decimal) |
| Function registration | `ctx.functions.push(code)` | `addFunction(ctx, key, code)` (deduplicates) |
| Connectable param values | `ctx.params.factor` | `ctx.inputs.factor` (resolved to GLSL expression by compiler) |
| GLSL variable names | `node_${ctx.nodeId}_out` | `node_${ctx.nodeId.replace(/-/g, '_')}_out` (hyphens invalid in GLSL) |
| Temp variable collisions | `float c = cos(...)` | `float ${outputs.uv}_c = cos(...)` (scope with output var) |
| Enum value matching | option `'addition'`, switch `'add'` | option value and switch case must match exactly |
| showWhen types | `showWhen: { octaves: 4 }` | `showWhen: { noiseType: 'box' }` (values are strings, matched via `===`) |
| Dynamic inputs without fallback | only `dynamicInputs` | must also provide static `inputs` array as fallback |
| Output variable naming | done manually | compiler auto-generates as `node_<sanitizedId>_<portId>` — just use `ctx.outputs.portId` |
| Inventing alpha (mask/effect primitives) | `result = color * mask` (mask scales alpha too) | `vec4(color.rgb * mask, color.a)` — alpha passes through |

**Alpha rule:** mask/effect primitives (dither, pixelate, and similar — anything
that computes a mask/composite over an input) must **never feed a computed value
into the alpha channel**. Alpha always passes through from the input
(`vec4(<computed rgb>, color.a)`); when sampling an upstream texture, the sampled
`.a` rides through. Do not offer a "premultiply"/cutout toggle for these — no
invented alpha. (Per-channel *color* ops like invert/posterize may intentionally
touch alpha, gated behind `preserveAlpha`; that's a different case.)

---

## 6. Figma DS Checklist

When a new node is added to the code, a matching template should be created in the Figma design system file (`rkjKvEFljv5OkNzmAIHKVa`).

### Steps

1. **Open Templates page** in the Figma file
2. **Create an instance** of the Node Card organism component
3. **Override the Title** text property with the node's `label`
4. **Toggle boolean properties** to show only the sections your node needs:
   - `showOutput1`, `showOutput2` — output handles
   - `showInput1` through `showInput5` — input handles
   - `showConnectable1` through `showConnectable5` — connectable param rows
   - `showDynamicButtons` — +/- buttons for dynamic inputs
   - `showEnum1`, `showEnum2` — enum dropdowns
   - `showSlider1`, `showSlider2` — non-connectable float sliders
   - `showColorPicker` — color picker
   - `showParamSeparator` — separator line before params section
5. **Override labels** on each visible Labeled Handle, slider, and enum
6. **Swap Handle variants** to match port types:
   - Each Labeled Handle has variants: `position` (left/right) x `portType` (float/vec2/vec3/vec4/color/sampler2D/default)
   - Swap to the correct portType for each handle
7. **Set connected state** on handles in scene templates (Default Graph, Sombra App) — swap to `connected=true` variant

### Separator rule

A separator line (`border-t border-edge-subtle`) appears in the node UI only when:
- There are non-connectable params (enums, regular sliders) — separator goes above them
- OR there's a custom component AND no non-connectable params — separator goes above it
- Nodes with ONLY pure inputs and connectable params have NO separator

### Code DS integration

Component visual classes come from the design system database (`tokens/sombra.ds.json`). When adding new UI for a node:
- Use `ds.*` references from `@/generated/ds` for all visual classes (fill, stroke, text styles, hover states, etc.)
- If a new component is needed, add it to the DB first, run `npm run tokens`, then wire the generated classes
- Only runtime-dynamic classes (conditional on JS state) should be inline

### Variable collections reference

Key variable collections (full IDs in Claude memory file `figma-ds.md`):
- **UI Colors** (17:7) — surface, fg, edge, indigo tokens with Dark/Light modes
- **Port Types** (17:21) — handle stroke colors with Dark/Light modes
- **Spacing** (17:914) — xs(4), sm(6), md(8), lg(12), xl(16), 2xl(24)
- **Radius** (17:921) — sm(4), md(8), lg(10), full(9999)
- **Sizes** (43:3517) — handle(12), button-sm(20), input-sm(22), input-md(28), swatch(24), node-min-w(160), thumb(16), track-h(6)

---

## 7. Node Inventory

| Type | Label | Category | File | Features |
|---|---|---|---|---|
| `float_constant` | Number | Input | `input/float-constant.ts` | — |
| `color_constant` | Color | Input | `input/color-constant.ts` | color param |
| `vec2_constant` | Vec2 | Input | `input/vec2-constant.ts` | — |
| `uv_transform` | UV Transform | Input | `input/uv-coords.ts` | coords input (auto_uv), connectable (5 SRT params) |
| `random` | Random | Input | `input/random.ts` | connectable (min/max), Decimals param, hidden seed, custom component (RandomDisplay), per-instance hash |
| `time` | Time | Input | `input/time.ts` | uniform |
| `resolution` | Resolution | Input | `input/resolution.ts` | uniform |
| `arithmetic` | Math | Math | `math/arithmetic.ts` | enum, dynamicParams, connectable, hidden |
| `trig` | Trig | Math | `math/trig.ts` | enum, connectable |
| `mix` | Mix | Math | `math/mix.ts` | connectable |
| `smoothstep` | Smoothstep | Math | `math/smoothstep.ts` | — |
| `remap` | Remap | Math | `math/remap.ts` | — |
| `turbulence` | Turbulence | Math | `math/turbulence.ts` | — |
| `ridged` | Ridged | Math | `math/ridged.ts` | — |
| `noise` | Noise | Noise | `noise/noise.ts` | enum (noiseType + fractalMode), dynamicParams (octaves, lacunarity, gain), connectable, auto_uv, addFunction |
| `fbm` | FBM (retired) | Noise | `noise/fbm.ts` | retired, connectable (4 + seed), enum (noiseType + fractalMode), auto_uv, instance-unique function |
| `domain_warp` | Domain Warp | Noise | `noise/domain-warp.ts` | connectable (strength, freq, seed), enum (noiseType), auto_uv, warpedPhase output, addFunction |
| `hsv_to_rgb` | HSV to RGB | Color | `color/hsv-to-rgb.ts` | GLSL helper function |
| `brightness_contrast` | Brightness/Contrast | Color | `color/brightness-contrast.ts` | connectable |
| `color_ramp` | Color Ramp | Color | `color/color-ramp.ts` | enum, hidden param, dynamicParams (per-stop uniforms), custom component (ColorRampEditor), drawnByBody, structure |
| `dither` | Dither | Effect | `postprocess/pixel-grid.ts` | connectable (pixelSize, threshold, dither), enum (shape: square/circle/diamond/triangle), addFunction (bayer + SDF), gl_FragCoord, showWhen |
| `quantize_uv` | Quantize UV | Effect | `postprocess/quantize-uv.ts` | connectable (pixelSize), gl_FragCoord, frozen-ref UV output |
| `fragment_output` | Output | Output | `output/fragment-output.ts` | master output (one per graph) |

All files are under `src/nodes/`. Use the closest match as a starting template for new nodes.

---

## File organization

```
src/nodes/
├── types.ts            # NodeDefinition, PortDefinition, NodeParameter, GLSLContext, addFunction
├── registry.ts         # NodeRegistry singleton, registerNode/registerNodes
├── type-coercion.ts    # Coercion rules, coerceType, areTypesCompatible
├── index.ts            # ALL_NODES array, initializeNodeLibrary, re-exports
├── input/              # Constants, UV, time, resolution
├── math/               # Arithmetic, trig, mix, smoothstep, remap, turbulence, ridged
├── noise/              # Noise, FBM, domain warp
├── color/              # HSV to RGB, brightness/contrast, color ramp
├── postprocess/        # Dither (pixel grid + ordered dithering), quantize UV
└── output/             # Fragment output
```

**Compiler:** `src/compiler/glsl-generator.ts` (main), `topological-sort.ts`, `use-live-compiler.ts`
**UI:** `src/components/ShaderNode.tsx` (node renderer), `NodeParameters.tsx` (param controls), `NodePalette.tsx` (palette)
