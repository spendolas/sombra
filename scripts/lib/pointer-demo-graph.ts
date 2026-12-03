/**
 * The pointer + host-image demo scene, built node by node (reviewable as code, every wire
 * checked by the canvas's own isConnectionValid). Browser-safe: no node:* imports.
 *
 *   Mouse.position ──┐
 *                    ├─ lens warp ─► Image.coords        Image (host-supplied "source")
 *   UV Transform ────┘                                       │
 *                                                            ▼
 *                                            Pixelate ─► Dither ─► Fragment Output
 *
 * The lens pulls the sample point toward the cursor inside a radius, scaled by the Mouse's
 * `active` flag, so the picture bulges under the pointer and relaxes when it leaves.
 * Call initializeNodeLibrary() first.
 */
import { graphBuilder, type Graph } from './site-base-fixture'

export function buildPointerDemo(placeholderDataUrl: string, aspect = 1): Graph {
  const g = graphBuilder()
  const f = (id: string, col: number, row: number, params: Record<string, unknown> = {}, label?: string) =>
    g.add(id, 'float_constant', col, row, params, label)
  const arith = (id: string, col: number, row: number, operation: string, inputCount = 2) =>
    g.add(id, 'arithmetic', col, row, { operation, inputCount })

  g.add('mouse', 'mouse', 0, 0, {}, 'pointer')
  g.add('uv', 'uv_transform', 0, 1)
  g.add('split-m', 'split_vec2', 1, 0)
  g.add('split-uv', 'split_vec2', 1, 1)
  // d = uv - mouse
  arith('dx', 2, 0, 'subtract'); arith('dy', 2, 1, 'subtract')
  arith('dx2', 3, 0, 'multiply'); arith('dy2', 3, 1, 'multiply')
  arith('r2', 4, 0, 'add')
  // falloff = 1 - smoothstep(0, radius², r²)
  g.add('fall', 'smoothstep', 5, 0, { min: 0, max: 0.12 }, 'warp-radius')
  f('one', 5, 1, { value: 1 })
  arith('inv', 6, 0, 'subtract')
  f('strength', 6, 1, { value: 0.35 }, 'warp-strength')
  arith('k', 7, 0, 'multiply', 3)
  // sample = uv - d·k
  arith('ox', 8, 0, 'multiply'); arith('oy', 8, 1, 'multiply')
  arith('nx', 9, 0, 'subtract'); arith('ny', 9, 1, 'subtract')
  g.add('comb', 'combine_vec2', 10, 0)
  // host-supplied source (the placeholder is the picture shown until setImage)
  g.add('img', 'image', 11, 0, {
    imageData: placeholderDataUrl, imageName: 'placeholder.png', imageAspect: aspect,
    fitMode: 'cover', hostSupplied: true,
  }, 'source')
  g.add('pix', 'pixelate', 12, 0, { pixelSize: 10 })
  g.add('dith', 'dither', 13, 0, { pixelSize: 10, shape: 'square', dither: 0.6 })
  g.add('out', 'fragment_output', 14, 0, {})

  g.wire('mouse', 'position', 'split-m', 'vector')
  g.wire('uv', 'uv', 'split-uv', 'vector')
  g.wire('split-uv', 'x', 'dx', 'in_0'); g.wire('split-m', 'x', 'dx', 'in_1')
  g.wire('split-uv', 'y', 'dy', 'in_0'); g.wire('split-m', 'y', 'dy', 'in_1')
  g.wire('dx', 'result', 'dx2', 'in_0'); g.wire('dx', 'result', 'dx2', 'in_1')
  g.wire('dy', 'result', 'dy2', 'in_0'); g.wire('dy', 'result', 'dy2', 'in_1')
  g.wire('dx2', 'result', 'r2', 'in_0'); g.wire('dy2', 'result', 'r2', 'in_1')
  g.wire('r2', 'result', 'fall', 'x')
  g.wire('one', 'value', 'inv', 'in_0'); g.wire('fall', 'result', 'inv', 'in_1')
  g.wire('inv', 'result', 'k', 'in_0'); g.wire('strength', 'value', 'k', 'in_1'); g.wire('mouse', 'active', 'k', 'in_2')
  g.wire('dx', 'result', 'ox', 'in_0'); g.wire('k', 'result', 'ox', 'in_1')
  g.wire('dy', 'result', 'oy', 'in_0'); g.wire('k', 'result', 'oy', 'in_1')
  g.wire('split-uv', 'x', 'nx', 'in_0'); g.wire('ox', 'result', 'nx', 'in_1')
  g.wire('split-uv', 'y', 'ny', 'in_0'); g.wire('oy', 'result', 'ny', 'in_1')
  g.wire('nx', 'result', 'comb', 'x'); g.wire('ny', 'result', 'comb', 'y')
  g.wire('comb', 'vector', 'img', 'coords')
  g.wire('img', 'color', 'pix', 'source')
  g.wire('pix', 'color', 'dith', 'color')
  g.wire('dith', 'result', 'out', 'color')
  return { nodes: g.nodes, edges: g.edges }
}
