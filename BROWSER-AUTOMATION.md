# Sombra Browser Automation Guide

Instructions for the Claude Chrome extension (or any browser automation tool) to programmatically create, wire, and manipulate nodes in Sombra via JavaScript injection.

## Prerequisites

Sombra must be running in the browser tab (dev server or deployed). On load, the app installs a dev bridge at `window.__sombra` (aliased as `sombra` in examples below).

```js
const sombra = window.__sombra
```

If `window.__sombra` is `undefined`, the page hasn't finished loading or the bridge is missing.

---

## Quick Reference

| Action | Code |
|---|---|
| List node types | `sombra.listNodeTypes()` |
| Describe a node type | `sombra.describeNode('noise')` |
| Create a node | `sombra.createNode('noise', {x:200, y:100}, {scale:8})` |
| Connect nodes | `sombra.connect(srcId, tgtId, 'value', 'color')` |
| Update params | `sombra.setParams(id, {scale: 12})` |
| Name a node (embed knob keys) | `sombra.renameNode(id, 'site.balance')` |
| Move a node | `sombra.moveNode(id, 300, 200)` |
| Remove a node | `sombra.removeNode(id)` |
| Remove an edge | `sombra.removeEdge(edgeId)` |
| Clear graph | `sombra.clearGraph()` |
| Describe current graph | `sombra.describeGraph()` |
| Get compiled shader | `sombra.getFragmentShader()` |
| Export graph payload | `sombra.exportGraph()` → `{ sombra: 2, nodes, edges, made? }` |
| Import graph (.sombra) | `sombra.importGraph({sombra?, nodes, edges})` |
| Manual compile | `sombra.compile()` |
| Share URL for current graph | `sombra.shareGraph()` |
| Compile IR→WGSL directly | `sombra.compileGraphIR(nodes, edges)` |
| GPU-validate WGSL | `sombra.validateWGSL(code)` / `validateAllWGSL()` / `validateAllSubgraphWGSL()` |
| Raw store access | `sombra.stores.graph/compiler/settings` (zustand: `.getState()`) |

---

## API Reference

### `sombra.createNode(type, position?, paramOverrides?) → nodeId`

Creates a node and adds it to the graph. Returns the new node's string ID.

- **type** `string` — Node type key (see Node Types below)
- **position** `{x, y}` — Canvas position in pixels. Default `{x:0, y:0}`
- **paramOverrides** `object` — Override default param values

```js
const noise = sombra.createNode('noise', {x: 200, y: 100}, {
  scale: 8,
  noiseType: 'worley'
})
```

### `sombra.connect(sourceId, targetId, sourcePort?, targetPort?) → edgeId`

Connects an output port to an input port. Returns the new edge's string ID.

- **sourcePort** — defaults to the first output of the source node
- **targetPort** — defaults to the first input of the target node that a user may wire (internal ports such as Stack's `backdrop` are skipped)
- If the target input already has a connection, the old one is replaced (single-wire-per-input)
- **Throws** when the canvas would refuse the same drag: no such port, an internal port, types that cannot coerce, or a wire that closes a loop

```js
sombra.connect(noiseId, outputId, 'value', 'color')
```

**Connectable params** are also valid targets. They share the same port ID as the param:

```js
// Wire a float into the noise node's 'scale' connectable param
sombra.connect(numberId, noiseId, 'value', 'scale')
```

### `sombra.setParams(nodeId, params)`

Merges new param values into an existing node.

```js
sombra.setParams(noiseId, { scale: 12, noiseType: 'value' })
```

### `sombra.renameNode(nodeId, label?)`

Sets a node's custom label (`node.data.label`); `''` or no label clears it back
to the type label. The label is trimmed (silently capped at 120 characters), is one undo
step, and never triggers a recompile (it is in no compile key). It is the name
an embed host binds to: knob keys derive from it, so a Number node labelled
`site.balance` publishes `site-balance-value` in every scene (EMBED.md §2).
Returns the stored label (`undefined` when cleared). `describeGraph()` lists
`label` on named nodes. Saved in `.sombra` files and share URLs.

```js
sombra.renameNode(numberId, 'site.balance')   // → 'site.balance'
sombra.renameNode(numberId, '')               // → undefined (back to "Number")
```

### `sombra.moveNode(nodeId, x, y)`

Repositions a node on the canvas.

### `sombra.removeNode(nodeId)`

Deletes a node and all edges connected to it.

### `sombra.removeEdge(edgeId)`

Deletes a single edge.

### `sombra.clearGraph()`

Removes all nodes and edges.

### `sombra.describeGraph()`

Returns a JSON description of the current graph:

```js
{
  nodes: [{ id, type, position: {x,y}, params: {...} }, ...],
  edges: [{ id, source, target, sourceHandle, targetHandle }, ...]
}
```

### `sombra.describeNode(type)`

Returns the full definition of a node type: inputs, outputs, params with their ranges and defaults.

```js
sombra.describeNode('noise')
// → { type, label, category, inputs: [...], outputs: [...], params: [...], ... }
```

### `sombra.listNodeTypes()`

Returns an array of `{ type, label, category }` for every registered node.

### `sombra.compile()`

Manually triggers shader compilation and pushes the result into the compiler
store (`cs.setShaders()` / `cs.markCompileSuccess()`) — it does **not** hand the
plan to a renderer; see `sombra.renderer` below. Returns `{ success, fragmentShader, vertexShader, errors }`.

### `sombra.getFragmentShader()`

Returns the current compiled fragment shader source string (or `null`).

### `sombra.exportGraph() → SombraFile`

Returns the current graph as the versioned payload object used inside a `.sombra` package:

```js
{
  sombra: 2,           // payload schema version
  nodes: [...],        // React Flow node array
  edges: [...]         // React Flow edge array
}
```

### `sombra.importGraph(graph)`

Replaces the current graph from a `.sombra` file or bare snapshot. Accepts both formats:

```js
// Versioned .sombra format
sombra.importGraph({ sombra: 2, nodes: [...], edges: [...] })

// Bare format (backward compatible)
sombra.importGraph({ nodes: [...], edges: [...] })
```

Import is undoable — the previous graph is pushed to the undo stack. Validates node types and graph structure; throws on invalid input.

---

### `sombra.shareGraph() → url`

Returns a compact share URL (`viewer.html#g=<base64url(deflate)>`) for the current graph. Image nodes embed their `imageData` (chunked base64 — large but functional).

### `sombra.renderer` — the live `ShaderRenderer`

`window.__sombra.renderer` is the live main-canvas renderer. `App.tsx` attaches
it after init (`sombra.renderer = r`, `src/App.tsx:271`) — it is NOT built inside
`installDevBridge()` (`src/dev-bridge.ts`), so it appears only once the editor has
mounted and created a renderer, and it is replaced on device-loss recovery.

It is a full `ShaderRenderer` instance (`src/renderer/types.ts`), so automation can
call `render()`, `updateUniforms()`, `setAnchor()`, `uploadImageTexture()`,
`updateRenderPlan()`, `setQualityTier()`, `getDevice()` (WebGPU only), etc., and
read `renderer.backend` (`'webgpu'` | `'webgl2'`). Note that `sombra.compile()`
does **not** push its plan into this renderer (see above) — call
`renderer.updateRenderPlan(plan)` yourself if you need the canvas to reflect it.

### Store actions worth knowing (`sombra.stores.graph.getState()`)

| Action | Notes |
|---|---|
| `undo()` / `redo()` | Param edits are undoable (coalesced per node within a sliding 800ms window); deletes are atomic (node + connected edges = one entry) |
| `removeElements(nodeIds, edgeIds)` | Atomic multi-delete — one history entry |
| `addNodes(nodes)` | Atomic multi-add — one history entry (used by multi-image file drops) |
| `replaceEdge(oldEdgeId, newEdge)` | Atomic reconnect (enforces single-wire-per-input) |
| `makeNode(ids) → id \| null` | Fold nodes of the open level into one made node (type `made:<defId>`). `unpackNode(id)` is the reverse |
| `openNode(id)` / `closeTo(depth)` | Go inside a made node / back out (`0` = the main canvas). **`nodes` and `edges` are always the open level**; `path` says how deep you are, `made` holds the definitions. `exportGraph()`, `compile()` and `shareGraph()` always cover the whole shader |
| `togglePin(nodeId, paramId)` | Inside a made node: show a setting on the outside, or take it back. `setOutsideValue(inputId, v)` sets it for the open copy |
| `makeSeparate(id)` / `updateMade(bundle)` | Give one copy its own insides / swap in the saved version everywhere. Each is one history entry |
| `updateNodeData(id, {params})` | What `setParams` calls under the hood |
| `setKnobOverride(id, paramId, { name?, hidden? })` | Rename or hide one embed knob (`data.knobs[paramId]`): `name: ''` back to the param label, `hidden: false` shows it. One history entry, never coalesced, no-op when unchanged, no recompile; saved to localStorage, `.sombra` files and share URLs. The Embed modal's knob table calls it. Use via `sombra.stores.graph.getState().setKnobOverride(...)` |
| `renameNode(id, label)` | What `renameNode` calls: one history entry (never coalesced with a param drag); no-op when the normalised label is unchanged. The node title's pencil / double-click calls it too |
| `setSectionCollapsed(id, section, collapsed)` | Open / collapse a node-body section — `'transform'` (default collapsed), or `'node'` to fold the whole node to its header (default open). View state stored on the node as `data.ui.collapsed` (only non-default values; an untouched node has no `ui`): saved to localStorage and `.sombra` files, left out of share URLs, manifests and artifacts. **No history entry**, undo/redo keep the current state, and no recompile |
| `editStackLayers(stackId, edit)` | Every Stack layer change — `{kind:'add'}`, `{kind:'remove', id}`, `{kind:'reorder', from, to}` (TOP-first indices, as the layer list shows them), `{kind:'toggleVisible', id}`, `{kind:'blend', id, blendMode}`. Writes the layer list AND strips a removed layer's wires in one entry, so one undo restores both. `params.layers` itself is stored BOTTOM-first. Opacity is an ordinary param: `setParams(id, {opacity_<layerId>: v})` |

### Forcing the WebGL2 backend

Append `?backend=webgl2` to the editor URL — the only way to exercise the fallback in a WebGPU-capable browser. Disables the IR/WGSL path (`useIR=false`) so IR failures can't false-flag a working GL render.

---

## Shader Embed Player API (`window.Sombra`)

The standalone embed player (`src/embed/`, built to `dist/embed/sombra-player.<version>.umd.js`) is separate from the editor's `window.__sombra` dev bridge. It exposes a global `Sombra` (UMD) for driving a published shader on any host page. Full docs in `EMBED.md`.

```ts
window.Sombra = {
  mount(el: HTMLElement, opts: MountOptions): Promise<SceneHandle>
  init(): void        // idempotent scan + mount of all [data-sombra-scene]
  version: string     // EMBED_VERSION
}
```

- **`Sombra.mount(el, { scene, variables?, autoplay?, debug?, onLoad?, onError? })`** — decodes a base64url `SceneArtifact`, reuses `createShaderRenderer` (WebGPU→WebGL2), and returns a `SceneHandle`. Never rejects: on failure it logs `[Sombra] …`, calls `onError`, and returns a no-op handle.
- **`SceneHandle`** — `set(key, value)`, `get(key)`, `variables(): KnobDescriptor[]`, `play()`, `pause()`, `resize()`, `destroy()`, `on('load'|'error'|'contextlost', cb)`. Knobs are addressed by their friendly `key` (slugified param label, deduped).
- **`data-sombra-*` attributes** — `data-sombra-scene` (required, the artifact), `data-sombra-autoplay` (`"false"` mounts paused), `data-sombra-debug` (`"true"` writes init errors into the element).

### `verify-embed-smoke.ts` (end-to-end automation)

`scripts/verify-embed-smoke.ts` drives the dev harness with `playwright-core`:

```bash
npm run dev                                # terminal 1 (serves /sombra/embed-dev.html)
npx tsx scripts/verify-embed-smoke.ts      # terminal 2 (needs a Chromium binary)
```

It waits for `window.__embedHandle`, samples the first canvas for non-black pixels, and calls `handle.set()` on the first knob. Override the URL with `EMBED_DEV_URL`. If no Chromium binary is present, run the two `page.evaluate` bodies manually in the console at `http://localhost:5173/sombra/embed-dev.html`.

---

## `.sombra` File Format

Sombra graphs are saved as compressed binary `.sombra` packages. The on-disk
container is self-identifying and has this layout:

| Bytes | Meaning |
|---|---|
| `0..6` | ASCII magic `SOMBRA\0` |
| `7` | Package/container version (`1`) |
| `8..` | Deflated UTF-8 JSON payload |

Inflating the payload produces the editable, versioned graph envelope:

```json
{
  "sombra": 2,
  "nodes": [...],
  "edges": [...]
}
```

- **Package version** — version of the binary/compression container. Independent from the payload schema.
- **`sombra`** — payload schema version (integer). Distinct from the package version and `GRAPH_SCHEMA_VERSION` used for localStorage.
- **`nodes` / `edges`** — same shape as React Flow's node/edge arrays (position, data, handles, etc.)
- **`made`** — only when the shader has nodes the user made: an array of `{ id, name, nodes, edges, inputs, outputs, rev? }`, including nested ones. A node of type `made:<id>` refers to one. Validated by `src/made/read-made.ts`.
- **Settings are NOT included** — preview mode, split sizes, etc. are UI preferences, not graph content.
- **Per-node view state IS included** — `data.ui.collapsed` (which node-body sections are open and which nodes are folded; see `setSectionCollapsed`). Absent = defaults; files without it load as before.
- **File extension:** `.sombra`. Legacy plain-JSON `.sombra` files and `.json` files remain importable.

The **GraphToolbar** in the top-left of the canvas provides Save (download) and Open (upload) buttons for `.sombra` files.

The canvas also accepts typed file drops: supported images append Image nodes after
the shared downscaler runs, while one `.sombra` file validates and asks for
confirmation before replacing the graph. The format registry and extension steps
are documented in [`docs/file-drop-formats.md`](docs/file-drop-formats.md).

---

## Node Types (52 total)

### Input

| Type | Label | Inputs | Outputs | Params |
|---|---|---|---|---|
| `uv_transform` | UV Transform | `coords` (vec2, auto_uv) | `uv` (vec2) | `srt_scaleX` (connectable), `srt_scaleY` (connectable), `srt_rotate` (connectable), `srt_translateX` (connectable), `srt_translateY` (connectable) |
| `color_constant` | Color | — | `color` (color, RGBA) | `color` |
| `mouse` | Pointer | — | `position` (vec2), `velocity` (vec2), `active` (float, shown as Presence), `pressure` (float) | `smoothing` |
| `curve` | Curve | — | `curve` (curve: points, not a per-pixel value) | `points`: `{x, y, kind: 'smooth'\|'corner'\|'step', in?: [dx, dy], out?: [dx, dy]}[]`; `in` / `out` are bezier handles as offsets, left out = automatic |
| `field` | Field | `shape` (labelled Source; color, textureInput), `position` (vec2), `curve` (curve) | `field` (float) | `shapeType`, `x`, `y`, `size`, `rotate`, `inner`, `strength`, `curve` |
| `float_constant` | Number | — | `value` (float) | `value` |
| `vec2_constant` | Vec2 | — | `value` (vec2) | `x`, `y` |
| `time` | Time | — | `time` (float) | `speed` (connectable) |
| `resolution` | Resolution | — | `resolution` (vec2) | — |
| `random` | Random | — | `value` (float) | `min` (connectable), `max` (connectable), `decimals` |
| `image` | Image | `coords` (vec2) | `color` (color, RGBA — sampled rgb+a), `alpha` (float, unchanged separate alpha port) | `fitMode` (enum: contain/cover), `hostSupplied` (bool: a published scene lets the host replace the picture via `setImage`; the uploaded picture is the placeholder, the node label its public name), `cropX`, `cropY`, `cropW`, `cropH` (hidden, uniform; the part of the picture used, 0..1 of the source from its top-left; default 0,0,1,1), `srt_scale` (connectable), `srt_rotate` (connectable), `srt_translateX` (connectable), `srt_translateY` (connectable) |

### Math

| Type | Label | Inputs | Outputs | Params |
|---|---|---|---|---|
| `arithmetic` | Math | `in_0`..`in_N` (float, connectable sliders) | `result` (float) | `operation` (enum: add/subtract/multiply/divide), `in_0`..`in_N` (-10..10; unset = 0 for add/subtract, 1 for multiply/divide) |
| `trig` | Trig | `value` (float) | `result` (float) | `func` (enum: sin/cos/tan/abs), `frequency` (connectable), `amplitude` (connectable), `phase` (connectable, −100..100 % of one cycle; not for abs) |
| `mix` | Mix | `a` (color), `b` (color) | `result` (color) | `factor` (connectable) |
| `remap` | Remap | `value` (float) | `result` (float) | `inMin` (connectable), `inMax` (connectable), `outMin` (connectable), `outMax` (connectable) — all uniform, inline sliders |
| `clamp` | Clamp | `value` (float) | `result` (float) | `min` (connectable), `max` (connectable) |
| `power` | Power | `base` (float) | `result` (float) | `exponent` (connectable) |
| `round` | Round | `value` (float) | `result` (float) | `mode` (enum: floor/ceil/fract/round/sign) |
| `smoothstep` | Smoothstep | `x` (float) | `result` (float) | `min` (connectable), `max` (connectable) |

### Noise

| Type | Label | Inputs | Outputs | Params |
|---|---|---|---|---|
| `noise` | Noise | `coords` (vec2, auto_uv), `phase` (float) | `value` (float) | `srt_scale` (connectable), `srt_rotate` (connectable), `srt_translateX` (connectable), `srt_translateY` (connectable), `noiseType` (enum: simplex/value/worley/worley_fast/worley2d/box), `fractalMode` (enum: none/standard/turbulence/ridged), `seed` (connectable); with a fractal mode on also `octaves`, `lacunarity`, `gain` (connectable) |
| `fbm` | FBM (retired: only for graphs saved with it, not in the panel, search or `listNodeTypes()`; use `noise` with a `fractalMode`) | `coords` (vec2, auto_uv), `phase` (float) | `value` (float) | `srt_scale` (connectable), `srt_rotate` (connectable), `srt_translateX` (connectable), `srt_translateY` (connectable), `noiseType` (enum: simplex/value/worley/worley_fast/worley2d/box), `fractalMode` (enum: standard/turbulence/ridged), `octaves` (connectable), `lacunarity` (connectable), `gain` (connectable), `seed` (connectable) |

### Color

| Type | Label | Inputs | Outputs | Params |
|---|---|---|---|---|
| `hsv_to_rgb` | HSV to RGB | `h` (float), `s` (float), `v` (float) | `rgb` (color, RGBA — alpha always 1.0) | — |
| `hue_shift` | Hue / Saturation | `color` (color), `field` (float; any type, brightness × alpha: 1 = full effect, 0 = none) | `result` (color, alpha passthrough) | `shift` (connectable, degrees −180..180; grey-axis rotation, luma-stable), `saturation` (connectable, −100 grey .. 0 unchanged .. 100), `lightness` (connectable, −100 black .. 0 unchanged .. 100 white) |
| `brightness_contrast` | Brightness/Contrast | `color` (color), `field` (float; any type, brightness × alpha: 1 = full effect, 0 = none) | `result` (color) | `brightness` (connectable), `contrast` (connectable), `preserveAlpha` (bool, default false — when true, only rgb channels are affected and alpha passes through unchanged) |
| `color_ramp` | Color Ramp | `t` (float) | `color` (color, RGBA — stops carry alpha) | `interpolation` (enum: smooth/linear/constant) |
| `invert` | Invert | `color` (color) | `result` (color) | `preserveAlpha` (bool, default false — when true, only rgb channels are inverted and alpha passes through unchanged) |
| `grayscale` | Grayscale | `color` (color, RGBA in) | `result` (float, unchanged) | `mode` (enum: luminance/average/lightness) |
| `posterize` | Posterize | `color` (color) | `result` (color) | `levels` (connectable), `preserveAlpha` (bool, default false — when true, only rgb channels are posterized and alpha passes through unchanged) |
| `stack` | Stack | `layer_<id>` per layer (color, `textureInput`, default transparent — hidden layers keep their port); `backdrop` is **internal** (wired by multi-pass expansion only — refused on connect, pruned on load) | `color` (color, RGBA — composited alpha) | `layers` (hidden; see **Stack Layers**), `nextLayerNumber` (hidden), `blendSpace` (enum: srgb/linear, segmented), per layer `opacity_<id>` and `mask_<id>` (connectable, 0..1, uniform) |

### Distort

| Type | Label | Inputs | Outputs | Params |
|---|---|---|---|---|
| `turbulence` | Turbulence | `value` (float) | `result` (float) | — |
| `ridged` | Ridged | `value` (float) | `result` (float) | — |
| `warp` | Warp | `source` (color, textureInput), `coords` (vec2, auto_uv), `phase` (float), `field` (float; any type, brightness × alpha: 1 = full effect, 0 = none) | `color` (color, RGBA — full vec4 sampled), `warped` (vec2), `warpedPhase` (float) | `srt_scale` (connectable), `srt_rotate` (connectable), `srt_translateX` (connectable), `srt_translateY` (connectable), `noiseType` (enum: simplex/value/worley/worley_fast/worley2d/box), `strength` (connectable), `seed` (connectable), `warpDepth` (enum: 2/3), `edge` (enum: clamp/repeat/mirror) |
| `polar_coords` | Polar Coordinates | `source` (color, textureInput), `coords` (vec2, auto_uv) | `color` (color, RGBA — full vec4 sampled), `polar` (vec2) | `mode` (enum: forward/inverse), `centerX` (connectable), `centerY` (connectable) |
| `tile` | Tile | `source` (color, textureInput), `coords` (vec2, auto_uv) | `color` (color, RGBA — full vec4 sampled), `uv` (vec2) | `countX` (connectable), `countY` (connectable), `mirror` (enum: none/x/y/xy) |
| `displace` | Displace | `source` (color, textureInput), `map` (color; mid grey = no move), `field` (float; any type, brightness × alpha: 1 = full effect, 0 = none) | `color` (color, RGBA) | `mapMode` (enum: luma/rg), `strengthX` (connectable, reference px), `strengthY` (connectable, reference px), `edge` (enum: clamp/repeat/mirror) |

### Effect

| Type | Label | Inputs | Outputs | Params |
|---|---|---|---|---|
| `blur` | Gaussian Blur | `source` (color, textureInput) | `color` (color) | `radius` (connectable), `edgeMode` (enum: fit/repeat) |
| `pyramid_blur` | Pyramid Blur | `source` (color, textureInput) | `color` (color) | `radius` (NOT connectable — recompile; heavy large-static blur, radius-independent cost) |
| `kawase_blur` | Kawase Blur ⏱ (experimental) | `source` (color, textureInput) | `color` (color) | `radius` (connectable, uniform — animatable; fixed 5-pass full-res, cost independent of radius) |
| `pixelate` | Pixelate | `source` (color, textureInput), `field` (float, textureInput; any type, brightness × alpha: 1 = full block size, 0 = untouched) | `color` (color, RGBA — full vec4 sampled), `uv` (vec2) | `pixelSize` (connectable) |
| `reeded_glass` | Reeded Glass | `source` (color, textureInput), `field` (float; any type, brightness × alpha: 1 = full effect, 0 = none) | `color` (color, RGBA — full vec4 sampled/frosted), `coords` (vec2) | `srt_scale` (connectable), `srt_rotate` (connectable), `srt_translateX` (connectable), `srt_translateY` (connectable), `ribWidth` (connectable), `ior` (connectable), `curvature` (connectable), `bow` (connectable, -1..1, default 1), `frost` (connectable), `grain` (connectable, 0..16 CSS px, default 0 = per-device-pixel; 4 = the pre-rewrite lattice pitch), `direction` (enum: vertical/horizontal), `ribType` (enum: straight/wave/circular/noise), `waveShape` (enum: sine/triangle/square/sawtooth/chevron/u_shape; when ribType=wave), `noiseType` (enum: simplex/value/worley; when ribType=noise), `amplitude` (connectable; when ribType=wave|circular|noise), `wavelength` (connectable; when ribType=wave|circular|noise) |
| `glitch` | Glitch | `source` (color, textureInput), `field` (float; any type, brightness × alpha: 1 = full effect, 0 = none) | `color` (color, RGBA) | `amount`, `blockSize` (reference px), `rgbSplit` (reference px), `scanLines`, `speed` (redraws per second, 0 = still), `seed` (all connectable), `edge` (enum: clamp/repeat/mirror) |
| `dither` | Dither | `color` (color, `textureInput` — FBO-sampled when wired + colorSource=cell) | `result` (color — mask darkens RGB, **alpha always passes through**, never composited) | `pixelSize` (connectable), `colorSource` (enum: cell/live — default cell = per-cell block/true pixelation via FBO resample; live = per-pixel screen mask), `shape` (enum: square/circle/diamond/triangle/hexagon/plus/ring), `threshold` (connectable), `dither` (connectable; when shape=circle) |

### Output

| Type | Label | Inputs | Outputs | Params |
|---|---|---|---|---|
| `fragment_output` | Output | `color` (vec4, default `[0,0,0,1]`) | — | `alpha` (connectable; default 1.0), `alphaOp` (enum: replace/multiply/max/add/subtract/min/difference; default multiply), `quality` (enum: adaptive/low/medium/high), `anchor` (enum: tl/tc/tr/cl/center/cr/bl/bc/br; anchor-grid) |

### Pattern

| Type | Label | Inputs | Outputs | Params |
|---|---|---|---|---|
| `checkerboard` | Checkerboard | `coords` (vec2, auto_uv) | `color` (color), `value` (float) | `srt_scale` (connectable), `srt_rotate` (connectable), `srt_translateX` (connectable), `srt_translateY` (connectable), `tileMode` (enum: cellSize/density), `cellSize` (connectable; when tileMode=cellSize), `density` (connectable; when tileMode=density), `softness` (connectable), `colorA` (connectable), `colorB` (connectable) |
| `stripes` | Stripes | `coords` (vec2, auto_uv) | `color` (color), `value` (float) | `srt_scale` (connectable), `srt_rotate` (connectable), `srt_translateX` (connectable), `srt_translateY` (connectable), `width` (connectable), `gap` (connectable), `softness` (connectable), `colorA` (connectable), `colorB` (connectable) |
| `dots` | Dots | `coords` (vec2, auto_uv) | `color` (color), `value` (float) | `srt_scale` (connectable), `srt_rotate` (connectable), `srt_translateX` (connectable), `srt_translateY` (connectable), `gapX` (connectable), `gapY` (connectable), `radius` (connectable), `aspect` (connectable), `softness` (connectable), `colorA` (connectable), `colorB` (connectable) |
| `gradient` | Gradient | `coords` (vec2, auto_uv) | `color` (color, RGBA — stops carry alpha), `value` (float) | `srt_scale` (connectable), `srt_rotate` (connectable), `srt_translateX` (connectable), `srt_translateY` (connectable), `gradientType` (enum: linear/radial/angular/diamond), `drawMode` (enum: stretch/pinned; stretch = full-canvas field, pinned = anchor-relative px control points), `p0x`/`p0y` (connectable px, default 0/0; when drawMode=pinned — SHARED Start/Center point across all types), `p1x`/`p1y` (connectable px, default 150/0; when drawMode=pinned — SHARED End/Edge/Ref/Corner point across all types), `aspect` (connectable, default 1, min 0.1, max 4; when drawMode=pinned & gradientType=radial\|angular\|diamond — perpendicular-axis scale: elliptical radial/angular, rhombus diamond), `interpolation` (enum: smooth/linear/constant) |
| `shape` | Shape | `coords` (vec2, auto_uv; the shape's middle is at 0.5, 0.5) | `mask` (float, 1 inside), `distance` (float, signed, negative inside; 1 = 512 px) | `srt_scale` (connectable), `srt_rotate` (connectable), `srt_translateX` (connectable), `srt_translateY` (connectable), `shape` (enum: circle/box/polygon/star/ring/custom), `svg` (SVG text, hidden; custom, set `svgAspect` = drawn width / height with it), `size` (connectable px; not box; the longer side of a custom drawing), `width`/`height` (connectable px; box), `sides` (connectable; polygon), `points`, `inner` (connectable; star), `thickness` (connectable px; ring), `roundness` (connectable 0..1; box, polygon, star), `softness` (connectable px) |

### Vector

| Type | Label | Inputs | Outputs | Params |
|---|---|---|---|---|
| `split_vec3` | Split Vec3 | `vector` (vec3) | `x` (float), `y` (float), `z` (float) | — |
| `combine_vec3` | Combine Vec3 | `x` (float), `y` (float), `z` (float) | `vector` (vec3) | — |
| `split_vec2` | Split Vec2 | `vector` (vec2) | `x` (float), `y` (float) | — |
| `combine_vec2` | Combine Vec2 | `x` (float), `y` (float) | `vector` (vec2) | — |

---

## Port Types & Compatibility

| Type | Color | Can connect to |
|---|---|---|
| `float` | `#d4d4d8` (gray) | float, vec2, vec3, vec4, color (broadcast) |
| `vec2` | `#34d399` (green) | float (.x), vec2, vec3, vec4, color |
| `vec3` | `#60a5fa` (blue) | float (.x), vec2 (.xy), vec3, vec4, color |
| `vec4` | `#a78bfa` (purple) | float (.x), vec2 (.xy), vec3 (.rgb), vec4, color |
| `color` | `#fbbf24` (amber) | float (.x), vec2 (.xy), vec3, vec4, color |
| `sampler2D` | `#f472b6` (pink) | sampler2D (texture-input ports; creates a pass boundary) |

`color` is RGBA — a distinct, vec4-backed port type (not a `vec3` alias). It
coerces symmetrically with `vec3`: `vec3 → color` appends alpha `1.0`,
`color → vec3` drops alpha (`.rgb`). `color ↔ vec4` pass through unchanged
(same underlying shape). `float → color` broadcasts to an opaque gray
(`vec4(vec3(v), 1.0)`); `color → float` extracts `.x`. Rules live in
`src/nodes/type-coercion.ts` (GLSL) and `coerceTypeForIR` in
`src/compiler/ir-compiler.ts` (WGSL) — keep in parity.

---

## Key Concepts

### Auto-UV

Noise nodes have `coords` inputs with `default: 'auto_uv'`. When unconnected, the compiler generates screen-space UV automatically — no need to wire a UV Coordinates node for basic use.

### Connectable Params

Params marked `connectable: true` appear as both a slider AND an input handle on the node. When wired, the connection overrides the slider value. Target them by their param ID:

```js
sombra.connect(timeId, noiseId, 'time', 'scale')  // animate noise scale
```

### Preview Gizmo

Nodes can declare a `gizmo` (`GizmoConfig` in `src/nodes/types.ts`, authoring
details in `NODE_AUTHORING_GUIDE.md`) exposing draggable control-point
handles over the live preview. When exactly one node with a `gizmo` is
selected on the canvas, `PreviewGizmoOverlay` renders its visible points
(subject to `showWhen`) as draggable handles — positioned in CSS px relative
to the Output node's `anchor`, Y-up — and dragging a handle writes
straight to its bound `xParam`/`yParam` params (a uniform update, no
recompile). A `GizmoConfig` can also declare `aspectHandles` (a perpendicular
drag handle that writes a scalar `aspectParam`) and `outline` (an array of
non-interactive `GizmoOutline`s — `ellipse`/`diamond` shapes drawn from a
`centerPoint`/`endPoint` pair and an `aspectParam`; each entry is filtered by
its own `showWhen` and rendered independently, so a node can show more than
one outline shape at once gated by different param values). A gizmo can
instead declare a `figure`, an outline plus handles worked out from the
settings; `shape` does, so its handles sit on the shape itself. `gradient`
declares points: its `p0`/`p1` diamond handles (shared Start/
Center → End/Edge/Ref/Corner across all types) and its `asp` aspect handle
render only when `drawMode: 'pinned'` (the aspect handle further gated to
`gradientType: radial|angular|diamond`); the outline renders an ellipse for
radial/angular and a diamond for diamond.

### Dynamic Inputs

The Math node (type `arithmetic`) has 2-16 values, each a slider that can be wired. Control the count via the hidden `inputCount` param:

```js
const math = sombra.createNode('arithmetic', {x:0, y:0}, {
  operation: 'add',
  inputCount: 4  // creates in_0, in_1, in_2, in_3
})
```

### Color Ramp Stops

The Color Ramp node (and Gradient) stores gradient stops in `params.stops`. Each
stop's `color` is RGBA — a 3-tuple `[r, g, b]` (legacy, alpha defaults to `1.0`)
or a 4-tuple `[r, g, b, a]`. A stop may carry an `id` (alphanumeric, unique in
the node); stops without one resolve to `s0`, `s1`, … by array index, and the
ramp editor writes ids back on its next edit. Each stop colour compiles to a
hidden uniform param `stop_<id>` (an embed knob `<node>-stop-<n>`, n by
position); edit colours through `stops`, not through `stop_*`. An optional `mid`
(0.05 to 0.95, default 0.5) is where the blend to the next stop is halfway. Moving
a stop or a midpoint only uploads uniforms; a new order, a shared place, or a
midpoint set or cleared recompiles:

```js
sombra.setParams(rampId, {
  interpolation: 'smooth',
  stops: [
    { position: 0.0, color: [0.1, 0.0, 0.2] },
    { position: 0.5, color: [0.4, 0.2, 0.8, 0.6] },
    { position: 1.0, color: [1.0, 0.9, 0.3] },
  ]
})
```

### Stack Layers

A Stack composites its layers bottom-up as a chain of passes (one per VISIBLE
layer; spec `docs/superpowers/specs/2026-09-11-stack-compositing-node-design.md`).
`params.layers` is stored **bottom-first** (index 0 composites first); the node's
layer list shows it top-first. Each layer: `{ id, name, blendMode, visible }` —
`id` is alphanumeric and stable (ports are `layer_<id>`, `opacity_<id>`, `mask_<id>`),
`name` is assigned at creation and never derived from position. Blend modes:
normal, darken, multiply, colorBurn, linearBurn, lighten, screen, colorDodge,
linearDodge, overlay, softLight, hardLight, vividLight, linearLight, pinLight,
hardMix, difference, exclusion, subtract, divide, hue, saturation, color, luminosity.

Change layers through `editStackLayers` (see **Store actions**) rather than
`setParams`, so wires and undo stay right:

```js
const G = sombra.stores.graph.getState()
G.editStackLayers(stackId, { kind: 'add' })                    // new top layer, "Layer N"
G.editStackLayers(stackId, { kind: 'blend', id: 'l2', blendMode: 'multiply' })
G.editStackLayers(stackId, { kind: 'reorder', from: 0, to: 2 }) // TOP-first indices
sombra.connect(srcId, stackId, 'color', 'layer_l2')
sombra.setParams(stackId, { opacity_l2: 0.6 })                  // uniform fast path
```

An empty list (or every layer hidden) outputs transparent and shows no thumbnail.

### Output node: Color, Alpha & Premultiplication

The `color` input is `vec4`. A `vec3` source coerces with alpha `1.0`; a `vec4` or `color` source's real alpha passes through unchanged. The connectable `alpha` input (default `1.0`) is combined with that color-derived alpha via the `alphaOp` param (`replace/multiply/max/add/subtract/min/difference`, default `multiply`) to produce the final alpha `a`. The node's actual write is premultiplied: `vec4(rgb * a, a)`. Graphs that never touch alpha (`a = 1`) render pixel-identical to before — output stays opaque.

```js
sombra.setParams(outputId, { alphaOp: 'multiply' })
sombra.connect(alphaSourceId, outputId, 'value', 'alpha')
```

Both the WebGL2 and WebGPU renderers clear the canvas to transparent (`a = 0`) before drawing, so any non-opaque output composites over the host page — relevant for embeds, shared-link previews, and `viewer.html`. This is separate from the editor's own backdrop (see **Settings Control** — `previewBackground`), which is a view-only checker/solid/none backdrop behind the preview canvas and never affects the rendered/exported output.

### Legacy-graph alpha behavior changes

Nodes whose alpha output changes for pre-RGBA-migration graphs (all previously assumed opaque, `a = 1.0` throughout):

- `invert`, `posterize`, `brightness_contrast` — now edit alpha along with RGB by default. Set `preserveAlpha: true` to restore the old opaque-passthrough behavior (only RGB channels are affected; alpha passes through unchanged).
- `dither` (`pixel_grid` template) — masks color by the computed shape/dither mask. **Alpha rule:** mask/effect primitives never feed a composite into the alpha channel — `result = vec4(color.rgb * mask, color.a)`, alpha always passes through untouched (masked-out cells are opaque black, never transparent; no invented alpha, no premultiply/cutout option). Color per cell is controlled by `colorSource`: `cell` (default) resamples the upstream FBO at each cell centre (`textureInput` → pass boundary; true pixelation), `live` uses the per-fragment color (screen-space mask, single value).

---

## Auto-Compilation

The app auto-compiles after any graph change (100ms debounce). You normally don't need to call `sombra.compile()` manually — just create/connect/update nodes and the preview updates live.

If auto-compile is disabled:

```js
sombra.stores.settings.getState().setAutoCompile(false)  // disable
sombra.compile()  // manual trigger
```

---

## Raw Store Access

For advanced manipulation, the three Zustand stores are exposed directly:

```js
sombra.stores.graph.getState()      // { nodes, edges, addNode, removeNode, ... }
sombra.stores.compiler.getState()   // { fragmentShader, errors, ... }
sombra.stores.settings.getState()   // { previewMode, splitDirection, ... }
```

Subscribe to state changes:

```js
sombra.stores.graph.subscribe(state => {
  console.log('Graph changed:', state.nodes.length, 'nodes')
})
```

The node registry is also available:

```js
sombra.registry.get('noise')       // full NodeDefinition
sombra.registry.getAll()           // all definitions
sombra.registry.getCategories()    // ['Color', 'Input', 'Math', 'Noise', ...]
```

---

## Example: Build a Complete Shader

```js
const s = window.__sombra

// Start fresh
s.clearGraph()

// Create nodes
const time   = s.createNode('time',            {x: 0,   y: 0},   {speed: 0.3})
const noise  = s.createNode('noise',           {x: 250, y: 0},   {scale: 6, noiseType: 'simplex'})
const fbm    = s.createNode('noise',           {x: 500, y: 0},   {fractalMode: 'standard', octaves: 4, lacunarity: 2.0, gain: 0.5})
const ramp   = s.createNode('color_ramp',      {x: 750, y: 0})
const output = s.createNode('fragment_output',  {x: 1000, y: 0})

// Wire: Time → Noise.phase, FBM.value → Ramp.t, Ramp.color → Output.color
s.connect(time,  noise,  'time',  'phase')
s.connect(fbm,   ramp,   'value', 't')
s.connect(ramp,  output, 'color', 'color')

// Set color ramp palette
s.setParams(ramp, {
  stops: [
    { position: 0.0, color: [0.05, 0.0, 0.15] },
    { position: 0.3, color: [0.2, 0.05, 0.5] },
    { position: 0.6, color: [0.1, 0.4, 0.8] },
    { position: 1.0, color: [0.9, 0.95, 1.0] },
  ]
})
```

---

## Example: Inspect and Modify Existing Graph

```js
const s = window.__sombra

// See what's in the graph
const graph = s.describeGraph()
console.log(graph.nodes)  // [{id, type, position, params}, ...]
console.log(graph.edges)  // [{id, source, target, sourceHandle, targetHandle}, ...]

// Find the noise node
const noiseNode = graph.nodes.find(n => n.type === 'noise')
if (noiseNode) {
  // Change it to Worley noise with higher scale
  s.setParams(noiseNode.id, { noiseType: 'worley', scale: 15 })
}

// Find and remove a specific edge
const edgeToRemove = graph.edges.find(e => e.sourceHandle === 'value')
if (edgeToRemove) s.removeEdge(edgeToRemove.id)
```

---

## Example: Discover Node Capabilities

```js
const s = window.__sombra

// What node types are available?
console.table(s.listNodeTypes())

// What does the Noise node accept?
const noise = s.describeNode('noise')
console.log('Inputs:', noise.inputs)
// → [{id:'coords', type:'vec2'}, {id:'phase', type:'float'}]
console.log('Params:', noise.params)
// → [{id:'scale', connectable:true, min:0.1, max:50, default:5}, ...]
```

---

## Settings Control

```js
const settings = sombra.stores.settings.getState()

// Switch preview mode
settings.setPreviewMode('floating')     // or 'docked', 'fullwindow', 'background'
settings.setSplitDirection('horizontal') // or 'vertical' (for docked mode)
settings.dockPreview('horizontal')       // what the toolbar buttons do: dock; from floating, on the side the preview covers most

// Adjust layout
settings.setSplitPct('vertical', 40)    // 40% preview in vertical split
settings.setFloatingPosition({x: 100, y: 100})
settings.setFloatingSize({width: 600, height: 400})

// Preview backdrop (view-only — never baked into the render/export)
settings.previewBackground   // { mode: 'checker' | 'solid' | 'none', color: string }, default { mode: 'checker', color: '#1a1a2e' }
settings.setPreviewBackground({ mode: 'solid', color: '#000000' })
```
