# Sombra - Project Guide for Codex

## Project Overview

**Sombra** is a browser-based, node-based WebGL shader builder. Users wire visual nodes together on a canvas to create fragment shaders, with a live fullscreen preview updating in real time. Think Shadertoy meets Blender's shader nodes, in the browser.

**Repository:** `spendolas/sombra`
**Deploy target:** custom domain `sombra.sh` via GitHub Pages (Vite `base: '/'`; `public/CNAME` carries the domain into every build). Legacy `spendolas.github.io/sombra` redirects to it.
**Tech:** Vite, React 19 + TypeScript (strict mode), React Flow, Zustand, Tailwind CSS v4, Raw WebGL2

## Tech Stack

| Layer | Choice | Notes |
|---|---|---|
| Build | Vite | Fast dev server, ESM-native |
| UI Framework | React 19 + TypeScript | Strict mode enabled |
| Node Canvas | @xyflow/react (React Flow v12) | Purpose-built node editor |
| State | Zustand | Lightweight, integrates well with React Flow |
| UI Components | Own components + react-resizable-panels | Radix only for the Select's behaviour |
| Styling | Tailwind CSS v4 | Utility-first, Vite plugin integration |
| WebGL | Raw WebGL2 | No Three.js - output is fragment shaders only |
| Layout | @dagrejs/dagre | DAG auto-layout for node positioning |
| GLSL | GLSL ES 3.0 | Modern syntax, 97%+ browser support |
| Backend | None (Phase 0-4) | localStorage + JSON export, static site |
| Deploy | GitHub Pages | Free hosting at `/sombra/` base path |

## Project Structure

```
sombra/
├── tokens/
│   └── sombra.ds.json          # THE design system database (tokens + components)
├── scripts/
│   ├── generate-tokens.ts      # DB → index.css + ds.ts + port-colors.ts generator
│   ├── figma-pull.ts           # Figma REST API → DB sync
│   └── figma-audit.ts          # Figma↔DB parity comparison (tokens:audit)
├── src/
│   ├── components/      # React components (panels, toolbar, UI widgets)
│   │   ├── ui/          # Own primitives (slider, select, separator, etc.)
│   │   ├── base-node.tsx       # React Flow BaseNode wrapper
│   │   ├── labeled-handle.tsx  # React Flow typed handle with label
│   │   ├── zoom-slider.tsx     # React Flow zoom control
│   │   ├── PreviewToolbar.tsx  # Preview mode switcher (4 view modes)
│   │   ├── PreviewPanel.tsx    # Docked preview container
│   │   ├── FloatingPreview.tsx # Draggable/resizable floating preview window
│   │   ├── FullWindowOverlay.tsx # Fullscreen preview overlay
│   │   └── GraphToolbar.tsx    # Save/Open .sombra file toolbar (top-left canvas pill)
│   ├── generated/
│   │   └── ds.ts               # Generated component Tailwind class strings
│   ├── lib/             # Utility functions (cn helper, etc.)
│   ├── nodes/           # Node type definitions (one file per category or node)
│   ├── compiler/        # Graph-to-GLSL compiler logic
│   ├── stores/          # Zustand stores for app state
│   ├── utils/           # Graph layout, test presets, port-colors.ts (generated), sombra-file.ts
│   ├── sandbox/         # Dev-only component harnesses — see src/sandbox/README.md
│   ├── webgl/           # WebGL renderer (fullscreen quad, offscreen preview)
│   ├── App.tsx          # Root layout component
│   ├── main.tsx         # Entry point (inits node library + dev bridge)
│   ├── dev-bridge.ts    # Exposes window.__sombra for browser automation
│   └── index.css        # Tailwind imports + dark theme (marker regions generated from DB)
├── .env                 # FIGMA_TOKEN for Figma REST API (gitignored)
├── public/              # Static assets
├── ROADMAP.md           # Detailed roadmap (Phases 0-5)
├── BROWSER-AUTOMATION.md # Full API reference for window.__sombra
├── AGENTS.md            # This file
└── package.json
```

## Key Conventions

- **TypeScript strict mode** everywhere - no implicit any, strict null checks
- **Tailwind utility classes only** - no per-component CSS files, no inline `style={{}}` for colors
- **Dark theme** - base background `#0f0f1a`, Sombra tokens registered in Tailwind `@theme inline`
- **Imperative WebGL** - direct WebGL2 API, no abstraction libraries
- **Single offscreen context** - for node previews, avoids context limit (8-16)
- **Component naming** - PascalCase for React components, camelCase for utilities
- **File organization** - one node type per file in `src/nodes/`, grouped by category

## Guardrails

Each exists because it was violated and cost real time. Evidence in `docs/research/`.

### Scope

- **One concern per change.** Hoisting, sharing, renaming, and "while I'm here" cleanups are their own commits — never side effects of a feature. Sharing three colour helpers as a convenience during frost work left two registration shapes for the same functions, which silently became a duplicate-definition compile failure blocking an unrelated migration hours later.
- **Don't broaden a task because you're already in the file.** Note what you spot and move on. A campaign landing six justified changes at once is how a file drifts without anyone noticing.

### Codegen — both backends, always

- **Extend the IR rather than reaching for `raw()`.** `src/compiler/ir/types.ts` is 292 lines of this project's own code with no external contract; adding a statement or expression kind is ~50 lines across `types.ts` + both backends (copy the `case 'for'` lowering). `raw()` is one line, which is why `reeded-glass.ts` reached 38 `raw()` against 10 structured builders and now cannot be verified.
- **`raw()` budget.** The hazard is HAND-WRITTEN two-arg `raw(glsl, wgsl)` — two texts that drift by construction. `verify:raw-budget` counts those separately from single-emitter splits (`raw(emit('glsl'), emit('wgsl'))` — one source parameterised by backend, cannot drift) and budgets only the hand-written kind: it stands at **0** — the whole node library is free of hand-written per-backend shader text; keep it there. One-arg `raw()` is for whole shared helper-function bodies only, never node body logic.
- **`raw(glsl, wgsl)` skips mechanical translation.** It has caused three silent WebGPU-only bugs; the worst reported compile SUCCESS then dropped every frame.
- Calibration: 91 `raw()` against 1033 structured builders library-wide. The IR is real for most nodes — `gradient.ts` is 0 `raw()` / 290 builders.

### Verification

- **Every gate needs a mechanism-engaged assertion.** A centroid, mean, SSIM, or pixel diff passes *perfectly* when the feature under test is skipped entirely, because the output then equals the baseline. Pair the outcome check with proof the code path ran (allocated texture size, fetch count, an instrumented counter), then perturb the implementation and confirm the gate fails. Caught three separate times in one day.
- **Read what a coverage number counts before trusting it.** `verify-ir-poc`'s "85 passed" is 37 real comparisons, 24 that assert only "lowering didn't throw", and 24 regexes — with `blur` not imported at all.
- **Defaults prove least.** Exercise non-default parameters and the whole enum space, and pair a child enum with whatever its `showWhen` requires — an unpaired child leaves the parent at its default and the branch is never generated. Seven Reeded Glass code paths shipped unvalidated that way.
- **Verify identifiers and factual claims against the source before writing them into a plan, doc, or commit message.** Plan code looks authoritative and has never run; it was wrong three times on one plan.

> **Note:** the rest of this file is stale relative to `CLAUDE.md` (it predates the WebGPU migration and the multi-pass RenderPlan). Treat `CLAUDE.md` as authoritative for architecture; this section is kept in sync deliberately.

## Commands

```bash
npm run dev          # Start dev server (auto-generates tokens first)
npm run build        # Production build (auto-generates tokens first)
npm run lint         # Run ESLint
npm run preview      # Preview production build locally
npm run tokens       # Generate CSS + ds.ts + port-colors from sombra.ds.json
npm run tokens:pull  # Fetch latest values from Figma REST API → update DB
npm run tokens:sync  # Pull from Figma + regenerate code (the main workflow)
npm run tokens:check # CI guard: fail if generated files diverge from DB
npm run tokens:audit # Compare DB component parts against Figma REST API (requires FIGMA_TOKEN)

# Component sandboxes (see src/sandbox/README.md)
npm run sandbox           # Dev server opened to the routed sandbox shell (sandbox.html)
npm run sandbox:gen       # Regenerate per-harness standalone dev entries from src/sandbox/registry.ts
npm run sandbox:gen:check # CI guard: fail if standalone entries are stale
npm run verify:sandbox    # Assert sandbox stays out of the prod build (input allowlist + import boundary)

# Shader embed (see EMBED.md)
npm run build:embed         # build the standalone UMD player → dist/embed/sombra-player.<version>.umd.js
npm run verify:embed        # pure offline checks: artifact roundtrip + manifest + ramp knobs + snippets + site
npm run verify:embed:bundle # post-build gate: player pulls in no React/xyflow/compiler/nodes, under size budget
npm run verify:embed:smoke  # playwright end-to-end smoke + lifecycle (own dev server + Chrome)
npm run verify:embed:clock  # player clock + play/pause contract, both backends (own dev server + Chrome)
npm run verify:embed:inputs  # host pointer (setPointer / Pointer node) + setImage / video for host-supplied Image nodes, both backends (own dev server + Chrome)
npm run verify:embed:site   # site-base fixture + static site checklist C1..C8 (offline; `<file.ombra>` arg checks any file)
npm run verify:embed:site:gpu # runtime site checklist R1..R9 on the fixture, both backends (own dev server + Chrome)
npm run verify:embed-knob-table-ui # knob table in the real Embed modal: rows = manifest, clash notice, copy, placement (own dev server + Chrome)
npm run verify:node-rename  # node labels (embed knob keys): one undo step, normalised, never in a compile key
npm run verify:knob-overrides                 # knob rename + hide: key follows the name, hidden left out of the manifest, one undo step, no recompile
npm run verify:node-sections    # section collapse state: no history, no compile key, saved; duplicate-name slug = manifest's
npm run verify:node-sections-ui # Transform gathered wires, open-on-drag (mouse+touch), persistence, inline rename — live editor (Chrome)
npm run verify:image-on-load-ui # saved image shows after a reload without touching the canvas, both backends (Chrome)
npm run verify:image-crop-ui # Image node: SVG upload, crop editor drags, undo, reset, no recompile — live editor (Chrome)
npm run verify:image-effects:gpu # Displace, Glitch, crop, Hue / Saturation, Trig phase, fractal Noise, Shape, Dither shapes: pixels on both backends (Chrome)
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
npm run verify:ramp-knobs   # ramp/gradient stops as embed knobs (offline)
npm run verify:ramp-knobs:gpu # one stop's alpha → 0 clears exactly its band, both backends
```

## Architecture

### WebGL Rendering

- **Fullscreen quad**: 2 triangles covering clip space (-1 to 1), vertex shader passes through, fragment shader does all the work
- **Shader compilation**: Graph nodes → topological sort → GLSL code generation → WebGL program compilation
- **Uniforms**: Built-in `u_time`, `u_resolution`, `u_mouse`, `u_mouse_vel`, `u_mouse_active`, `u_mouse_pressure` (the pointer: centred, still and absent by default; the editor and `Sombra.createPointerFeed` feed it, or a host calls `handle.setPointer`), `u_ref_size`, `u_frame_scale`, `u_dpr`, `u_viewport`; user-defined uniforms from node parameters
- **Fixed reference sizing**: `u_ref_size` is a constant (`REFERENCE_SIZE = 512`, shared in `src/renderer/constants.ts`), NOT captured per-canvas. `auto_uv` = `(fragXY - u_resolution*u_anchor) / (u_frame_scale * u_ref_size) + u_anchor` is anchor-relative — resizing reveals/hides edges without zoom/distortion and pins content to the Output node anchor
- **`u_frame_scale` vs `u_dpr`**: `u_frame_scale` is the reference↔device ratio for layout/composition (auto_uv + all scene-locked features scale by it, so feature size in reference units is resolution/framing-invariant); `u_dpr` is a pure device-density knob. Live: both = `min(devicePixelRatio,2)×dprScale`. Export: `computeFraming` sets `u_frame_scale` = framing scale, `u_dpr` = 1. Gate: `npm run verify:frame-scale-invariance`
- **Preview rendering**: Single offscreen WebGL context captures frames to `<img>` for per-node previews

### Node System

Nodes have:
- **Type** (e.g., `noise`, `mix`, `uv_coords`)
- **Inputs/Outputs** with typed ports (float, vec2, vec3, vec4, color, sampler2D)
- **Parameters** with default values
- **GLSL generator function** - emits GLSL code snippet given inputs/outputs/params
- **Optional custom UI** - React component for node body (e.g., color picker, sliders)

### Preview Mode System

The shader preview supports three modes, switchable via a 4-icon toolbar pill:
- **Docked (vertical/horizontal split)**: Preview panel alongside the node canvas in a resizable split. Split sizes are persisted per direction in the settings store.
- **Floating**: Draggable, resizable window overlaid on the canvas. Resize from all 4 corners and edges with viewport clamping. Position and size persisted.
- **Fullwindow**: Full-screen overlay. Esc returns to the previous mode (not always docked).

Canvas reparenting: A single `<canvas>` element is moved between target refs (`dockTargetRef`, `floatTargetRef`, `fullTargetRef`) via `useEffect` depending on `previewMode` and `splitDirection`.

### Your own nodes (`src/made/`)

The UI says "Make node" and "My nodes", never "subgraph". A made node is a canvas node of type `made:<id>`; `graphStore.made[id]` holds what it is made from (`MadeDef`: inner graph, inputs, outputs), shared by every copy. Each copy keeps only its own outside values in `params`.

- **Compiler, worker and renderers never see one.** `flattenDoc` (`flatten.ts`) swaps them for plain nodes on the main thread before compile, thumbnails, export, embed and the viewer. Anything that reads the graph for the picture must use `currentFlatGraph()` / `useFlatGraph()` (`stores/flat-graph.ts`), not the store's `nodes`.
- **The store's `nodes` / `edges` are the OPEN level.** `path` = the copies opened through, `root` = the main canvas while inside. For the whole shader use `graphDocument()` / `documentOf(state)`.
- While one is open, `CanvasCard` floats the node canvas 16 px in on a plain backdrop, in every preview layout. `level-transition.ts` grows it out of the node and back: a still copy of the old level covers the swap until the new nodes are measured and framed, then only a clip-path window moves. Never resize the picture or move the live canvas for the effect.
- A pin is a wire from the inner Inputs node (`made_in`); menus and checkboxes, which have no handle, use `input.links`.
- `stores/myNodesStore.ts` = My nodes in localStorage. A shader always carries its own copies; `rev` decides when Update shows, and it is never automatic.
- Everything read from a file, link, clipboard or storage goes through `read-made.ts`.

### State Management

- **Zustand stores** for app-wide state (nodes, edges, settings)
- **React Flow** manages canvas state (pan, zoom, selection)
- **Settings store** persisted to `localStorage` (preview mode, split sizes, floating position/size)

### Dev Bridge (`window.__sombra`)

At startup, `main.tsx` calls `installDevBridge()` which mounts a programmatic API on `window.__sombra`. This allows the Codex Chrome extension, browser console, or any automation tool to create, wire, and manipulate nodes via JavaScript injection.

Key methods: `createNode()`, `connect()`, `setParams()`, `moveNode()`, `removeNode()`, `clearGraph()`, `compile()`, `describeGraph()`, `describeNode()`, `listNodeTypes()`, `exportGraph()`, `importGraph()`, `getFragmentShader()`.

Raw store access: `sombra.stores.graph`, `sombra.stores.compiler`, `sombra.stores.settings`.

See [`BROWSER-AUTOMATION.md`](BROWSER-AUTOMATION.md) for the full API reference with examples.

### Shader Embed (`src/embed/`) — see `EMBED.md`

Publish a compiled shader and embed it on any third-party site. **Two halves with a hard import boundary:**

- **Player half (the shipped bundle):** `version.ts`, `vertex.ts`, `artifact.ts` (`SceneArtifact` codec — compiled `RenderPlan` minus vertex shaders + knob manifest + baked images, deflated to base64url), `player.ts` (`mount` → `SceneHandle`, reuses `createShaderRenderer`), `perf-harness.ts` (IntersectionObserver/visibility/reduced-motion/resize gating), `auto-init.ts`, `index.ts` (UMD global `Sombra`). **This half must import ONLY `src/renderer/*`, `src/embed/*`, and `pako` — never React, `@xyflow/react`, `src/compiler/*`, `src/nodes/*`, or `sombra-file.ts`** (type-only imports are fine — they erase). Enforced by `scripts/verify-embed-bundle.ts`.
- **Editor half (runs in the app, not the bundle):** `manifest.ts` (`buildManifest`), `publish.ts` (`publishScene`/`buildSnippets`), `EmbedModal.tsx` — these MAY import compiler/nodes/xyflow.
- **Build target:** `npm run build:embed` (via `vite.embed.config.ts`) emits a self-contained version-pinned UMD to `dist/embed/`, chained into `npm run build` so it ships to GitHub Pages at `/sombra/embed/`. The player owns a byte-identical copy of the compiler's vertex shader (`vertex.ts`); the round-trip test keeps them in sync.

## Development Workflow

1. **Adding a new node type**:
   - Create a file in `src/nodes/<category>/` (e.g., `src/nodes/noise/simplex.ts`)
   - Define `NodeDefinition` with inputs, outputs, defaults, GLSL generator
   - Register in node registry
   - Add to node palette UI

2. **Updating the compiler**:
   - Modify `src/compiler/` to handle new port types or conversions
   - Ensure topological sort handles new edge cases
   - Map shader errors back to nodes for debugging

3. **Adding UI components**:
   - Primitives live in `src/components/ui/`, styled with `ds.*` classes; there is no shadcn

4. **Styling**:
   - Use Tailwind utility classes directly in JSX — never inline `style={{}}` for Sombra tokens
   - Use Sombra design tokens: `bg-surface`, `text-fg-dim`, `border-edge`, etc. (see Design Tokens below)
   - React Flow components that only accept `style` props (not `className`) may use `var(--surface)` etc.
   - Base dark theme colors defined in `src/index.css` `:root` block

5. **Testing**:
   - Manual testing via dev server (`npm run dev`)
   - Shader compilation errors logged to console with node IDs
   - Future: Unit tests for compiler, integration tests for rendering

## System-Wide Change Checklist

Every non-trivial change should propagate across these layers. Check each that applies:

### Code
- [ ] New node type: create `src/nodes/<category>/<name>.ts`, register in `src/nodes/index.ts`
- [ ] New UI component: identify atomic level (atom/molecule/organism), reuse existing DS components first
- [ ] Token compliance: no raw hex values outside `port-colors.ts` and `bg-black` containers
- [ ] Connectable params / new port types: update `isValidConnection` in `FlowCanvas.tsx`
- [ ] New port type: add to `src/utils/port-colors.ts` + update Figma Port Types variable collection
- [ ] New icon: `npm run icons:add <codeName> <lucideName>` (fetches from lucide-static → owned 16px/1.5 SVG in `src/icons/svg/` → regenerates `src/generated/icon-nodes.ts`), add the key to the `icons` registry (`src/components/icons.ts`), then mirror it into the Figma DS icon set (306:236) at 1.5 stroke. Icons are OWNED — no runtime lucide dependency; `npm run icons:gen:check` guards against stale generated output.

### Design System Database
- [ ] New UI component: add component entry to `sombra.ds.json` with `dsKey`, `parts`, `figmaNodeId`
- [ ] Component parts: include all visual fields (textStyle, textColor, cursor, hover states, etc.) — not just structural
- [ ] After DB changes: run `npm run tokens` to regenerate, then wire component to `ds.*` references
- [ ] After Figma changes: run `npm run tokens:audit` to verify Figma↔DB parity
- [ ] Inline visual classes: if adding visual Tailwind classes directly (not from `ds.*`), append a task to `.Codex/ds-queue.md` for DS migration

### Browser Automation (`BROWSER-AUTOMATION.md`)
- [ ] New node type: add to Node Types tables (inputs, outputs, key params)
- [ ] New port type: add to Port Types & Compatibility table
- [ ] New API method on `window.__sombra`: document in API Reference section
- [ ] Changed store shape: update Raw Store Access section

### Figma Design System
- [ ] New UI component: create Figma component following atomic hierarchy (atom → molecule → organism), bind all fills/strokes/spacing to existing Figma variables — see [`.figma/IMPLEMENTATION_GUIDE.md`](.figma/IMPLEMENTATION_GUIDE.md)
- [ ] New node type: create node template on Templates page using Node Card component instance with correct handles and params
- [ ] New token/variable: add to the appropriate Figma variable collection (UI Colors / Port Types / Spacing / Radius / Sizes)
- [ ] Reuse first: check existing Figma components before creating new ones — compose existing atoms/molecules

### Figma Wiki (`.figma/wiki/`)
- [ ] New component: add wiki page at appropriate level (`atoms/`, `molecules/`, `organisms/`)
- [ ] New node type: update `templates/node-templates.md` inventory
- [ ] Update `README.md` parity table and Table of Contents
- [ ] Update `.figma/IMPLEMENTATION_GUIDE.md` Section 4 Code Connect table if new named React component

### Project Documentation
- [ ] Update node count in AGENTS.md and ROADMAP.md
- [ ] Update phase status / sprint notes if delivering a tracked feature
- [ ] Add new node to test graph presets in `src/utils/test-graph.ts` if it demonstrates a key capability

### Cross-Session Memory
- [ ] Update memory files if new conventions, architecture decisions, or workflow patterns were introduced

## Deployment

- **GitHub Actions workflow** (`.github/workflows/deploy.yml`) builds on push to `main`
- Outputs `dist/` to `gh-pages` branch
- Site available at `https://sombra.sh/`
- Vite config has `base: '/sombra/'` for correct asset paths

## Phase 0 Status

✅ Complete — Scaffold, React Flow canvas, WebGL2 renderer, GitHub Pages deployment.

## Next Steps (Phase 3 — remaining)

Save/Load is complete (`.sombra` file format + GraphToolbar). Remaining Phase 3 items:

- "Copy GLSL" button — exports the compiled fragment shader to clipboard
- Embed HTML snippet generator
- `/embed.html?material=<base64>` shareable URLs (still static, no backend)

See `ROADMAP.md` for full Phase 3 checklist.

## Design Decisions (Why We Did It This Way)

**Why no Three.js?**
All output is 2D fragment shaders on a fullscreen quad. Three.js adds complexity (scene graph, cameras, mesh management) we don't need. Raw WebGL2 is simpler and more direct.

**Why Zustand over Redux/Context?**
Lightweight, minimal boilerplate, pairs naturally with React Flow's own state. Redux would be overkill for this project's scope.

**Why Tailwind v4 (Vite plugin)?**
Faster than PostCSS setup, cleaner integration. v4's Vite plugin is the recommended approach for new projects.

**Why static site / no backend initially?**
Keeps architecture simple. localStorage + JSON export covers MVP use cases. Backend added later (Phase 5) only when sharing/gallery features demand it.

**Why GitHub Pages?**
Free, simple, integrates well with GitHub Actions. Custom domain can be added later if needed.

## Resources

- [React Flow docs](https://reactflow.dev/)
- [Zustand docs](https://zustand-demo.pmnd.rs/)
- [Tailwind CSS v4 docs](https://tailwindcss.com/docs)
- [WebGL2 fundamentals](https://webgl2fundamentals.org/)
- [GLSL ES 3.0 spec](https://www.khronos.org/registry/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf)

## Tips for Future Sessions

- Always read `ROADMAP.md` before starting a new phase
- Check `src/` structure before creating new files - follow existing patterns
- When adding nodes, mimic existing node structure in `src/nodes/`
- Shader errors are mapped back to node IDs - look for console logs
- Use `npm run lint` before committing to catch TypeScript errors early
- Test WebGL changes in multiple browsers (Chrome, Firefox, Safari) - shader compilation can vary
- After any change, run through the **System-Wide Change Checklist** above — it covers code, Figma DS, wiki, browser automation, and project docs

## Current Phase

**Phase 0** - ✅ Complete
**Phase 1** - ✅ Complete (16 nodes, compiler, live preview, full reactive pipeline)
**Phase 1.2** - ✅ Complete (UI polish, resizable layout, frozen-ref preview)
**Phase 2** - ✅ Complete (Spectra Mode + UX Polish — 23 nodes, all spectra presets reproducible)
**Phase 2.5** - ✅ Complete (Preview Mode System + UI Polish)
**Dev Bridge** - ✅ Complete (`window.__sombra` API for browser automation)
**Phase 3** - 🔄 In Progress (Save/Load .sombra files complete; Copy GLSL + Embed pending)

### Phase 2.5 — Preview Mode System + UI Polish ✅ Complete

Multi-mode preview system with toolbar, floating window, and layout refinements.

- **Preview modes**: Docked (vertical/horizontal split), Floating (PiP), Fullwindow (overlay with Esc to return to previous mode)
- **Preview toolbar**: 4-icon pill (Rows2, Columns2, PictureInPicture2, Scan) — active state `bg-indigo`, inactive hover `bg-white/15`, cursor-pointer on inactive, cursor-default on active
- **Floating preview**: Draggable via invisible top strip, resizable from all 4 corners + 4 edges, viewport-clamped resize, position/size persisted
- **Per-direction split sizes**: `verticalSplitPct`/`horizontalSplitPct` in settings store, persisted independently via `onLayoutChanged`
- **Canvas reparenting**: Single `<canvas>` moved between dock/float/fullwindow target refs. Reparenting is a layout effect (it must run before the gizmo overlays look for the canvas) and depends on both `previewMode` and `splitDirection`
- **Stable FlowCanvas mount**: FlowCanvas always renders at the same JSX tree position (inside a single `ResizablePanelGroup`) regardless of preview mode. The docked preview panel is conditionally rendered beside it. This prevents viewport jumping when switching modes.
- **Esc behavior**: Fullwindow Esc returns to `previousPreviewMode` (tracked in store), guards against looping back to fullwindow
- **Borderless panels**: Resize handles `bg-transparent hover:bg-edge-card`, no panel border classes
- **Default layout**: Side panels at 12% minimum, simple 4-node default graph (Time → Noise → Color Ramp → Output), fit-to-view on init
- Files: `PreviewToolbar.tsx`, `PreviewPanel.tsx`, `FloatingPreview.tsx`, `FullWindowOverlay.tsx`, `App.tsx`, `settingsStore.ts`, `resizable.tsx`

### Phase 2 — Spectra Mode + UX Polish

Replicate the full spectra-pixel-bg experience as composable node-graph features, plus connection UX polish. See `ROADMAP.md` for the full brief with sprint breakdown.

**Sprint 1 — Infrastructure + UX Polish** ✅ Complete
- Compiler: `functionRegistry` on `GLSLContext` with `addFunction()` for shared GLSL deduplication
- `'enum'` parameter type with shadcn `<Select>` renderer
- Handle colors: `BaseHandle` uses `handleColor` + `connected` props (filled/hollow)
- `TypedEdge` component with port-type edge coloring, `sourcePortType` in `EdgeData`
- Reconnectable edges, delete-on-drop, proximity connect (`connectionRadius=20`), single-wire-per-input swap in `onConnect`

**Sprint 2 — Noise Primitives** ✅ Complete
- Simplex 3D (upgrade), Value 3D, Worley, Box noise — all with `coords` + `z` + `scale` → `value`

**Sprint 3 — Fractal & Warp** ✅ Complete
- FBM (with `noiseType` enum + `fractalMode` enum), Turbulence, Ridged, Domain Warp

**Sprint 4 — Unified Noise Node + Cleanup** ✅ Complete
- Unified **Noise** node (`noise.ts`) with `noiseType` dropdown (simplex/value/worley/box)
- Turbulence & Ridged moved to Math category
- `NodeParameter.showWhen` for conditional param visibility (boxFreq only shown for box noise)
- Right-aligned output labels

**Sprint 4.5 — Connectable Parameters** ✅ Complete
- `connectable?: boolean` flag on `NodeParameter` — inline handle + slider, dims when wired
- Compiler: connectable params resolved as inputs (wired → source var, unwired → slider value)
- `ShaderNode.tsx` layout rework: pure inputs → connectable param rows → outputs → regular params
- `formatDefaultValue` outputs proper GLSL float literals (5 → "5.0")
- FBM refactor: lacunarity/gain as function args (wirable)
- Domain Warp: strength/frequency connectable
- Mix: factor connectable
- Brightness/Contrast: brightness/contrast connectable
- `isValidConnection` checks connectable params as valid connection targets

**Sprint 4.75 — Math Consolidation + UX Polish** ✅ Complete
- Unified **Arithmetic** node (add/sub/mul/div + dynamic 2-8 inputs via +/- buttons)
- Unified **Trig** node (sin/cos/tan/abs + connectable freq/amp)
- `dynamicInputs?: (params) => PortDefinition[]` on `NodeDefinition` for variable port count
- `hidden?: boolean` on `NodeParameter` for internal params (inputCount)
- Node layout: outputs above inputs, category removed from header
- Source value resolution: connected params show actual source value (constants) or "← SourceLabel" (dynamic)
- `PropertiesPanel` connection awareness: reads edges, builds `connectedSources` map with resolved values
- Noise `boxFreq` now connectable; FBM `octaves` now connectable (max-bound loop with early break)
- Node count: 18 (was 20 — delete add/multiply/sin/cos, add arithmetic/trig)

**Sprint 5 — UV Transform + Vec2 Constant** ✅ Complete
- Extended **UV Coordinates** node with 5 connectable SRT params: scaleX, scaleY (non-uniform), rotate, offsetX, offsetY
- GLSL: center → scale → rotate (2D matrix) → offset + re-center. Frozen-ref sizing preserved.
- New **Vec2 Constant** node: X/Y float sliders → vec2 output
- Follows Redshift UV Projection pattern: transform controls on the coordinate source, not separate nodes
- Files: modified `uv-coords.ts`, created `vec2-constant.ts`, updated `index.ts`
- Node count: 19 (was 18 — 1 new Vec2 Constant, UV Coords modified not added)

**Sprint 5.5 — Auto UV Default + Phase Rename** ✅ Complete
- **Compiler `auto_uv` sentinel**: `PortDefinition.default: 'auto_uv'` on vec2 inputs. Compiler generates frozen-ref UV inline when unconnected. Noise nodes produce visible patterns without wiring UV Coordinates.
- **Rename `z` → `phase`**: All 3 noise nodes (Noise, FBM, Domain Warp). Port id, label, GLSL refs. Communicates animation/evolution purpose.
- Default test graph simplified: removed UV Coordinates node (auto_uv makes it unnecessary)
- Node count: still 19 (no new nodes)

**Sprint 5.75 — Design Token Unification** ✅ Complete
- Renamed 13 CSS vars: `--bg-primary` → `--surface`, `--text-primary` → `--fg`, `--border-primary` → `--edge`, `--accent-primary` → `--indigo`, etc.
- Registered all tokens in Tailwind `@theme inline` as `--color-*` entries
- Converted 48 inline `style={{}}` to Tailwind utility classes across 8 files
- Only justified inline styles remain: React Flow component props + dynamic runtime `handleColor`
- shadcn oklch tokens kept separate (no visual regressions in shadcn primitives)

**Sprint 6 — Color Ramp** ✅ Complete
- Color Ramp node: multi-stop gradient mapper (`float 0-1 → vec3 color`) with smooth/linear/constant interpolation
- `ColorRampEditor` component: draggable stops, per-stop color picker, 6 palette presets (Cobalt Drift, Violet Ember, Teal Afterglow, Solar Ember, Citrus Pulse, Rose Heat)
- Figma DS: Gradient Editor molecule (`50:4208`), Color Ramp template (`50:4226`), Palette Item (`50:4260`) — all variable-bound
- Files: `src/nodes/color/color-ramp.ts`, `src/components/ColorRampEditor.tsx`, modified `src/nodes/index.ts`

**Sprint 7 — Pixel Rendering** ✅ Complete
- **Pixel Grid** node: quantization + Bayer 8×8 dithering + shape SDF masking (circle/diamond/triangle)
- **Bayer Dither** node: standalone 8×8 ordered dither threshold pattern
- New `Post-process` category with shared `bayer8x8` function (bit-interleave, deduped via `addFunction`)
- Shape SDFs registered with per-shape keys (`sdf_circle`, `sdf_diamond`, `sdf_triangle`) for multi-instance safety
- Connectable params: `pixelSize`, `dither` on Pixel Grid
- Files: `src/nodes/postprocess/pixel-grid.ts`, `src/nodes/postprocess/bayer-dither.ts`, modified `src/nodes/index.ts`

**Visual Parity Fix** ✅ Complete
- **Pixel Grid** + **Bayer Dither**: removed `coords` input, now use `gl_FragCoord.xy` directly (fixes non-square pixels from double aspect correction)
- **Quantize UV** node: snaps `gl_FragCoord.xy` to pixel-grid cell centers, outputs frozen-ref UV space coordinates. Wire to noise `coords` for uniform color per cell (chunky pixel look). Connectable `pixelSize` param (2-64).
- Spectra Value FBM preset updated: Quantize UV → Noise.coords for per-cell noise sampling
- Files: modified `pixel-grid.ts`, `bayer-dither.ts`, created `postprocess/quantize-uv.ts`, modified `index.ts`, `test-graph.ts`

**Acceptance test:** All 4 spectra presets (Value FBM, Simplex FBM, Worley Ridged, Box None) reproducible as node graphs. ✅

**Auto-Layout Utility** ✅ Complete
- **Dagre auto-layout** (`src/utils/layout.ts`): two-pass layout for test graph presets
  - Pass 1: `@dagrejs/dagre` LR layout with estimated node dimensions from `NodeDefinition` port counts
  - Pass 2: handle-order post-processing — reorders siblings in the same dagre rank feeding the same target so nodes match the target's input handle order (top handle → topmost node)
- Node size estimation: header + outputs + inputs + connectable params + regular params + custom component area
- All 4 spectra presets and utility test graphs use `layoutGraph()` — no manual positions needed
- Files: `src/utils/layout.ts` (new), `src/utils/test-graph.ts` (all presets use layoutGraph), `package.json` (+@dagrejs/dagre)

**Node count after Sprint 4.75:** 18 nodes (down from 20 — merged 4 math nodes into 2)
**Node count after Sprint 5:** 19 nodes (18 + Vec2 Constant; UV Coords modified, not added)
**Node count after Sprint 5.5:** 19 nodes (no new nodes — compiler change + rename only)
**Node count after Sprint 6:** 20 nodes (19 + Color Ramp)
**Node count after Sprint 7:** 22 nodes (20 + Pixel Grid + Bayer Dither)
**Node count after Visual Parity Fix:** 23 nodes (22 + Quantize UV) — **Phase 2 complete**

## Design Tokens

Sombra uses custom CSS variables registered with Tailwind v4's `@theme inline` block in `src/index.css`. Always use the Tailwind utility classes — never inline `style={{}}` for these colors.

| CSS Variable | Tailwind Class | Hex | Usage |
|---|---|---|---|
| `--surface` | `bg-surface` | `#0f0f1a` | App background, canvas |
| `--surface-alt` | `bg-surface-alt` | `#1a1a2e` | Side panels, secondary bg |
| `--surface-raised` | `bg-surface-raised` | `#252538` | Cards, node headers, inputs |
| `--surface-elevated` | `bg-surface-elevated` | `#2d2d44` | Hover states, node body, dropdowns |
| `--fg` | `text-fg` | `#e8e8f0` | Primary text, node titles |
| `--fg-dim` | `text-fg-dim` | `#b8b8c8` | Secondary text, descriptions |
| `--fg-subtle` | `text-fg-subtle` | `#88889a` | Labels, category headers |
| `--fg-muted` | `text-fg-muted` | `#5a5a6e` | Disabled text, IDs, hints |
| `--edge` | `border-edge` | `#3a3a52` | Primary borders, dividers |
| `--edge-subtle` | `border-edge-subtle` | `#2a2a3e` | Subtle borders, node separators |
| `--edge-card` | `border-edge-card` | `rgba(255,255,255,0.1)` | Node card border (white 10%) |
| `--indigo` | `bg-indigo` / `text-indigo` | `#6366f1` | Accent, selection highlight |
| `--indigo-hover` | `bg-indigo-hover` | `#818cf8` | Accent hover state |
| `--indigo-active` | `bg-indigo-active` | `#4f46e5` | Accent active/pressed state |

All tokens work with any Tailwind color utility prefix: `bg-`, `text-`, `border-`, `ring-`, etc.

There is no second token system: shadcn is gone, and Radix is used only for the Select's behaviour.

## Design System Database

**Golden Rule: Figma is the source of truth.** ALL visual additions start in Figma first. Any new color, spacing, size, radius, text style, or component MUST be created as a Figma variable/component and connected to the token system BEFORE writing code. The flow is always: **Figma → DB → generated code → components.**

### Architecture

```
Figma  ──(REST API)──►  tokens/sombra.ds.json  ──(generate)──►  src/index.css (CSS vars)
                           (single source                        src/generated/ds.ts (component classes)
                            of truth)                             src/utils/port-colors.ts
```

**One database. Two generators. Zero manual CSS for design tokens.**

### Database (`tokens/sombra.ds.json`)

The unified DS database contains:
- **colors** (14): UI Colors with CSS vars + Tailwind mappings (keyed by Figma VariableID)
- **portColors** (7): Port type colors for handles/edges
- **spacing** (7): Spacing tokens with CSS vars
- **radius** (4): Border radius tokens
- **sizes** (10): Component size tokens
- **computed** (1): Derived tokens (e.g., `handle-offset`)
- **textStyles** (11): Typography utilities (keyed by Figma style key)
- **components** (22): Component parts with full visual properties (see ComponentPart below)
- **nodeTemplates** (23): Node type reference data
- **scenes** (5): Scene/layout reference data

### ComponentPart Schema

Each component part in the DB maps to a generated Tailwind class string in `ds.ts`. The generator converts structured fields to Tailwind utilities:

| Field | Example | Output |
|---|---|---|
| `layout` | `"horizontal"` | `flex flex-row` |
| `fill` | `"surface/raised"` | `bg-surface-raised` |
| `stroke` | `{ color: "edge/default" }` | `border border-edge` |
| `radius` | `"md"` | `rounded-md` |
| `padding` | `{ x: "lg", y: "md" }` | `px-lg py-md` |
| `gap` | `"sm"` | `gap-sm` |
| `textStyle` | `"text-body"` | `text-body` |
| `textColor` | `"fg-dim"` | `text-fg-dim` |
| `cursor` | `"move"` | `cursor-move` |
| `transition` | `"colors"` | `transition-colors` |
| `userSelect` | `"none"` | `select-none` |
| `position` | `"relative"` | `relative` |
| `z` | `50` | `z-50` |
| `overflow` | `"hidden"` | `overflow-hidden` |
| `width` / `height` | `"full"` | `w-full` / `h-full` |
| `hover.fill` | `"surface/elevated"` | `hover:bg-surface-elevated` |
| `hover.textColor` | `"fg"` | `hover:text-fg` |
| `extra` | `"nodrag nowheel"` | `nodrag nowheel` (passthrough) |

Design classes (everything above) come from `ds.*`. Only runtime-dynamic classes (conditional on JS state, React Flow selectors) stay inline in component code.

### Generated Files

| File | Generated from | Purpose |
|---|---|---|
| `src/index.css` (4 marker regions) | tokens: colors, spacing, sizes, radius, text styles | CSS variables + Tailwind `@theme inline` + `@utility` blocks |
| `src/generated/ds.ts` | components | Typed Tailwind class string objects for each component |
| `src/utils/port-colors.ts` | portColors | Port type → color constant map |

Components import `ds` and use class strings directly:
```tsx
import { ds } from '@/generated/ds';
<BaseNode className={cn(ds.nodeCard.root, "min-w-node")}>
```

All visual classes (fill, stroke, radius, spacing, text styles, colors, hover states, cursors, transitions) come from `ds.*`. Only runtime-dynamic classes (conditional on JS state) stay inline.

### Figma Sync Workflow

The daily flow: **`npm run tokens:sync`** — pulls from Figma REST API, updates DB, regenerates code. Requires `FIGMA_TOKEN` in `.env` (personal access token from figma.com/developers).

| Scenario | Command |
|---|---|
| Token changed in Figma | `npm run tokens:sync` |
| Component changed in Figma | `npm run tokens:sync` (for token values) + manual DB component part update |
| New token added in Figma | `npm run tokens:sync` → auto-detected, needs manual DB entry |
| DB edited manually | `npm run tokens` |
| CI drift check | `npm run tokens:check` |
| Figma↔DB parity audit | `npm run tokens:audit` (compares DB component parts against Figma REST API) |

The pull script (`scripts/figma-pull.ts`) uses version-check optimization: compares Figma file version to `lastFigmaVersion` in DB. If unchanged, exits early (1 API call). Only does full scan when version bumps.

## Important Layout Notes

The app uses react-resizable-panels for the main layout:
- Outer horizontal group: palette (12%) | center | properties (12%) — panels start at minimum width
- When docked: inner split group (vertical or horizontal) with canvas + preview. Split sizes persisted per direction via `verticalSplitPct`/`horizontalSplitPct` in settings store. FlowCanvas always stays mounted at the same tree position — only the preview panel is conditionally rendered.
- When floating/fullwindow: center is full-width canvas only; preview renders in separate overlay components
- Panel resize handles are invisible by default (`bg-transparent`), visible on hover (`hover:bg-edge-card`)
- No visible borders between panels — clean seamless look
- React Flow requires its parent to have explicit width/height — the panel system provides this
- Canvas reparenting `useEffect` must depend on both `previewMode` and `splitDirection` to re-attach canvas after panel remounts
- See [src/App.tsx](src/App.tsx) and [src/components/ui/resizable.tsx](src/components/ui/resizable.tsx)
