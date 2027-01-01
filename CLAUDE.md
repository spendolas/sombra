# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Sombra** is a browser-based, node-based shader builder. Users wire visual nodes together on a React Flow canvas to create fragment shaders, with a live fullscreen preview updating in real time. Think Shadertoy meets Blender's shader nodes, in the browser.

**Repository:** `spendolas/sombra` · **Deploy:** GitHub Pages at custom domain `sombra.sh` (Vite `base: '/'`; `public/CNAME` carries the domain into every build). Legacy `spendolas.github.io/sombra` redirects to it.
**Tech:** Vite, React 19 + TypeScript (strict), @xyflow/react (React Flow v12), Zustand, Tailwind CSS v4, **WebGPU-first rendering with WebGL2 fallback**, GLSL ES 3.0 + WGSL, @dagrejs/dagre for auto-layout, no backend (localStorage + `.sombra` files + shareable URLs).

`AGENTS.md` is the Codex copy of this guide — keep the two in sync when updating project-level guidance.

## Commands

```bash
npm run dev            # Dev server (predev runs check-deps + token generation)
npm run build          # tsc -b && vite build (prebuild same as predev)
npm run lint           # ESLint
npm run preview        # Preview production build

# Design system (Figma → tokens/sombra.ds.json → generated code)
npm run tokens         # Generate index.css marker regions + src/generated/ds.ts + port-colors.ts from DB
npm run tokens:sync    # Pull from Figma REST API + regenerate (main workflow; needs FIGMA_TOKEN in .env)
npm run tokens:check   # CI guard: fail if generated files diverge from DB
npm run tokens:audit   # Figma↔DB parity audit (-- --fix-dry-run to preview patches, -- --strict for CI)
npm run audit:full     # audit:collect + tokens:audit + audit:visual
npm run drift:collect  # / drift:check — token drift detection

# Component sandboxes (see src/sandbox/README.md)
npm run sandbox         # Dev server opened to the routed sandbox shell (sandbox.html)
npm run sandbox:gen     # Regenerate per-harness standalone dev entries from src/sandbox/registry.ts
npm run sandbox:gen:check # CI guard: fail if standalone entries are stale
npm run verify:sandbox  # Assert sandbox stays out of the prod build (input allowlist + import boundary)

# Verification scripts (no test framework — these are the test suite)
npx tsx scripts/verify-ir-poc.ts              # GLSL vs IR-generated output parity (--verbose for full output)
npx tsx scripts/validate-wgsl-multipass.ts    # WGSL GPU compilation tests for all nodes/passes
npx tsx scripts/schema.ts                     # Zod validation of tokens/sombra.ds.json
npm run verify:node-rename                    # node labels (SR-1): one undo step, normalised, never in a compile key
npm run verify:knob-overrides                 # knob rename + hide: key follows the name, hidden left out of the manifest, one undo step, no recompile
npm run verify:node-sections                  # section collapse state: no history, no compile key, saved; duplicate-name slug = manifest's
npm run verify:node-sections-ui               # Transform gathered wires, open-on-drag (mouse+touch), persistence, inline rename — live editor (Chrome)
npm run verify:image-on-load-ui               # saved image shows after a reload without touching the canvas, both backends (Chrome)
npm run verify:image-crop-ui                  # Image node: SVG upload, crop editor drags, undo, reset, no recompile — live editor (Chrome)
npm run verify:image-effects:gpu              # Displace, Glitch, crop, Hue / Saturation, Trig phase, fractal Noise, Shape, Dither shapes: pixels on both backends (Chrome)
npm run verify:curve                           # curve handles: the shader's pieces follow the true bezier; coordinates to text and back
npm run verify:curve-editor-ui                 # curve editor: drag handles, point types, paste / copy coordinates, undo, picture follows — live editor (Chrome)
npm run verify:ramp-edit                       # gradient editor, offline: moving, adding, reversing, spacing, presets, gradients to text and back
npm run verify:ramp-editor-ui                 # gradient editor: bar = picture, pins, midpoints, picker, presets on hover, paste, keyboard, touch, no recompile — live editor (Chrome; BACKEND=webgpu too)
npm run verify:field:gpu                       # Field, falloff curve, Pointer, every effect with a Field input (full, off, between, any source): pixels against the maths, both backends (Chrome)
npm run verify:picture-parity:gpu              # every effect and pattern draws the same picture on both backends: scenes built from the registry (Chrome)
npm run verify:node-previews-ui               # node previews show their own node, current state: edit mid-compile, deleted node, late frame, rejected draw, deep chains (Chrome)
npm run verify:graph-clipboard                # duplicate / paste: fresh ids, incoming wires kept, one Output node, one undo step, untrusted clipboard text
npm run verify:edit-shortcuts-ui              # Cmd+D, Cmd+C / Cmd+V, Up / Down in number fields (Shift = x10), Shift+1 / 2 / 0 zoom, Cmd+E / Cmd+Shift+E / Cmd+Shift+S — live editor (Chrome)
npm run verify:modal-shell-ui                 # every modal shares one look and closes the same way: scrim, Esc, not on a drag out (Chrome)
npm run verify:math-node                      # Math node: A / B sliders on both backends; graphs saved before them load and render the same
npm run verify:noise-node                     # Noise node: Fractal None = the old shader, the modes = FBM, retired FBM still loads but is not offered
npm run verify:undo-ui                        # undo / redo: one step per press or drag, selection kept, buttons, picture follows — live editor (Chrome)
npm run verify:number-fields-ui           # sums in number fields, Scale as a percentage — live editor (Chrome)
npm run verify:node-collapse-ui            # a node folded to its header: wires gather, open on drag, saved, no recompile — live editor (Chrome)
npm run verify:wire-ends-ui                # every input of every node: the wire ends on its circle, also when the row changes form — live editor (Chrome)
npm run verify:gradient-transform-ui          # Gradient: Scale / Rotate / Offset in both draw modes, points on the canvas follow and drag — live editor (Chrome)
npm run verify:shape-ui                       # Shape: outline and handles lie on the rendered shape and drag, own SVG = built-in circle, reload, embed — live editor, both backends (Chrome)
npm run verify:convert-fbm-ui                 # opening an old graph offers to turn FBM nodes into Noise: same picture, wires, one undo step — live editor (Chrome)
npm run verify:floating-preview-ui         # a floating preview saved off screen slides back in at load; docks to the side it covers most (Chrome)
npm run verify:canvas-background-ui         # preview as the canvas background: fills it, still while panning, nodes and handles above it work, both backends (Chrome)
npm run verify:rewire                         # deleting a node joins the wires that ran through it: which input passes, chains, one undo step
npm run verify:made-nodes                     # your own nodes, offline: folding gives the loose graph's shaders on both paths; pins, copies, nesting, undo, files, links, knobs
npm run verify:made-nodes-ui                  # your own nodes: make, open, pin, copies, My nodes, Update, unpack, same pixels throughout — live editor (Chrome; BACKEND=webgpu too)
npm run verify:canvas-editing-ui              # rename by double-click, Shift-drag snapping, Shift+click select, delete + rewire — live editor (Chrome)
npm run verify:slider-range-ui                # out-of-range mark on sliders and wired rows; every default inside its range — live editor (Chrome)
npm run verify:ramp-knobs                     # ramp/gradient stops as embed knobs (SR-2, offline)
npm run verify:ramp-knobs:gpu                 # one stop's alpha → 0 clears exactly its band, both backends

npm run verify:pass-size          # per-pass sizing maths: the u_frame_scale rule that keeps auto_uv scale-invariant
npm run verify:frame-scale-invariance  # GPU: a scene-locked feature's reference-unit size is constant across resolution/framing/dpr (guards the u_frame_scale split)
npm run verify:pass-resolution    # a node's declared per-pass scale reaches the RenderPlan on BOTH codegen paths
npm run verify:pass-resolution:gpu  # real GPUs: pinning, scale-1 identity, pool thrash, preview agreement (needs Chrome)

# Shader embed (see EMBED.md)
npm run build:embed          # build the standalone UMD player → dist/embed/sombra-player.<version>.umd.js
npm run verify:embed         # pure offline checks: artifact roundtrip + manifest + ramp knobs + snippets + site
npm run verify:embed:bundle  # post-build gate: player pulls in no React/xyflow/compiler/nodes, under size budget
npm run verify:embed:smoke   # playwright end-to-end smoke + lifecycle (own dev server + Chrome)
npm run verify:embed:clock   # player clock + play/pause contract, both backends (own dev server + Chrome)
npm run verify:embed:inputs  # host pointer (setPointer / Pointer node) + setImage / video for host-supplied Image nodes, both backends (own dev server + Chrome)
npm run verify:embed:site    # site-base fixture + static site checklist C1..C8 (offline; `<file.ombra>` arg checks any file)
npm run verify:embed:site:gpu # runtime site checklist R1..R9 on the fixture, both backends (own dev server + Chrome)
npm run verify:embed-knob-table-ui # knob table in the real Embed modal: rows = manifest, clash notice, copy, placement (own dev server + Chrome)
```

There are no unit tests. Verification = the scripts above + manual testing via dev server + browser automation through `window.__sombra` (see `BROWSER-AUTOMATION.md`).

### Machine setup (Dropbox + multi-arch)

This repo lives in Dropbox and is used from both an Intel Mac Pro (x64) and an Apple Silicon Mac (arm64). `node_modules` must NOT sync between them — native binaries (esbuild, @swc/core, rollup, @tailwindcss/oxide) are arch-specific and break the other machine. On any machine where `node_modules` is missing, was synced from the other arch (symptom: `bad CPU type in executable` / `Cannot find module @rollup/rollup-darwin-*`), or lacks the Dropbox-ignore flag (`xattr -l node_modules` shows nothing):

```bash
rm -rf node_modules && mkdir node_modules
xattr -w com.dropbox.ignored 1 node_modules   # official Dropbox ignore; local-only, set per machine
npm install
```

Note: `npm run check-deps` only hashes package-lock.json — it does not catch wrong-arch node_modules.

**`.git` must ALSO be Dropbox-ignored** — same flag, per machine. Dropbox syncing git internals corrupts refs mid-operation (a history rewrite once reverted a branch to a pruned SHA → "bad object HEAD"). Dropbox still syncs the working files; git syncs via GitHub instead. Verify with `xattr -l .git | grep ignored`; if missing:

```bash
xattr -w com.dropbox.ignored 1 .git   # local-only, per machine
```

Because `.git` is per-machine, **GitHub is the source of truth for history**: always `git push` before switching machines, and on the other machine reconcile with `git fetch origin && git reset --hard origin/<branch>` (working files already arrived via Dropbox; this just realigns the local `.git`). A machine whose `.git` is stale/behind can otherwise push old history and undo rewrites.

## Documentation Map

| File | What it covers |
|---|---|
| `NODE_AUTHORING_GUIDE.md` | **Read before adding/editing nodes.** NodeDefinition reference, GLSL + IR authoring, copy-paste skeleton, pitfalls |
| `BROWSER-AUTOMATION.md` | Full `window.__sombra` dev-bridge API (createNode, connect, compile, describeGraph…) |
| `src/sandbox/README.md` | Component sandbox convention (harnesses, shell, standalone entries) |
| `PHASE6-MULTIPASS.md` | Multi-pass RenderPlan architecture spec (texture boundaries, spatial transforms) |
| `docs/migration/` | WebGPU migration history: `architecture-snapshot.md` (deep module map + data flows), phase reports, agent handoffs |
| `ROADMAP.md` | Phase history and future phases |
| `.figma/IMPLEMENTATION_GUIDE.md`, `.figma/wiki/` | Figma design system structure and component wiki |

## Architecture

### Compile pipeline (runs in a Web Worker)

```
graph (nodes+edges) → topological sort → codegen → RenderPlan → renderer
```

- `src/compiler/compiler.worker.ts` — all codegen runs off-thread; the worker calls `initializeNodeLibrary()` itself. Maps don't survive `postMessage` — serialize to plain objects.
- **Two codegen paths, kept in parity:**
  - `glsl-generator.ts` — legacy string-based GLSL codegen (each node's `glsl(ctx)`)
  - `ir-compiler.ts` + `src/compiler/ir/` — IR-based path (each node's `ir(ctx)`) with `wgsl-backend.ts`/`glsl-backend.ts` and `wgsl-assembler.ts`. This feeds the WebGPU renderer. Worker takes a `useIR` flag and returns both.
- **Multi-pass:** the compiler outputs a `RenderPlan` (ordered `RenderPass[]`), not a single shader. Ports marked `textureInput: true` trigger pass boundaries — upstream renders to a texture, the effect node samples it. Spatial nodes declare `spatial: SpatialConfig` for framework-managed SRT transforms. Single-pass graphs are just a one-pass plan. Passes may declare `RenderPass.resolution` (a scale factor) to rasterise at a fraction or multiple of canvas size; the framework scales `u_frame_scale` with it so `auto_uv` stays invariant.
- `subgraph-compiler.ts` / `ir-subgraph-compiler.ts` — compile the subgraph up to a target node for per-node preview thumbnails.

### Live update tiers (`use-live-compiler.ts`)

Three change classes, keyed separately, to avoid needless recompiles:
1. **Semantic key** (structure, `updateMode: 'recompile'` params like enums) → debounced worker recompile
2. **Uniform key** (`updateMode: 'uniform'` params — slider drags) → fast path: no recompile, uniform values pushed straight to renderer (WebGL `gl.uniform1f` / WebGPU `queue.writeBuffer`)
3. **Renderer settings** → no recompile, no uniform upload

### Renderer abstraction (`src/renderer/`)

- `types.ts` — `ShaderRenderer` / `PreviewRenderer` interfaces; `CompiledPreview` is an opaque backend-specific union.
- `create-renderer.ts` — factory: tries WebGPU (`src/webgpu/renderer.ts`), falls back to WebGL2 (`src/webgl/renderer.ts`). Preview renderer shares the main renderer's `GPUDevice` when on WebGPU.
- `preview-scheduler.ts` — batches/schedules per-node thumbnail renders (staleness, time-live re-render). Previews use one offscreen context to avoid the browser's WebGL context limit.
- `src/viewer.ts` — standalone no-React viewer: decode URL hash → compile → render (used by `viewer.html` / embed URLs).

**Status:** WebGPU migration complete for both main renderer (167/167 WGSL GPU compilation tests) and preview thumbnails (shared `GPUDevice`, 80×80 render texture, async readback with 512 `bytesPerRow` alignment, LRU pipeline cache). WebGL2 remains the fallback for both and must keep working.

### Shader embed (`src/embed/`) — see `EMBED.md`

Publish a compiled shader and drop it on any third-party site. **Two halves with a hard import boundary:**

- **Player half (shipped bundle):** `version.ts`, `vertex.ts`, `artifact.ts` (`SceneArtifact` codec — compiled `RenderPlan` minus vertex shaders + knob manifest + baked images, deflated to base64url), `player.ts` (`mount` → `SceneHandle`, reuses `createShaderRenderer`), `perf-harness.ts` (IO/visibility/reduced-motion/resize gating), `auto-init.ts`, `index.ts` (UMD global `Sombra`). **This half must import ONLY `src/renderer/*`, `src/embed/*`, and `pako` — never React, `@xyflow/react`, `src/compiler/*`, `src/nodes/*`, or `sombra-file.ts`** (type-only imports are fine — they erase). Enforced by `scripts/verify-embed-bundle.ts`.
- **Editor half (runs in the app, not the bundle):** `manifest.ts` (`buildManifest`, `buildManifestWithClashes`), `publish.ts` (`publishScene` → `PublishResult.clashes` beside the manifest, never in the artifact; `buildSnippets`), `EmbedModal.tsx` (renders `KnobTable` from the result) — these MAY import compiler/nodes/xyflow.
- **Build target:** `npm run build:embed` (via `vite.embed.config.ts`) emits a self-contained version-pinned UMD to `dist/embed/`, chained into `npm run build` so it ships to Pages at `/sombra/embed/`. The player owns a byte-identical copy of the compiler's vertex shader (`vertex.ts`); the round-trip test enforces they stay in sync.

### Node system (52 nodes, FBM among them retired: loads, not offered)

Each node is one file in `src/nodes/<category>/`, registered in `src/nodes/index.ts` `ALL_NODES`. A `NodeDefinition` has typed ports (float, vec2, vec3, vec4, color, sampler2D), params, and **both** a `glsl(ctx)` and an `ir(ctx)` generator — new nodes need both so they work on both backends. Key mechanics (full detail in `NODE_AUTHORING_GUIDE.md`):

- **Connectable params** (`connectable: true`) render as handle + inline slider; always read them via `ctx.inputs.<id>`, never `ctx.params`.
- **Shared functions** via `ctx.addFunction()` (idempotent dedup) — never push to `ctx.functions` directly.
- **`auto_uv` sentinel** on vec2 input defaults — compiler generates frozen-ref UV inline when unconnected.
- **Dynamic ports** via `dynamicInputs`, conditional param visibility via `showWhen`, hidden params via `hidden`.
- **GLSL float literals** must have decimals (`5.0`, not `5`); loops need constant bounds (fixed max + early break).
- Type coercion between port types lives in `src/nodes/type-coercion.ts`; connection validity in `FlowCanvas.tsx` `isValidConnection`.

### Rendering model

- Fullscreen quad (2 triangles), all work in the fragment shader.
- Built-in uniforms: `u_time`, `u_resolution`, `u_mouse`, `u_mouse_vel`, `u_mouse_active`, `u_mouse_pressure` (the pointer: centred, still and absent by default; the editor and `Sombra.createPointerFeed` feed it, or a host calls `handle.setPointer`), `u_ref_size`, `u_frame_scale`, `u_dpr`, `u_viewport`.
- **Fixed reference sizing:** `u_ref_size` is a constant (`REFERENCE_SIZE = 512`, shared in `src/renderer/constants.ts`), NOT captured per-canvas. `auto_uv` = `(fragXY - u_resolution*u_anchor) / (u_frame_scale * u_ref_size) + u_anchor` is anchor-relative, so resizing reveals/hides edges (no zoom/distortion) and pins content to the Output node anchor. Nodes placing px-space content relative to this (e.g. gradient Pinned `grad_center = vec2(0.5)`) pin to the anchor on resize.
- **`u_frame_scale` vs `u_dpr` (split):** `u_frame_scale` is the reference-px↔device-px ratio for **layout/composition** — every scene-locked feature (auto_uv, dither/pixelate cells, pattern periods, reeded geometry, blur reach) divides/multiplies by it, so feature size in reference units is invariant across resolution and export framing. `u_dpr` is a **pure device-density** knob. On the LIVE renderers both equal `min(devicePixelRatio,2)×dprScale`. On EXPORT, `computeFraming` sets `u_frame_scale` = the framing scale (Fit/Fill/Reveal) and `u_dpr` = 1 (a future supersample pass may raise `u_dpr` without moving the framing). Gate: `npm run verify:frame-scale-invariance`.

### Your own nodes (`src/made/`)

The UI says "Make node" and "My nodes", never "subgraph". A made node is a canvas node of type `made:<id>`; `graphStore.made[id]` holds what it is made from (`MadeDef`: inner graph, inputs, outputs), shared by every copy. Each copy keeps only its own outside values in `params`.

- **Compiler, worker and renderers never see one.** `flattenDoc` (`flatten.ts`) swaps them for plain nodes on the main thread before compile, thumbnails, export, embed and the viewer. Anything that reads the graph for the picture must use `currentFlatGraph()` / `useFlatGraph()` (`stores/flat-graph.ts`), not the store's `nodes`.
- **The store's `nodes` / `edges` are the OPEN level.** `path` = the copies opened through, `root` = the main canvas while inside. For the whole shader use `graphDocument()` / `documentOf(state)`.
- While one is open, `CanvasCard` floats the node canvas 16 px in on a plain backdrop, in every preview layout. `level-transition.ts` grows it out of the node and back: a still copy of the old level covers the swap until the new nodes are measured and framed, then only a clip-path window moves. Never resize the picture or move the live canvas for the effect.
- A pin is a wire from the inner Inputs node (`made_in`); menus and checkboxes, which have no handle, use `input.links`.
- `stores/myNodesStore.ts` = My nodes in localStorage. A shader always carries its own copies; `rev` decides when Update shows, and it is never automatic.
- Everything read from a file, link, clipboard or storage goes through `read-made.ts`.

### State + UI

- Zustand stores: `graphStore` (nodes/edges/undo-redo, persisted), `compilerStore` (shader output/errors), `settingsStore` (layout/preview mode, persisted), `previewStore` (per-node ImageBitmaps).
- **Preview modes:** docked (vertical/horizontal split), floating (PiP), background (fills the node canvas behind the nodes, gizmo handles between the two), fullwindow (Esc returns to previous mode). A single `<canvas>` is reparented between target refs via `useLayoutEffect` (before the gizmo overlays look for it) — the effect must depend on both `previewMode` and `splitDirection`. FlowCanvas always stays mounted at the same JSX tree position to prevent viewport jumps.
- Layout: react-resizable-panels — palette (12%) | center | properties (12%); split sizes persisted per direction. Resize handles invisible (`bg-transparent hover:bg-edge-card`), wrapped in `ui/resizable.tsx`.
- `Cmd+K` command palette for node search.

### Dev bridge (`window.__sombra`)

`main.tsx` calls `installDevBridge()` exposing a programmatic API for browser automation: `createNode()`, `connect()`, `setParams()`, `compile()`, `describeGraph()`, `exportGraph()`, `importGraph()`, `getFragmentShader()`, `validateAllSubgraphWGSL()` (GPU-validates every node's preview WGSL), plus raw store access at `sombra.stores.*`. Use it when testing via the Chrome extension.

## Key Conventions

- TypeScript strict mode everywhere.
- **Tailwind utility classes only** — no per-component CSS, no inline `style={{}}` for Sombra token colors. Exceptions: React Flow props that only accept `style` (may use `var(--surface)` etc.) and runtime-dynamic values like `handleColor`.
- No raw hex values outside `port-colors.ts` and `bg-black` containers.
- Imperative WebGL2/WebGPU — no Three.js or abstraction libraries.
- PascalCase React components, camelCase utilities; one node type per file grouped by category.

## Guardrails

Each of these exists because it was violated and cost real time. Evidence in `docs/research/`.

### Scope

- **One concern per change.** Hoisting, sharing, renaming, and "while I'm here" cleanups are their own commits — never side effects of a feature. Sharing three colour helpers as a convenience during frost work left two registration shapes for the same functions (`sombra_color_helpers` as one key on the GLSL path, three `IRFunction` keys on the IR path), which silently became a duplicate-definition compile failure blocking an unrelated migration hours later.
- **Don't broaden a task because you're already in the file.** If you spot something worth fixing, note it and move on. A campaign that lands six justified changes at once is how a file drifts without anyone noticing.

### Codegen — both backends, always

- **Extend the IR rather than reaching for `raw()`.** `src/compiler/ir/types.ts` is 292 lines of this project's own code with no external contract; adding a statement or expression kind is ~50 lines across `types.ts` + both backends (copy the `case 'for'` lowering). Falling back to `raw()` is one line, which is why `reeded-glass.ts` reached 38 `raw()` against 10 structured builders and now cannot be verified.
- **`raw()` budget.** The hazard is HAND-WRITTEN two-arg `raw(glsl, wgsl)` — two texts that drift by construction. `verify:raw-budget` counts those separately from single-emitter splits (`raw(emit('glsl'), emit('wgsl'))` — one source parameterised by backend, cannot drift) and budgets only the hand-written kind: it stands at **0** — the whole node library is free of hand-written per-backend shader text; keep it there. One-arg `raw()` is for whole shared helper-function bodies (`noise-functions.ts`) only, never node body logic.
- **`raw(glsl, wgsl)` skips mechanical translation.** It has caused three silent WebGPU-only bugs. The worst (`b56c19c`) reported compile SUCCESS and then dropped every frame.
- Library-wide ratio for calibration: 91 `raw()` against 1033 structured builders. The IR is real for most nodes — `gradient.ts` is 0 `raw()` / 290 builders.

### Verification

- **Every gate needs a mechanism-engaged assertion.** A centroid, mean, SSIM, or pixel diff passes *perfectly* when the feature under test is skipped entirely, because the output then equals the baseline. Pair the outcome check with proof the code path ran (an allocated texture size, a fetch count, an instrumented counter), then perturb the implementation and confirm the gate actually fails. This was caught three separate times in one day.
- **Read what a coverage number counts before trusting it.** `verify-ir-poc`'s "85 passed" is 37 real comparisons, 24 that assert only "lowering didn't throw", and 24 regexes — with `blur` not imported at all.
- **Defaults prove least.** Exercise non-default parameters and the whole enum space, and pair a child enum with whatever its `showWhen` requires — an unpaired child leaves the parent at its default and the branch is never generated. Seven Reeded Glass code paths shipped unvalidated that way.
- **Verify identifiers and factual claims against the source before writing them into a plan, doc, or commit message.** Plan code looks authoritative and has never run; it was wrong three times on one plan. `PHASE6-MULTIPASS.md` claimed a field "is supported in the data structure" that did not exist.

## Design System

**Golden Rule: Figma is the source of truth.** All visual additions (color, spacing, size, radius, text style, component) start as a Figma variable/component, flow into the DB, then into generated code:

```
Figma ──(REST API)──► tokens/sombra.ds.json ──(npm run tokens)──► src/index.css marker regions
                        (single source of truth)                   src/generated/ds.ts
                                                                   src/utils/port-colors.ts
```

- Components import `ds` from `@/generated/ds` and use its class strings; only runtime-conditional classes stay inline. If you must add inline visual Tailwind classes, append a migration task to `.claude/ds-queue.md`.
- DB contains colors, portColors, spacing, radius, sizes, textStyles, components (parts → generated Tailwind strings), nodeTemplates, scenes. Schema validated by `scripts/schema.ts` (Zod).
- After manual DB edits: `npm run tokens`. After Figma edits: `npm run tokens:sync`, then `npm run tokens:audit` to verify parity.

### Sombra design tokens (Tailwind classes via `@theme inline`)

| Tailwind class | Hex | Usage |
|---|---|---|
| `bg-surface` | `#0f0f1a` | App background, canvas |
| `bg-surface-alt` | `#1a1a2e` | Side panels |
| `bg-surface-raised` | `#252538` | Cards, node headers, inputs |
| `bg-surface-elevated` | `#2d2d44` | Hover states, node body, dropdowns |
| `text-fg` / `text-fg-dim` / `text-fg-subtle` / `text-fg-muted` | `#e8e8f0` / `#b8b8c8` / `#88889a` / `#5a5a6e` | Text hierarchy |
| `border-edge` / `border-edge-subtle` | `#3a3a52` / `#2a2a3e` | Borders, dividers |
| `border-edge-card` | `rgba(255,255,255,0.1)` | Node card border |
| `bg-indigo` / `bg-indigo-hover` / `bg-indigo-active` | `#6366f1` / `#818cf8` / `#4f46e5` | Accent states |

All tokens work with any prefix (`bg-`, `text-`, `border-`, `ring-`). There is no second token system: shadcn is gone, and Radix is used only for the Select's behaviour (`ui/select.tsx`).

## System-Wide Change Checklist

Non-trivial changes propagate across layers. Check what applies:

- **New node type:** file in `src/nodes/<category>/` with `glsl()` + `ir()`, register in `index.ts`, add to `BROWSER-AUTOMATION.md` node tables, Figma node template, `.figma/wiki/templates/node-templates.md`, node count in CLAUDE.md/ROADMAP.md, test preset in `src/utils/test-graph.ts` if it shows a key capability.
- **New port type:** `src/utils/port-colors.ts` (via DB), `isValidConnection` in `FlowCanvas.tsx`, Figma Port Types variable collection, `BROWSER-AUTOMATION.md` compatibility table.
- **New UI component:** reuse existing DS components first; add entry to `sombra.ds.json` (dsKey, parts with all visual fields, figmaNodeId), `npm run tokens`, wire to `ds.*`; Figma component (atomic hierarchy, variable-bound); wiki page + parity table.
- **New `window.__sombra` method or store shape change:** update `BROWSER-AUTOMATION.md`.
- **New token:** Figma variable collection first, then sync.
- **New icon:** `npm run icons:add <codeName> <lucideName>` (fetches from lucide-static → owned 16px/1.5 SVG in `src/icons/svg/` → regenerates `src/generated/icon-nodes.ts`), add the key to the `icons` registry (`src/components/icons.ts`), then mirror it into the Figma DS icon set (306:236) at 1.5 stroke. Icons are OWNED — no runtime lucide dependency; `npm run icons:gen:check` guards against stale generated output.

## Tips

- Read `ROADMAP.md` before starting a new phase; mimic existing patterns in `src/nodes/` when adding nodes.
- Shader errors are mapped back to node IDs — check console logs.
- `npm run lint` before committing.
- Test WebGL/WebGPU changes in Chrome, Firefox, Safari — shader compilation varies; WebGL2 fallback path must keep working.
- Figma pull uses version-check optimization (`lastFigmaVersion` in DB) — unchanged version exits early.

## Status

Phases 0–5 complete: editor, compiler, 52 nodes, save/load `.sombra` files, compact share URLs, per-node mini-previews, Cmd+K palette, design-system pipeline. **WebGPU migration complete** (main + preview renderers; WebGL2 fallback retained). Recent work: **Phase 6 multi-pass composable effects** (`PHASE6-MULTIPASS.md`) — relay passes for fragColor conflicts, ping-pong aliasing fixes for deep pass chains, 9-point anchor pin on Output node. Sprint-by-sprint history lives in `ROADMAP.md`.
