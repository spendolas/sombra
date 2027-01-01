# Embedding Sombra shaders

Publish a finished shader from the Sombra editor and drop it onto any third‑party
website with a copy‑paste snippet. A standalone **player** bundle (renderer +
decoder + performance harness — **no React, no xyflow, no compiler, no nodes**)
decodes the shader and drives the render loop. A small JS API (`Sombra.mount`)
exposes every knob to the host page so the surrounding site can drive the shader.

- **Two file types (distinct extensions):**
  - **`.sombra`** — the **editor graph** (compressed binary package containing
    `{ sombra, nodes, edges }`). What the editor saves/opens; editable after
    decoding. Handled by `src/utils/sombra-file.ts`; legacy JSON remains readable.
  - **`.ombra`** — the **compiled shader** (this doc's artifact: deflated binary
    `SceneArtifact`, no graph). What the player renders; not editable. A `.ombra`
    is the *compiled output* of a `.sombra` and can't be turned back into one.
- **Editor entry point:** the `</>` (code) button in the graph toolbar opens the
  Embed modal. It compiles the current graph and offers a **Download .ombra**
  file plus copy-paste snippets (hosted, inline, iframe). Under the JavaScript
  control snippet it lists the scene's knobs (`KnobTable`): every manifest key
  with its type, default and range, named knobs first, a click copies the key,
  and a notice when two labels clash (see *Named knobs* below).
- **Two scene transports:**
  - **Hosted file (primary):** download a `.ombra` file (deflated binary — *no*
    base64, ~25% smaller than inline), host it anywhere, and reference it with
    `data-sombra-src="<url>"`. The player `fetch`es and inflates it.
  - **Inline:** the whole artifact base64url-encoded into `data-sombra-scene` —
    self-contained, no hosting, but a large attribute. Good for small scenes.
- **Player bundle:** `dist/embed/sombra-player.<version>.umd.js`, served from
  `<origin>/embed/` — whatever origin hosts the editor (`https://sombra.sh/embed/`
  in production). Snippet URLs are derived from that origin at build time, never
  baked in (see `embedHostBase` in `src/embed/publish.ts`).
- **Scope (v1):** *frozen* scenes — the compiled shader plus a manifest of knobs
  (unwired `updateMode:'uniform'` params) the host can set at runtime. The graph
  itself is not shipped; the artifact carries only compiled output. The artifact
  reserves `kind: 'frozen'` with a door open for a future `kind: 'live'`.

---

## 1. Quick start

Every embed variant auto-mounts *and* is controllable — you don't choose between
"simple" and "developer" up front. Pick a **transport**: a hosted `.ombra` file
(primary), the inline artifact, or the isolated `iframe` fallback.

### Hosted file (primary) — `data-sombra-src`

Download the `.ombra` file from the Embed modal, host it anywhere, and reference
its URL. The player lazy-loads once (cached across embeds and sites), then fetches
+ inflates the file and mounts it. Tiny snippet regardless of scene size.

```html
<script>!function(){var s=window.Sombra;if(s&&s.init){s.init()}else{var i=document.createElement("script");i.src="https://sombra.sh/embed/sombra-player.0.3.0.umd.js";i.integrity="sha384-wvUtomGPJLfMWpVBbyiQX6aubhKhUfy5e1ACOKbA1s8V+UcCo9jashmkgyDrA1zE";i.crossOrigin="anonymous";i.onload=function(){Sombra.init()};i.onerror=function(){console.error("Sombra player failed to load (integrity check or network error)")};(document.head||document.body).appendChild(i)}}();</script>
<div id="sombra-shader" data-sombra-src="https://your-host.example/scene.ombra" style="width:100%;height:100%"></div>
```

> **CORS:** if the file is served from a different origin than the page, its host
> must send `Access-Control-Allow-Origin` (most static hosts can). Same-origin
> needs no config. On a 404 / CORS block / malformed file the player fires a
> `sombra:error` event and shows the fallback instead of crashing.

### Inline (self-contained) — `data-sombra-scene`

The whole artifact base64url'd into the attribute — no file to host, but a large
string. Best for small scenes / paste-and-forget.

```html
<script>!function(){var s=window.Sombra;if(s&&s.init){s.init()}else{var i=document.createElement("script");i.src="https://sombra.sh/embed/sombra-player.0.3.0.umd.js";i.integrity="sha384-wvUtomGPJLfMWpVBbyiQX6aubhKhUfy5e1ACOKbA1s8V+UcCo9jashmkgyDrA1zE";i.crossOrigin="anonymous";i.onload=function(){Sombra.init()};i.onerror=function(){console.error("Sombra player failed to load (integrity check or network error)")};(document.head||document.body).appendChild(i)}}();</script>
<div id="sombra-shader" data-sombra-scene="<BASE64URL_ARTIFACT>" style="width:100%;height:100%"></div>
```

### Control it (optional — same embed, no second mount)

Grab the handle when the scene goes live via the `sombra:load` event, or later
via `Sombra.get(idOrElement)`. This is the "developer mode" — it's just the embed
above plus a handle.

```html
<script>
  document.getElementById('sombra-shader').addEventListener('sombra:load', function (e) {
    var shader = e.detail.handle;              // or: Sombra.get('sombra-shader')
    shader.set('noise-scale', 3);              // flat key
    var noise = shader.nodes().find(function (n) { return n.type === 'noise'; });
    shader.set(noise.id, 'seed', 12);          // stable, node-directed
    shader.get(noise.id, 'scale');             // read current live value
  });
</script>
```

`Sombra.mount(el, { scene, onLoad })` or `Sombra.mount(el, { src, onLoad })` is
still available for hosts that prefer to mount explicitly rather than via the
`data-` attribute.

### iframe (isolated fallback)

Maximum isolation, zero host JS — but **heaviest at runtime** (it ships the graph
and recompiles in-frame) and exposes **no knob API**. Use only for strict-CSP
hosts or true paste-and-forget. Renders the viewer via the compact `#g=` hash.

```html
<iframe src="https://sombra.sh/viewer.html#g=<HASH>" style="width:100%;height:100%;border:0" allowfullscreen></iframe>
```

### Playing well with the host page

The player is a self-contained UMD bundle: its dependencies (e.g. `pako`) are
scoped inside it and are **not** written to the host's globals, so a host that
already uses `pako` is unaffected (verified by the Embed Tester's conflict mode).
The only global it defines is `window.Sombra`, and loading the bundle twice is a
no-op (the loader guards on `Sombra.init`, and auto-init is idempotent). It ships
no stylesheet — only inline styles on its own canvas/fallback — so it can't
restyle the host. On a heavy host (many live WebGL contexts) the embed still
mounts and its offscreen instances pause via IntersectionObserver.

The iframe path ships the *graph* (decoded and recompiled in‑iframe), not the
frozen artifact, so it is heavier at runtime but needs no player bundle and is
fully sandboxed.

---

## 2. The Scene Artifact

The artifact is produced by `src/embed/publish.ts` `publishScene(nodes, edges)`
and consumed by `src/embed/player.ts` `mount()`. It ships in one of two transports
— inline in the attribute, or as a hosted file — that differ only in the final
encoding step (base64 vs raw binary); the artifact itself is identical.

### Pipeline

```
graph (nodes+edges)
  → compileGraph / compileGraphIR        (RenderPlan, GLSL + WGSL passes)
  → stripPlan(plan)                      (drop vertex shaders)
  → SceneArtifact { plan, manifest, images, meta }
  → JSON.stringify → pako.deflate → ┬─ base64url   (encodeArtifact  → inline string)
                                    └─ raw bytes    (encodeArtifactBytes → .ombra file)
```

On the player side the reverse runs — `decodeArtifact` (base64) or
`decodeArtifactBytes` (fetched `ArrayBuffer`) → `reconstructPlan` — then
`createShaderRenderer(canvas).updateRenderPlan(plan)`.

`publishScene` returns both forms: `sceneB64` (inline) and `sceneBytes`
(`Uint8Array`, the `.ombra` file), plus `sizeBytes`/`fileBytes` for each.

### Shape (`src/embed/artifact.ts`)

```ts
interface SceneArtifact {
  v: 1
  kind: 'frozen'                 // reserved: future 'live'
  plan: SerializedPlan           // RenderPlan minus every vertex shader
  manifest: KnobDescriptor[]     // one per host-settable knob
  images: ImageAsset[]           // baked image textures (data URLs)
  meta: { anchor: [number, number]; timeSpeed: number }
  hostImages?: HostImage[]       // host-supplied Image nodes (omitted when none): { name, nodeId, sampler, aspectUniform? }
}

interface KnobDescriptor {
  key: string                    // node-scoped, deduped: "noise-scale", "noise-2-scale"
  uniform: string                // wire name: "u_<nodeId>_<param>"
  nodeId: string                 // stable node id — pass to set(nodeId, param, value)
  node: string                   // owning node's display name: "Noise", "Noise 2"
  nodeType: string               // machine node type: "noise" — filter with nodes()
  param: string                  // friendly param slug: "scale" (matches the key suffix)
  label: string                  // the param's own label: "Scale"
  type: 'float' | 'vec2' | 'vec3' | 'color'
  glslType: 'float' | 'vec2' | 'vec3' | 'vec4'
  min?: number; max?: number; step?: number
  default: number | number[]
  named?: true                   // owning node has an author label (absent otherwise)
  group?: 'stops'                // ramp-stop knobs only (Color Ramp, Gradient)
  index?: number                 // ramp stops: 0..N-1 by ascending position
  position?: number              // ramp stops: the stop's position at publish time
}
// variables() returns Knob = KnobDescriptor & { value }; nodes() returns
// NodeInfo = { id, name, type, params: Knob[] }.
```

Keys are **node-scoped** — `<node>-<param>` (e.g. `noise-scale`, `noise-2-scale`,
`warp-offset-x`) — so a knob is traceable to the effect it drives even when many
nodes expose same-named params. The host discovers them at runtime via
`shader.nodes()` / `shader.variables()`.

**Renaming and hiding a knob (editor).** In the Embed modal's knob table each
row has a Name field and an eye. The name replaces the param half of the key:
renaming Balance's "Value" to "Amount" publishes `site-balance-amount` (and the
descriptor's `label` becomes "Amount"). The eye hides a knob: it is left out of
the published manifest, so `set()`, `get()`, `variables()` and `nodes()` no
longer know it, and its uniform keeps the value it had in the editor. Both are
stored per node as `node.data.knobs[paramId] = { name?, hidden? }` — one undo
step, no recompile, kept in `.sombra` files and share links. A hidden knob keeps
its key, so showing it again does not move it. A custom name that collides with
another knob of the same node is numbered (`-2`) and marked in the table. The
player is unchanged: hiding and renaming only change the manifest it is given.

**Named knobs — the stable contract.** Give a node an author label (dev bridge
`renameNode(id, label)`; the editor rename UI is still to be designed) and its
knobs key off that label: a Number node labelled `site.balance` publishes
`site-balance-value` in *every* scene, whatever else the graph contains, and its
knobs carry `named: true`. This is what a host should bind to; `mount(el, {
variables: { 'site-balance-value': -1 } })` then makes the very first frame
correct. The node-name rules, in order:

1. **Labelled nodes claim first**, in graph (saved node-array) order. The label
   is trimmed (silently capped at 120 characters), then slugged (`site.balance` →
   `site-balance`). Two labels that slug the same are de-duplicated `Label`,
   `Label 2`, `Label 3` in graph order — a clash the author should fix, since
   only the first keeps the expected key. The Embed modal warns about it:
   `publishScene` returns `clashes` (from `buildManifestWithClashes`) beside the
   manifest — the numbered nodes and the label that kept the slug — and the
   knob table shows a notice plus a mark on each numbered key. The clash list
   is editor-only and never enters the artifact.
2. **Unlabelled nodes** get their type label ("Noise"), numbered " 2"/" 3" in
   uniform order, skipping any slug a label already claimed — so an unlabelled
   Noise next to a Noise labelled `Noise` becomes `noise-2-…`.

A scene with no labels publishes a manifest **byte-identical** to the pre-label
format (`named` is omitted, never `false`), asserted against a frozen snapshot by
`verify-manifest.ts`. Old players ignore `named`.

**Ramp-stop knobs.** Every Color Ramp and Gradient stop colour is a runtime
`vec4` uniform, so a ramp with N stops publishes N knobs, in ascending position
order at publish time:

```
key "<node>-stop-<n>"   param "stop-<n>"   label "Stop <n>"   n = 0..N-1 by position
type "color"  glslType "vec4"  default [r, g, b, a]  group "stops"  index n  position p
```

A ramp labelled `site.palette` gives `site-palette-stop-0…`. Set one with
`handle.set('site-palette-stop-2', [r, g, b, a])` — alpha included, no recompile,
no extra pass; a 3-tuple is padded to alpha 1 as for any colour knob. Positions,
midpoints and the interpolation mode are **not** knobs: the shader is built for
one order of the stops, and a host could put them out of it. A host can recolour
and dissolve stops but not move them. Interpolation between stops is **straight** RGBA and premultiplication
happens only at the Output node: with smooth/linear interpolation a stop at
alpha 0 still pulls its neighbours' RGB toward its own RGB before its alpha
weights it; hard-edged (`constant`) ramps are unaffected. Stop uniforms are
named from internal stop ids (`u_<node>_stop_<id>`, and `_stoppos_<id>` /
`_stopmid_<id>` for the place and midpoint) — address stops by key or
`(nodeId, 'stop-<n>')`, never by uniform name. Stop knobs are additive: an old
(0.1.0) player plays a new artifact unchanged, because uniforms are applied from
`plan.userUniforms` whatever the manifest says. Gates: `verify:ramp-knobs`
(offline) and `verify:ramp-knobs:gpu` (zeroing one stop's alpha makes exactly
that band transparent, both backends).

```ts

interface ImageAsset {
  sampler: string                // "u_<sanitizedNodeId>_image"
  dataUrl: string                // base64 data URL
}
```

**Reachable-only baking.** `collectImages` bakes an image node's data URL only if
the node is reachable from the Output node (same topo-sorted set the shader
and manifest use). A dead-ended / disconnected image node contributes **zero**
bytes — no orphan blob the shader never samples. Shader source and the knob
manifest are already reachable-only for the same reason.

### Vertex‑omission invariant

Every Sombra shader uses the *same* fullscreen‑quad vertex stage, so shipping it
per‑pass is pure waste **and** would force the player to import the compiler.
Instead:

- `stripPlan(plan)` removes `vertexShader` from the top‑level plan **and** from
  every pass.
- The player owns a byte‑identical copy of that vertex shader in
  `src/embed/vertex.ts` (`GLSL_VERTEX_SHADER`) and `reconstructPlan(sp)`
  re‑attaches it to the plan and every pass before handing it to the renderer.
- **Invariant:** `GLSL_VERTEX_SHADER` MUST stay byte‑identical to
  `VERTEX_SHADER` in `src/compiler/glsl-generator.ts`. This is asserted by
  `scripts/verify-artifact-roundtrip.ts`. If you change the compiler's vertex
  shader, update the player copy or the round‑trip check fails.

### Codec

All four codec functions share one core (`JSON.stringify` → `pako.deflate`), and
differ only in whether the deflated bytes are base64-wrapped:

- **`encodeArtifactBytes(a)` / `decodeArtifactBytes(bytes)`** — deflated JSON as raw
  `Uint8Array`. This is the hosted `.ombra` file: the player fetches it as an
  `ArrayBuffer` and inflates. No base64, so it's **~25% smaller** than the inline
  string, and self-compressed (small on any static host, no gzip/brotli needed).
- **`encodeArtifact(a)` / `decodeArtifact(s)`** — the same bytes wrapped in
  base64url (`+/=` → `-_`, padding stripped) for a `data-` attribute. Base64
  encoding is chunked (`0x8000` bytes) to avoid `String.fromCharCode(...)`
  `RangeError` on large buffers.

The codec is lossless (verified by round-trip), and `Map`s in the plan (the WGSL
`uniformLayout.offsets`) are preserved via a tagged replacer/reviver — plain
`JSON.stringify` would serialize them to `{}` and break WebGPU uniform uploads.

> **Not minified before deflate.** Stripping shader-source comments/whitespace was
> built, GPU-verified safe, then **measured and rejected**: it shrinks raw text
> ~6% but the artifact is deflated, and removing that highly-repetitive text
> *reduces* the redundancy deflate exploits, making the final `.ombra` **~10%
> larger**. Deflate already handles whitespace; don't re-add a minify step here.

**Nodes you made** (Make node) publish only what shows on their outside: each pinned slider is one knob, named after the node, in the node's order, even when it drives several settings inside. Nothing else inside becomes a knob.

---

## 3. The player API (`window.Sombra`)

The UMD bundle assigns a global `Sombra` and auto‑inits on load:

```ts
window.Sombra = {
  mount(el: HTMLElement, opts: MountOptions): Promise<SceneHandle>
  init(): void          // scan + mount all [data-sombra-scene|src|id]
  get(idOrEl: string | HTMLElement): SceneHandle | undefined  // handle of an auto-mounted embed
  configure(opts: { resolve?: (ref: string) => string }): void  // scene-ref resolver seam
  version: string       // EMBED_VERSION, e.g. "0.1.0"
}
```

Any successful mount (auto or explicit) registers its handle, so `Sombra.get(el)`
returns it and a **`sombra:load`** `CustomEvent` (`event.detail.handle`) fires on
the element. That's what makes the single auto-mount embed controllable without a
separate `mount()` call. A failed mount fires **`sombra:error`**
(`event.detail.error`) on the element instead.

**Resolver seam (`configure`).** A `src`/`id` container references its scene by a
string ref, which the player runs through `resolve(ref)` before fetching. The
default resolver is identity (the ref is already a URL). This is the forward-compat
hook for a future short-code / CDN service: point ids at a service with one call
and no page changes —

```js
Sombra.configure({ resolve: id => `https://cdn.example/scenes/${id}.ombra` });
// then: <div data-sombra-id="momsflowers" ...>
```

### `MountOptions`

| Field       | Type                                    | Default | Meaning |
|-------------|-----------------------------------------|---------|---------|
| `scene`     | `string`                                | —       | inline base64url artifact — one of `scene`/`src` required |
| `src`       | `string`                                | —       | scene ref (hosted `.ombra` URL, or an id run through the resolver), fetched as binary |
| `variables` | `Record<string, number \| number[]>`    | —       | initial knob overrides, keyed by knob `key` |
| `autoplay`  | `boolean`                               | `true`  | start the animation loop when visible |
| `fallback`  | `boolean`                               | `true`  | on error, show the bouncing “SOMBRA” placeholder in the container |
| `debug`     | `boolean`                               | `false` | overlay the error message on the fallback |
| `onLoad`    | `(h: SceneHandle) => void`              | —       | called once the scene is mounted and rendering |
| `onError`   | `(e: Error) => void`                    | —       | called on decode/renderer‑init failure |
| `time`      | `number`                                | `0`     | initial scene time (`u_time`) in seconds |
| `timeScale` | `number`                                | `1`     | clock rate, `>= 0` (see `setTimeScale`) |
| `reducedMotion` | `'respect' \| 'ignore'`             | `'respect'` | `'ignore'` lets the loop run under `prefers-reduced-motion` (for hosts that handle the preference themselves) |

`mount()` always resolves — it never rejects. On any failure — a `src` fetch error
(404 / network / CORS), decode, or renderer‑init — it logs `[Sombra] …`, calls
`onError`, dispatches `sombra:error` on the element, shows the DVD-style fallback
(unless `fallback: false`), and returns a no‑op handle whose `destroy()` removes
the fallback (every other method is a safe stub), so host code can call the handle
unconditionally. That handle has **`ok === false`** and the failure in
**`error`**, and `on('error', cb)` calls `cb(error)` immediately (replayed, like
`'load'` on a good handle). It also returns a failed no‑op handle when there is no
DOM (`window === undefined`) or no element, making SSR safe.

```js
const shader = await Sombra.mount(el, { src: 'scene.ombra', fallback: false })
if (!shader.ok) console.warn('no shader:', shader.error.message)
```

### `SceneHandle`

| Member                       | Behavior |
|------------------------------|----------|
| `ok`                         | `true` for a live scene; `false` for the no‑op handle of a failed mount. |
| `error`                      | The `Error` when `ok === false`; otherwise `undefined`. |
| `set(key, value)`            | Override a knob by its flat `key` (e.g. `'noise-scale'`). Unknown keys log a warning listing valid keys. A 3‑component value on a `vec4` (color) knob is padded to alpha `1`. |
| `set(nodeId, param, value)`  | Override a knob by **stable node id** + friendly param (e.g. `set('noise-1784…','scale',3)`). Same target as the flat form; the stable, unambiguous way to address one node among several of the same type. |
| `get(key)` / `get(nodeId, param)` | The knob's **current live value** (default, or whatever was last `set`), or `undefined`. |
| `variables()`                | `Knob[]` — the full flat list, each with its current `value`. Enumerate knobs, ranges, defaults, and node identity. |
| `nodes()`                    | `NodeInfo[]` — knobs **grouped by owning node** (`{ id, name, type, params }`). The deliberate way to discover and target nodes: `nodes().filter(n => n.type==='noise').forEach(n => set(n.id,'seed',0))`. |
| `play()`                     | Mark autoplay wanted; the loop starts only if the shader is time‑live, the element is in view, the tab is visible and reduced motion is not in force (§5). Safe to call repeatedly. |
| `pause()`                    | Mark autoplay unwanted and stop the loop. Scene time holds. |
| `isPlaying()`                | `true` while the render loop is actually running. |
| `getTime()`                  | Scene time (`u_time`) in seconds. |
| `setTime(seconds)`           | Jump the scene clock; draws one frame if the loop is not running. |
| `getTimeScale()`             | Current clock rate. |
| `setTimeScale(k)`            | Clock rate, `k >= 0`, phase‑continuous (no jump). `0` holds time while the loop keeps painting, so knob changes still animate. Prefer it over the Time node's `speed` knob, which rescales the phase. |
| `setPointer({x, y, vx?, vy?, active?})` | Feed the pointer to the scene's **Mouse** node (§3a). Returns `true` when the scene reads it, `false` (and does nothing) when it has no Mouse node. |
| `setImage(name, source)`     | Replace a **host‑supplied** Image node's picture with an image, canvas, `ImageBitmap` or `<video>` (§3a). `null` restores the placeholder. Returns `true` when accepted. |
| `hostImages()`               | `[{ name, nodeId }]` — the host‑supplied Image nodes of this scene, i.e. the names `setImage` takes. |
| `render()`                   | Draw one frame now. |
| `resize()`                   | Draw one frame if the loop is not running (the harness also repaints on container resize via `ResizeObserver`). |
| `destroy()`                  | Stop the harness + loop, dispose the renderer, release the GPU context (WebGL2: `WEBGL_lose_context`; WebGPU: device destroyed), remove the canvas. Idempotent. |
| `on(event, cb)`              | Subscribe to `'load'`, `'error'`, or `'contextlost'`. `'load'` replays on a live handle, `'error'` on a failed one. A live handle fires `'error'` (plus `onError` and `sombra:error`) for later failures — e.g. the scene cannot be re‑applied after a context/device restore. |

**Addressing knobs.** Every knob has both a flat `key` (`<node>-<param>`, e.g.
`noise-2-scale`) and a `(nodeId, param)` pair. The flat key is terse for one‑offs;
the `(nodeId, param)` form is **stable across re‑publish and graph edits** (the
node id never shifts) and unambiguous when several nodes share a type — prefer it
for anything you commit to code. `param` is the friendly slug (`scale`), matching
the key's suffix, not the raw internal id. Enumerate them from the live handle:
`shader.nodes()` gives `{ id, name, type, params }` per node, ready for
`set(id, param, value)`.

Value conventions: `float` → `number`; `vec2`/`vec3` → `number[]`; `color` →
`[r, g, b]` in 0..1 (alpha auto‑padded). Ranges come from each knob's
`min`/`max`/`step`.

While the loop is not running (paused, off‑screen, tab hidden, reduced motion,
or a static shader), every `set()` draws one frame, coalesced to one per
animation frame — so a host can tween knobs on a frozen scene.

---

### 3a. Host inputs: pointer and images / video

A published scene can take a live **pointer** and a host‑supplied **image or video**. The host only feeds
values in; every effect is built in Sombra. Nothing here attaches a listener, starts a timer or does any work
until the host calls it, and a scene without a Mouse node / host‑supplied image ignores the calls (they return
`false` and draw nothing). No recompile: values go straight to uniforms/textures, on WebGPU and the WebGL2 fallback.

**Pointer.** Add a **Mouse** node (Input) in the editor. Outputs: `position` (vec2, in the same space as the
default Coords — anchor‑relative, reference‑sized, y down — so `length(coords - position)` is a distance in scene
units that survives a resize), `velocity` (vec2, canvas‑fractions per second) and `active` (float 0/1). Then:

```js
var h = Sombra.get(el)           // or the handle from Sombra.mount
el.addEventListener('pointermove', function (e) {
  var r = el.getBoundingClientRect()
  h.setPointer({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, vx: vx, vy: vy, active: true })
})
el.addEventListener('pointerleave', function () { h.setPointer({ x: 0.5, y: 0.5, active: false }) })
el.style.touchAction = 'none'    // so a touch drag is the host's, not the page's scroll; pointercancel/up end it
```

`x`, `y` are 0–1 over the canvas, **y down** (top‑left is 0,0, as DOM coordinates give them). `vx`, `vy` default to
0; `active` defaults to `true` for a call (send `active: false` when the pointer leaves or a touch ends). Before the
first call the Mouse node reads **centred, still, inactive**. Values are used as given (the range contract of §3
applies: no clamping). The player never decays velocity on its own: a host that sends `vx`/`vy` should send `0` once
the pointer stops (the demo page smooths and decays it per frame). Under the hood the three outputs are the built‑in
uniforms `u_mouse`, `u_mouse_vel`, `u_mouse_active`.

**Images and video.** On an **Image** node tick **Host‑supplied** and give the node a **label** (the node's
rename; it becomes the public name, slugged: `Hero` → `hero`; an unlabelled node is `image`, repeats get `-2`).
The image uploaded on the node is the **placeholder**: it ships in the file, is shown until the host calls
`setImage`, and is what `setImage(name, null)` returns to — keep it small. (Publishing fails with a clear message if
a host‑supplied node has no placeholder.)

```js
h.hostImages()                         // [{ name: 'hero', nodeId: '…' }]
h.setImage('hero', imgEl)              // <img> (waits for it to load), <canvas>, ImageBitmap
h.setImage('hero', videoEl)            // <video>: re-uploaded each time it presents a new frame; stops when it pauses
h.setImage('hero', canvasEl)           // a canvas is COPIED at call time: call again after you redraw it
h.setImage('hero', null)               // back to the placeholder
```

The node's **Fit / Fill** mode and its **scale / rotate / translate** transforms are kept; the image aspect follows
the source, so a 16:9 video in a "Fill" node fills the canvas like any other 16:9 image. A video is uploaded only
while the embed is on screen and the tab is visible, and catches up when it returns. `setImage` also accepts the
node id in place of the name. For a cross‑origin source the host must satisfy CORS (`crossOrigin = 'anonymous'`),
as for any WebGL texture. A `MediaStream` (webcam) is a `<video>` with `srcObject` set.

Feature‑detect with `Sombra.supports('pointer')`, `'media.image'`, `'media.video'`, `'media.list'`. A scene that
uses these still **mounts on older players** (0.1.0, 0.2.0): the Mouse node reads (0, 0) and inactive, and the
placeholder is a plain baked image.

### When the player is asked for something it can't do

The handle never throws from a setter (hosts call `set()` inside their own animation loops, and one
exception would kill that loop). Instead:

- **`set()` returns a boolean**: `true` when the value was applied, `false` when not (unknown knob, wrong
  value type). `get()` returns `undefined` for an unknown knob.
- **Each distinct problem is reported once** (`console.warn`, plus an `on('warning')` event), so a slider driving
  `set()` at 60 Hz can't flood the console. Warnings carry a stable `code`, a `key`, a message and, where possible, a
  hint such as `Did you mean "noise-scale"?`:

  | code | meaning |
  |---|---|
  | `UNKNOWN_KNOB` | no knob with that key (or node id + param); a close match is suggested |
  | `BAD_VALUE` | wrong type or shape (a string for a float, 2 numbers for a vec3, `NaN`), a bad `setTime`/`setTimeScale`, a non-function callback, a non-string key |
  | `OUT_OF_RANGE` | outside the editor's slider range; **still applied**, flagged only |
  | `UNKNOWN_EVENT` | `on('x')` for an event the player doesn't emit |
  | `UNKNOWN_INPUT` | `setImage` for a name that is not a host‑supplied Image node (or the scene has none); a close match is suggested |

  ```js
  shader.on('warning', function (w) { /* w.code, w.key, w.message, w.hint */ })
  if (!shader.set('noise-scal', 3)) { /* returned false; the console says: Did you mean "noise-scale"? */ }
  ```
- **Range contract (stable for all of 0.x).** The editor's slider range is advisory. A value outside it is **applied
  exactly as given, never clamped, rounded or ignored**; `OUT_OF_RANGE` only flags it. Hosts may rely on this (a
  scroll offset or warp scale driven past the range keeps working). Clamping would be a breaking change, so it can only
  arrive in a new major version, with the notice the support policy in section 7 requires.
- **Feature-detect instead of version-sniffing.** `handle.capabilities` (and `Sombra.capabilities` / `Sombra.supports('clock.play')`)
  list what this player build can do, so a page can check before calling instead of hitting "x is not a function".
  Names only ever get added. Current names: `knobs`, `knobs.byNode`, `clock.play`, `clock.time`, `clock.timeScale`,
  `pointer`, `media.image`, `media.video`, `media.list`, `events.load`, `events.error`, `events.contextlost`, `events.warning`, `set.returnsBoolean`, `capabilities`.
- A handle from a **failed mount** is a safe no-op: `set()` returns `false`, and `ok`/`error` say why.

## 4. `data-sombra-*` attributes

`init()` (and the auto‑init on load) scans for `[data-sombra-scene]`,
`[data-sombra-src]`, and `[data-sombra-id]` and mounts each element. It is
**idempotent** — a mounted element is marked (`data-sombra-mounted`) and skipped
on re‑scan, so calling `Sombra.init()` again after inserting new DOM is safe and
never double‑mounts.

A container declares its scene with **one** of these, checked in order
(`scene` → `src` → `id`):

| Attribute              | Values          | Meaning |
|------------------------|-----------------|---------|
| `data-sombra-scene`    | base64url       | inline artifact — self-contained, no fetch |
| `data-sombra-src`      | URL             | hosted `.ombra` file, fetched as binary (cross-origin ⇒ needs `Access-Control-Allow-Origin`) |
| `data-sombra-id`       | string          | ref resolved to a URL by `Sombra.configure({ resolve })`, then fetched |
| `data-sombra-autoplay` | `"true"`/`"false"` | default `true`; `"false"` mounts paused |
| `data-sombra-debug`    | `"true"`        | write init errors into the element |

**Sizing.** The generated snippet defaults the container to `width:100%;height:100%`,
so the embed fills whatever space the host gives it (the canvas fills the container
at `width/height:100%` and re-renders on resize via `ResizeObserver`). Because
`height:100%` resolves against the parent, **the host must give the wrapping element
a height** — e.g. drop it in a sized/flex/grid container, or set an explicit height
(`height:400px`, `height:100vh`) or `aspect-ratio` on the container. In a plain
auto-height flow the box would collapse to 0 and show nothing.

---

## 5. Performance harness

Every mounted embed is gated by `src/embed/perf-harness.ts` `PerfHarness` so an
off‑screen or backgrounded shader burns no GPU:

- **IntersectionObserver** (`rootMargin: '50px'`, `threshold: 0.01`) — pauses the
  loop when the element scrolls out of view, resumes when it returns.
- **`visibilitychange`** — pauses when the browser tab is hidden.
- **`prefers-reduced-motion: reduce`** — renders one static frame at mount and
  never starts a loop (`play()` included); knob changes and resizes still
  repaint. `MountOptions.reducedMotion: 'ignore'` opts out. `reducedMotion` is
  exposed read‑only on the harness.
- **ResizeObserver** — draws a frame when the container resizes (in every mode,
  reduced motion included).

Manual `play()`/`pause()` set an `autoplayWanted` flag that the gate respects:
the loop only runs when the shader is time‑live, autoplay is wanted, the element
is in view, the tab is visible and reduced motion is not in force. The same rule
applies after a WebGL context / WebGPU device restore — a paused embed stays
paused. Static (non‑time‑live) shaders render on demand and never spin a loop.
`destroy()` disconnects all observers.

### Clock

The player owns `u_time`. It starts at `MountOptions.time` (default `0`) and
advances by each frame's elapsed time (clamped to 0.1 s) × `timeScale` **only
while the loop is running**; it holds whenever the loop is stopped for any
reason — `pause()`, scrolled away, tab hidden, reduced motion. The renderer gets
it through `ShaderRenderer.setTimeSource()`, which the editor and viewer never
call (they keep the wall clock).

**Visible change for embeds published before this player** (intended): `u_time`
is `0` on the first frame instead of "time since the renderer was created", and
a scene no longer jumps forward by the hidden duration after the tab was hidden
or the embed was scrolled away. The Time node's `speed` knob is unchanged.

---

## 6. Backends & resilience

- **WebGPU‑first, WebGL2 fallback.** The player reuses the app's
  `createShaderRenderer` factory (`src/renderer/create-renderer.ts`): it tries
  WebGPU and falls back to WebGL2. The artifact carries **both** the GLSL passes
  and (when the publishing browser had WebGPU) the WGSL passes, so either backend
  can drive the same scene on the viewer's machine.
- **Context loss.** On device/context loss the player re‑applies the full render
  plan, re‑bakes uniforms, re‑uploads image textures, and emits `contextlost`.
  If the plan cannot be re‑applied it stops and fires `'error'` instead.
- **Context release.** `destroy()` loses the WebGL2 context right away instead of
  leaving it for garbage collection. Browsers cap live WebGL contexts per page
  (16 in Chrome) and evict the *oldest* — which may belong to the host — so a host
  that swaps scenes by destroy + mount no longer leaks one context per swap.
- **Async image textures.** Baked images decode asynchronously; each re‑renders
  (static) or is picked up by the running loop (animated) as it lands.

---

## 7. Versioning & CDN

`src/embed/version.ts` is the single source of truth for the version + filename:

```ts
export const EMBED_VERSION = '0.3.0'
export const PLAYER_FILENAME = `sombra-player.${EMBED_VERSION}.umd.js`
```

The host (which domain serves the player/viewer) is **not** here — it is derived
from the running origin at snippet-build time by `embedHostBase()` in
`src/embed/publish.ts`, so embeds follow whatever domain hosts the editor.

- The player filename is **version‑pinned** (`sombra-player.0.3.0.umd.js`) so a
  published snippet keeps rendering against the exact player it was built for;
  new player versions ship under new filenames and never break old embeds.
- `EMBED_VERSION` drives the build output name (`vite.embed.config.ts`), the
  snippet URLs (`buildSnippets`), and the bundle‑gate path
  (`scripts/verify-embed-bundle.ts`). Bump it in one place.

### Subresource Integrity (the immutability rule)

Every snippet pins the player with `integrity="sha384-…"` + `crossOrigin="anonymous"`,
so a page that embedded Sombra before any compromise of the host keeps running only the
bytes it was generated with (the browser refuses anything else; the loader then logs
"Sombra player failed to load"). The hashes live in `src/embed/integrity.ts`
(generated, committed). Consequences:

- **The bytes served at a released filename must never change.** Any change to the
  player build — code, a dependency bump that alters the output, anything — means a new
  `EMBED_VERSION`.
- **Releasing a new player version:** bump `EMBED_VERSION`, `npm run build`, then
  `npm run embed:integrity -- --write` to register the new hash, commit.
- **Old versions stay served.** Frozen copies of released players live in `public/embed/`
  (the main build copies them into `dist/embed/`; `vite.embed.config.ts` does not empty
  that folder). Add the previous file there when you bump, so snippets already in the
  wild keep working.
- `npm run verify:embed-integrity` (run in CI and deploy after the build) fails if a
  registered file is missing or its bytes changed, if the current version has no hash, or
  if an unregistered player file is being served.
- Not covered: hosted scene files (`data-sombra-src`) are fetched with `fetch()` and are
  not integrity-pinned.

**One-time exception (2026-11-19).** Before SRI existed, the player filename was not honoured: `EMBED_VERSION` was
set once in July and never bumped, so `0.1.0` silently changed several times (security fixes on 18-19 Nov; before that
the 10-11 Nov control work: pausable clock and time API, mount-failure events, labelled-node knob keys, ramp-stop
knobs). No third party had adopted a hash yet, so both versions were corrected once with `--force`:

- **0.1.0 is now the ORIGINAL control surface**: `set`, `get`, `variables`, `nodes`, `play`, `pause`, `resize`,
  `destroy`, events `load` / `contextlost`, and no clock queries. It runs on today's renderer (scenes from the current
  editor need it) and carries the security fixes and the player-feedback behaviour. It is rebuilt reproducibly by
  `python3 scripts/legacy-player/build-0.1.0.py` from the player files at commit `f631124` (the last before the 10 Nov work).
  Its `capabilities` list shows exactly what it can do.
- **0.2.0** keeps everything newer (clock/time API, error events, labelled and ramp knobs) plus the feedback behaviour.
- **0.3.0** adds host inputs: `setPointer` (Mouse node), `setImage` / `hostImages` (host‑supplied Image nodes, video). Additive: 0.2.0 scenes run unchanged.
- From 2026-11-19 on the rule above is absolute. `--force` after that date is a bug.

**Support policy (owner decision, 2026-11-19).** Released, versioned player files
(`sombra-player.<version>.umd.js`) are never modified after release and stay served. A version
is retired only with at least **12 months' notice** given in this document, or **immediately**
if a serious security flaw makes serving it harmful. The mutable aliases (`latest`, `<major>`)
are not covered: they move by design. Hosting is GitHub Pages, so availability is the host's
own; there is no separate uptime guarantee. Embedders who need independence from the host should
keep a vendored copy pinned by content hash.

### Mutable aliases: `latest` and `<major>` (opt-in convenience)

For a quick start with no version to maintain, two ALIAS files are served next to the
releases, in the style of `unpkg.com/<pkg>@latest`:

- `https://sombra.sh/embed/sombra-player.latest.umd.js` is always the newest release;
- `https://sombra.sh/embed/sombra-player.0.umd.js` is the newest release of major version 0.

```html
<script src="https://sombra.sh/embed/sombra-player.latest.umd.js"></script>
```

**Trust model.** A script tag runs with the full privileges of the page that includes it,
so with an alias the embedder trusts Sombra to ship good code on every release instead of
trusting one reviewed file. No Subresource Integrity is possible (the bytes change by
design): production embeds should use the pinned, integrity-checked snippet from the Embed
dialog. Aliases are copies (GitHub Pages is static), so a release reaches them within the
host's cache lifetime (`max-age=600`, about ten minutes).

**Rules.** Aliases are never registered in `src/embed/integrity.ts`; the released
versioned files stay immutable and untouched. The build writes the aliases for the current
version and major (`vite.embed.config.ts`); `npm run verify:embed-integrity` fails if an
alias is missing, differs from the newest release of its line, or names a major with no
release. When a major is superseded (a 1.0.0 release), freeze that major's alias
(`sombra-player.0.umd.js`) into `public/embed/` so it keeps serving the last 0.x. Within a
major, the documented player API is not broken: from 0.2.0 on, changes are additive.

- The player ships to Pages via `npm run build` (which chains
  `npm run build:embed`) into `dist/embed/`.

---

## 8. Building & verifying

```bash
npm run build:embed              # build dist/embed/sombra-player.<version>.umd.js
npm run verify:embed             # pure offline checks (artifact + manifest + ramp knobs + snippets + site)
npm run verify:embed:bundle      # after build:embed — no forbidden deps, under size budget
npm run verify:embed:smoke       # end-to-end browser smoke (needs dev server + playwright)
npm run verify:embed:clock       # clock + play/pause contract, both backends (starts its own dev server + Chrome)
npm run verify:embed:site        # site-base fixture + static site checklist C1..C8 (offline; part of verify:embed)
npm run verify:embed:site:gpu    # runtime site checklist R1..R9 on the fixture, both backends (own dev server + Chrome)
npm run verify:embed-knob-table-ui # the knob table in the real Embed modal (own dev server + Chrome)
npx tsx scripts/verify-embed-site.ts <file.ombra>   # check any .ombra against C1..C8, print a table
```

Individual checks: `verify:embed:artifact` (lossless codec + vertex invariant),
`verify:embed:manifest` (uniform↔metadata join + dedup, named knobs, dynamic
params, unlabelled-scene snapshot), `verify:ramp-knobs` / `verify:ramp-knobs:gpu`
(ramp-stop knobs), `verify:embed:snippets`
(version‑pinned, artifact‑carrying snippets), `verify:embed:bundle` (the player
imports **no** React/xyflow/compiler/nodes and stays under the gzip budget).

The smoke script (`scripts/verify-embed-smoke.ts`) starts its own Vite dev server
(or uses `EMBED_DEV_URL`, e.g. `http://localhost:5173/embed-dev.html`) and drives
it with `playwright-core` + Chrome: it waits for mount, samples canvas pixels for
non‑black output, calls `handle.set()` on the first knob, and checks the
lifecycle contract — a failed mount's `ok`/`error`/`on('error')`, an `'error'`
from a failed context restore, the first frame's resolution, and 20 mount/destroy
cycles leaving no live WebGL2 context behind.

`verify:embed:clock` (`scripts/verify-embed-clock.ts`) is the clock and
play/pause contract on both backends: double `play()` then `pause()` stops
drawing, time and pixels hold while paused, `set()`/`resize()`/`setTime()` repaint
exactly once while stopped (also under reduced motion), `setTimeScale(0)` holds
time while painting, `play()` respects the visibility gate.

`verify:embed:inputs` (`scripts/verify-embed-inputs.ts`) is the host‑input contract on both backends, on a static
scene so every change must come from a repaint the inputs asked for: a pointer warps the picture, moves it, and
`active: false` restores it; `setImage` swaps a canvas / by node id / back to the placeholder and keeps the aspect;
a playing video re‑uploads per frame while a paused one uploads and draws nothing; a scene without the inputs does
no work; an artifact without `hostImages` mounts; the vendored 0.1.0 player mounts the new scene. Demo scene:
`scripts/build-pointer-demo.ts` → `docs/embed-inputs/` (open `pointer-warp.sombra` in the editor).

`verify:embed-knob-table-ui` (`scripts/verify-embed-knob-table-ui.ts`) opens the
real Embed modal from the toolbar on graphs built through `window.__sombra` —
the site-base fixture, the same after a rename (rows must follow the graph), two
nodes sharing a label, a labelled translucent colour, and a scene with no knobs —
and checks the table against `publishScene` run in the page: keys in order,
named first (Output node's knobs with them), defaults/ranges/swatch alpha, the
clash notice and mark only where a clash exists, the table inside the JavaScript
section, a real click copying exactly the key, body and modal scrolling, nothing
overflowing sideways at 1280 and 640 px windows, and no console errors.
`EMBED_KNOB_SHOTS=<dir>` also writes a screenshot per state.

### Site conformance and the `site-base` fixture

A host site that drives a background shader needs a known shape: palette stops
it can set at 60 Hz (with alpha), a field alpha, optional balance and seed knobs,
a pausable clock, a clean teardown. The checklist that pins that shape lives in
`scripts/lib/site-conformance.ts` (static half, C1..C8: decodes, `site-palette-stop-<n>`
RGBA knobs, `fragment-output-alpha`, `site-balance-value` / `site-seed-value`
(warn if missing), no duplicate-label suffixes, Render Quality high/medium). C2
accepts the stop keys in one of two forms, never mixed: `site-palette-stop-<n>`
(stop n of a Color Ramp labelled `site.palette`) or `site-palette-stop-<n>-color`
(one Color node per stop, labelled `site.palette.stop-<n>`; a Color node's key
always ends in its param). It is
plain TS, reusable editor-side, and must never be imported by the player
(`verify:embed:bundle` forbids its marker).

The reference scene (built in code and no longer stored or hosted on the Sombra side:
neither a `.sombra` nor an `.ombra` of it is committed): Value-FBM field → Pixelate 64
(block UV) → Dither 8 (Bayer, Square) → Color Ramp (Constant, 4 RGBA stops
`#160709` off, three "on" colours) → Output node (Render Quality High).
Author labels: `site.clock`, `site.seed`, `site.balance`, `site.dots`,
`site.palette`, so the manifest carries `site-clock-speed`, `site-seed-value`,
`site-balance-value`, `site-dots-pixel-size`, `site-dots-dither`,
`site-palette-stop-0..3`, `fragment-output-alpha`, plus the unlabelled nodes'
knobs. The graph is built in code (`scripts/lib/site-base-fixture.ts`) at test time.
Dither has no `mask` output yet (SR-6), so the fixture takes the mask from
Dither·Result → Remap(0..0.5 → 0..1); the keys are the same.

`verify:embed:site` (offline) checks the fixture's shape, runs C1..C8 on a fresh
publish (with WGSL, as a WebGPU browser publishes),
pins the full key list, proves each check can fail, and holds the pre-ramp
"compat" recipe (four Color + three Mix, Dither·Result → Remap → final Mix factor)
to the manifest 5752aa9 published for it
(`scripts/baselines/site-compat-5752aa9.ombra`, kept as the historical reference).
Since 2026-11-11 the only difference allowed is the standard Rotate knob each
Noise/FBM/Warp node gained (`noise-rotate`, `fbm-rotate` here — rule in
`scripts/lib/added-rotate-knobs.ts`); the shader TEXT is no longer compared, because
that Rotate necessarily adds a uniform and the rotate op. The compat guarantee is
the pixel identity `verify:embed:site:gpu` checks against the same artifact.
The site-base fixture itself gained `fbm-rotate` and `noise-rotate` the same day
(additive; existing keys unchanged).

`verify:embed:site:gpu` mounts the fixture with the real player over a solid page
background and reads pixels back on WebGL2 and WebGPU: R1 mount (ok, `load`, no
`sombra:error`, console quiet), R2 first frame already in the `variables`
colours, R3 per-stop alpha 0 clears exactly that band and the page shows through
exactly, R4 balance ±1.5 → all off / all on, R5 five seeds → five frames, R6
pause/resume continuity, R7 reduced motion, R8 60 `set()`/s → ≥ 50 frames, R9 20×
mount/destroy leaves no live context or device. It also checks that the compat
recipe renders pixel-identically to 5752aa9's artifact (exact on WebGPU; on WebGL2
the stored artifact predates the Pixelate uv orientation fix, so it is not compared). R1's "no console output" is a WARN today:
the player logs `[Sombra] Renderer backend: …` on every mount (SR-8 removes it);
`SITE_STRICT=1` makes it fail. `--dpr <dir>` measures the Pixelate/Dither grids
at DPR 1, 1.5, 2, 3 and writes a PNG per DPR (a report, not a gate).

