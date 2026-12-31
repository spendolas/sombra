# Node Templates

## Overview

24 node templates on the Figma Templates page. Each template is a **COMPONENT** that composes child instances (Node Header, Labeled Handles, Connectable Param Rows, Float Sliders, Enum Selects, etc.) configured for that node type.

> **Figma ID drift:** the `Figma ID` column below is stale for the pre-2026-07 rows (e.g. HSV to RGB / Brightness are `123:1832` / `123:1833` here but `123:1822` / `123:1823` in `tokens/sombra.ds.json` + live Figma). The DB (`nodeTemplates`) is the authoritative map. The rows for Warp, Hue / Saturation, Brightness/Contrast, Reeded Glass, Pixelate, Displace, Glitch, Field and Curve use the real live IDs. Re-audit this table against the DB when convenient.

**Figma Page:** Templates
**Figma URL:** [Open Templates page](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=44:3164)

## Template Inventory

| Template | Figma ID | Category | Inputs | Outputs | Connectable Params | Regular Params | Custom Component |
|---|---|---|---|---|---|---|---|
| Number | `123:1815` | Input | 0 | 1 (float) | 0 | 1 (value) | — |
| Color | `123:1816` | Input | 0 | 1 (vec3) | 0 | 1 (color) | — |
| Vec2 | `123:1817` | Input | 0 | 1 (vec2) | 0 | 2 (x, y) | — |
| UV Transform | `123:1819` | Input | 0 | 1 (vec2) | 5 (scaleX, scaleY, rotate, offsetX, offsetY) | 0 | — |
| Time | `123:1822` | Input | 0 | 1 (float) | 0 | 0 | — |
| Resolution | `123:1823` | Input | 0 | 1 (vec2) | 0 | 0 | — |
| Random | `123:1828` | Input | 0 | 1 (float) | 1 (seed) | 0 | — |
| Math | `123:1815` | Math | 0 | 1 (float) | 2+ (A, B, …) | 1 (operation) | +/- buttons |
| Trig | `123:1829` | Math | 1 (x) | 1 (result) | 3 (freq, amp, phase) | 1 (function) | — |
| Mix | `123:1830` | Math | 2 (a, b) | 1 (result) | 1 (factor) | 0 | — |
| Remap | `123:1831` | Math | 1 (x) | 1 (result) | 4 (inMin, inMax, outMin, outMax) | 0 | — |
| Smoothstep | `123:1818` | Distort | 1 (value) | 1 (result) | 2 (min, max) | 0 | — |
| Turbulence | `123:1820` | Distort | 1 (x) | 1 (result) | 0 | 0 | — |
| Ridged | `123:1821` | Distort | 1 (x) | 1 (result) | 0 | 0 | — |
| Noise | `123:1812` | Noise | 2 (coords, phase) | 1 (value) | 1 (seed) + Transform | 2 (noiseType, fractalMode) | Fractal: None |
| Noise (Fractal on) | `123:1813` | Noise | 2 (coords, phase) | 1 (value) | 4 (octaves, lacunarity, gain, seed) + Transform | 2 (noiseType, fractalMode) | Was FBM; that node is retired |
| Shape | `1037:11252` | Pattern | 1 (coords) | 2 (mask, distance) | 5 (size, points, inner, roundness, softness; by shape) + Transform | 1 (shape) | Shape: Star |
| Shape (Custom) | `1054:11500`, no file yet `1054:11396` | Pattern | 1 (coords) | 2 (mask, distance) | 2 (size, softness) + Transform | 1 (shape) | Shape: Custom; file name, Replace, Clear or an Upload SVG button |
| Warp | `123:1814` | Distort | 4 (source, coords, phase, field) | 3 (color, warped, warpedPhase) | 2 (strength, seed) + Transform | 3 (noiseType, depth, edge) | — |
| HSV to RGB | `123:1832` | Color | 3 (h, s, v) | 1 (rgb) | 0 | 0 | — |
| Hue / Saturation | `802:1951` | Color | 2 (color, field) | 1 (result) | 3 (shift, saturation, lightness) | 0 | — |
| Brightness/Contrast | `123:1823` | Color | 2 (color, field) | 1 (result) | 2 (brightness, contrast) | 1 (preserve alpha) | — |
| Color Ramp | `123:1824` | Color | 1 (value) | 1 (color) | 0 | 0 | ColorRampEditor |
| Stack | `987:2111` | Color | 1 per layer (`layer_<id>`, color; drawn by the layer list) | 1 (color) | 2 per layer (opacity, mask; drawn by the layer list) | 1 (Blend space, segmented) | StackLayerList (`portsRenderedByComponent`) |
| Dither | `123:1825` | Effect | 1 (color) | 1 (result) | 2 (pixelSize, dither) | 1 (shape) | — |
| Pixelate | `123:1827` | Effect | 2 (source, field) | 2 (color, uv) | 1 (pixelSize) | 0 | — |
| Reeded Glass | `518:93` | Effect | 2 (source, field) | 2 (color, coords) | 6 (rib width, ior, curvature, bow, frost, grain) + Transform | 2 (direction, rib type) | Rib Type: Straight |
| Displace | `1064:10931` | Distort | 3 (source, map, field) | 1 (color) | 2 (strength x, strength y) | 2 (map uses, edge) | — |
| Glitch | `1064:11026` | Effect | 2 (source, field) | 1 (color) | 6 (amount, block size, rgb split, scan lines, speed, seed) | 1 (edge) | — |
| Field | `1064:11181` | Field | 3 (source, position, falloff curve) | 1 (field) | 3 (size, inner offset, strength) | 3 (shape, x, y) | Shape: Circle; curve editor with handles and coordinates row |
| Curve | `1064:11317` | Field | 0 | 1 (curve) | 0 | 0 | Curve editor with handles and coordinates row |
| Output | `123:1828` | Output | 1 (color) | 0 | 0 | 0 | — |

## Representative Screenshots

### Noise Template
Full node card with: header "Noise", output (Value float), inputs (Coords vec2, Phase float), connectable params (Scale, Seed with sliders), regular param (Noise Type enum select).

### Color Ramp Template
Full node card with: header "Color Ramp", output (Color vec3), input (Value float), custom component (ColorRampEditor with preset menu, gradient bar with pins, one row for the selected stop or the whole gradient, interpolation buttons).

### Stack Template (`987:2111`, Templates page, Color section)
Full node card with: header "Stack", preview (shown only when a visible layer has content — none when empty or every layer is hidden), output (Color), then the **layer list** in place of input rows: a "Layers" header with `+`, one card per layer top-first (layer line with source handle, name, "← source", eye; blend-mode select, greyed on the bottom visible layer; opacity row with handle + slider; mask row with handle), or the "Add a layer" hole when empty. Below a divider: **Blend space** segmented control (sRGB | Linear), spanning the text column. Components: Stack Layer `982:5693`, Stack Empty `982:5702`, Stack Drop Slot `982:5703`, Segmented Control `983:5889`; placement board `983:5896` (column B), empty-state board `979:4841` (column B).

## Structure

Every template follows this internal structure:
1. **Node Header** instance (`111:488`) — 14px Semi Bold title, `surface/raised` bg, FILL width
2. **Content frame:** (bg-surface-elevated, p-3, gap-y-2)
   - Output LabeledHandles (position=right)
   - Input LabeledHandles (position=left)
   - Dynamic Input Controls (if `dynamicInputs` defined)
   - Connectable Param Rows (handle + slider)
   - Separator (if regular params follow)
   - Regular Params (FloatSlider, EnumSelect, ColorInput)
   - Custom Component (if `definition.component` exists)

**Nodes with `portsRenderedByComponent` (Stack):** the body component replaces the input
LabeledHandles, the dynamic-input `+`/`-` row and every connectable param row — it draws
those handles itself — and sits directly under the outputs. The generic regular-params
section (divider + rows) still follows it, so such a node's remaining params render at the
bottom exactly as on any other node.

## Variable Binding Status

All 23 templates audited:
- **Headers:** 23/23 use Node Header component instances (14px Semi Bold)
- **Colors:** 0 unbound — all fills, strokes, text colors bound to V2 variables
- **Layout:** 0 unbound — all padding, gap, radius bound to V2 variables
- **Port colors:** All handle strokes bound to Port Types collection
- **Float Sliders:** SombraSlider style — filled track with no visible thumb, indigo range fill

## Parity: ✅ All 24 templates match app source

Stack (node 46): template `987:2111` built from the Stack boards on the Components page.
