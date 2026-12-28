/**
 * Pixel Grid - Post-processing node: quantization + Bayer 8x8 dithering + shape SDF
 * Pixelates input color with circle/diamond/triangle/square shape masking and ordered dithering.
 * Wire a noise value into `threshold` for binary per-cell on/off (spectra look).
 */

import type { NodeDefinition } from '../types'
import { addFunction } from '../types'
import type { IRContext, IRFunction, IRNodeOutput } from '../../compiler/ir/types'
import { variable, call, declare, raw, binary, literal, construct, swizzle, textureSample, fragCoord, nativeToYDown } from '../../compiler/ir/types'

/** Register shared 8x8 Bayer dithering function (recursive quadrant split) */
function registerBayer(ctx: import('../types').GLSLContext) {
  addFunction(ctx, 'bayer8x8', `float bayer8x8(vec2 coord) {
  ivec2 p = ivec2(mod(coord, 8.0));
  int b = 0;
  for (int i = 0; i < 3; i++) {
    int bit = 2 - i;
    int qx = (p.x >> bit) & 1;
    int qy = (p.y >> bit) & 1;
    b += (2 * qx + 3 * qy - 4 * qx * qy) * (1 << (2 * i));
  }
  return float(b) / 63.0;
}`)
}

/**
 * Shape bodies valid in GLSL and, through the mechanical translation, WGSL: one text
 * for both paths. All are mirror-symmetric, so they look the same whichever way the
 * backend's framebuffer Y runs. Distances are in cell units (a cell is 1 wide).
 */
const SHARED_SHAPES: Record<string, string> = {
  hexagon: `vec2 q = abs(p);
  return max(q.x * 0.866025 + q.y * 0.5, q.y) - 0.42;`,
  plus: `vec2 q = abs(p);
  return max(max(q.x, q.y) - 0.45, min(q.x, q.y) - 0.16);`,
  ring: `return abs(length(p) - 0.32) - 0.11;`,
}

/** Register shape SDF functions (keyed by shape name for multi-instance safety) */
function registerShapeSDF(ctx: import('../types').GLSLContext, shape: string): string {
  if (SHARED_SHAPES[shape]) {
    addFunction(ctx, `sdf_${shape}`, `float sdf_${shape}(vec2 p) {\n  ${SHARED_SHAPES[shape]}\n}`)
    return `sdf_${shape}`
  }
  if (shape === 'diamond') {
    addFunction(ctx, 'sdf_diamond', `float sdf_diamond(vec2 p) {
  return (abs(p.x) + abs(p.y)) - 0.63;
}`)
    return 'sdf_diamond'
  }
  if (shape === 'triangle') {
    addFunction(ctx, 'sdf_triangle', `float sdf_triangle(vec2 p) {
  p.y = -p.y + 0.05;
  float k = 1.732050808;
  p.x = abs(p.x) - 0.45;
  p.y = p.y + 0.45 / k;
  if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) / 2.0;
  p.x -= clamp(p.x, -0.9, 0.0);
  return -length(p) * sign(p.y);
}`)
    return 'sdf_triangle'
  }
  // Default: circle
  addFunction(ctx, 'sdf_circle', `float sdf_circle(vec2 p) {
  return length(p) - 0.45;
}`)
  return 'sdf_circle'
}

export const ditherNode: NodeDefinition = {
  type: 'dither',
  label: 'Dither',
  category: 'Effect',
  description: 'Cell grid: per-cell or per-pixel colour + shape mask + ordered (Bayer) dithering',

  inputs: [
    // textureInput: when wired + colorSource='cell', upstream renders to an FBO
    // so we can resample it at cell centres. Unwired → default literal.
    { id: 'color', label: 'Color', type: 'color', default: [0.5, 0.5, 0.5], textureInput: true },
  ],

  outputs: [
    { id: 'result', label: 'Result', type: 'color' },
  ],

  // Cell blocks stay crisp when sampled at cell centres.
  textureFilter: 'nearest',

  params: [
    {
      id: 'pixelSize',
      label: 'Pixel Size',
      type: 'float',
      default: 8,
      min: 2,
      max: 32,
      step: 1,
      connectable: true,
      updateMode: 'uniform',
    },
    {
      id: 'colorSource',
      label: 'Color Source',
      type: 'enum',
      // 'cell': resample upstream at each cell centre → flat per-cell colour
      //   (true pixelation). 'live': this fragment's own colour → screen-space
      //   mask over the untouched upstream.
      default: 'cell',
      options: [
        { value: 'cell', label: 'Per-cell block' },
        { value: 'live', label: 'Per-pixel (mask)' },
      ],
      updateMode: 'recompile',
    },
    {
      id: 'shape',
      label: 'Shape',
      type: 'enum',
      default: 'circle',
      options: [
        { value: 'square', label: 'Square' },
        { value: 'circle', label: 'Circle' },
        { value: 'diamond', label: 'Diamond' },
        { value: 'triangle', label: 'Triangle' },
        { value: 'hexagon', label: 'Hexagon' },
        { value: 'plus', label: 'Plus' },
        { value: 'ring', label: 'Ring' },
      ],
      updateMode: 'recompile',
    },
    {
      id: 'threshold',
      label: 'Threshold',
      type: 'float',
      default: 1.0,
      min: 0,
      max: 1,
      step: 0.01,
      connectable: true,
      updateMode: 'uniform',
    },
    {
      id: 'dither',
      label: 'Dither',
      type: 'float',
      default: 0.5,
      min: 0,
      max: 1,
      step: 0.01,
      connectable: true,
      // Every SDF shape dithers its edge; only Square (no SDF) ignores this.
      // verify:dither-visibility pins this list to the shapes the shader reads it for.
      showWhen: { shape: ['circle', 'diamond', 'triangle', 'hexagon', 'plus', 'ring'] },
      updateMode: 'uniform',
    },
  ],

  glsl: (ctx) => {
    const { inputs, outputs, params } = ctx
    const shape = (params.shape as string) || 'circle'
    const isSquare = shape === 'square'

    // Register shared GLSL functions
    registerBayer(ctx)
    if (!isSquare) {
      registerShapeSDF(ctx, shape)
    }
    const sdfFn = isSquare ? null : registerShapeSDF(ctx, shape)

    // Unique intermediate variable names
    const id = ctx.nodeId.replace(/-/g, '_')
    const px = `pg_px_${id}`
    const cell = `pg_cell_${id}`
    const size = `pg_size_${id}`
    const bv = `pg_bv_${id}`
    const mask = `pg_m_${id}`

    const lines: string[] = []
    ctx.uniforms.add('u_resolution')
    ctx.uniforms.add('u_anchor')
    ctx.uniforms.add('u_frame_scale')
    // Pixel coordinates from the anchor (stable on resize), y-down like the anchor, so the
    // dither order and the shapes are the same way up on both backends.
    lines.push(`vec2 ${px} = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y) - u_resolution * u_anchor;`)
    // Cell index (which big pixel)
    // Pixel Size is authored in reference px; without the u_frame_scale scale a
    // cell is u_frame_scale times smaller on a hi-DPI display, unlike every other
    // spatial node. Quantised once and reused at EVERY site — scaling the cell
    // floor but not the fract() below would make the shape walk across its cell.
    lines.push(`float ${size} = max(1.0, floor(${inputs.pixelSize} * u_frame_scale + 0.5));`)
    lines.push(`vec2 ${cell} = floor(${px} / ${size});`)
    // Bayer threshold at cell index
    lines.push(`float ${bv} = bayer8x8(${cell});`)

    if (isSquare) {
      // Binary threshold: cell is fully on or fully off
      lines.push(`float ${mask} = step(${bv}, ${inputs.threshold});`)
    } else {
      // SDF shape + binary threshold + dither edge
      const cf = `pg_cf_${id}`
      const dist = `pg_d_${id}`
      const sm = `pg_sm_${id}`
      lines.push(`vec2 ${cf} = fract(${px} / ${size}) - 0.5;`)
      lines.push(`float ${dist} = ${sdfFn}(${cf});`)
      lines.push(`float ${sm} = step(${dist} - ${inputs.dither} * (${bv} - 0.5) * 0.5, 0.0);`)
      lines.push(`float ${mask} = ${sm} * step(${bv}, ${inputs.threshold});`)
    }

    // Colour source: 'cell' resamples the upstream FBO at each cell's centre
    // (flat per-cell block = true pixelation); 'live' uses this fragment's own
    // colour (screen-space mask). Unwired → default literal.
    const colorSource = (params.colorSource as string) || 'cell'
    const colVar = `pg_col_${id}`
    const samplerName = ctx.textureSamplers?.color
    if (samplerName) {
      ctx.uniforms.add('u_viewport')
      const suv = `pg_suv_${id}`
      if (colorSource === 'live') {
        lines.push(`vec2 ${suv} = gl_FragCoord.xy / u_viewport;`)
      } else {
        // The source is stored in GLSL's own bottom-up order: flip the y-down cell centre.
        lines.push(`vec2 ${suv} = (${cell} + 0.5) * ${size} + u_resolution * u_anchor;`)
        lines.push(`${suv} = vec2(${suv}.x, u_resolution.y - ${suv}.y) / u_viewport;`)
      }
      lines.push(`vec4 ${colVar} = texture(${samplerName}, ${suv});`)
    } else {
      lines.push(`vec4 ${colVar} = ${inputs.color};`)
    }

    // Output: mask darkens RGB only; alpha always passes through untouched.
    // Rule: mask/effect primitives never feed a composite into the alpha channel
    // (no invented alpha) — masked-out cells are opaque black, not transparent.
    lines.push(`vec4 ${outputs.result} = vec4(${colVar}.rgb * ${mask}, ${colVar}.a);`)

    return lines.join('\n  ')
  },

  ir: (ctx: IRContext): IRNodeOutput => {
    const shape = (ctx.params.shape as string) || 'circle'
    const isSquare = shape === 'square'
    const id = ctx.nodeId.replace(/-/g, '_')

    // --- Shared GLSL functions as IRFunction objects ---
    const functions: IRFunction[] = []

    // Bayer 8x8 dithering function
    const bayerFn: IRFunction = {
      key: 'bayer8x8',
      name: 'bayer8x8',
      params: [{ name: 'coord', type: 'vec2' }],
      returnType: 'float',
      // One-arg. Two GLSL choices make the single arm valid in both languages, so
      // mechanical translation produces the WGSL:
      //   - mod() inlined as `coord - 8*floor(coord/8)`. The mechanical mod->sombra_mod
      //     rewrite would need the vec2 helper variant, which the assembler only injects
      //     for `sombra_mod(vec2f(...))`-shaped calls, not `sombra_mod(coord, ...)`.
      //   - shift counts written `uint(...)`. GLSL accepts `int >> uint`, and WGSL REQUIRES
      //     a u32 RHS — so `uint(bit)` translates to the `u32(bit)` WGSL demands.
      body: [raw(
        `ivec2 p = ivec2(coord - vec2(8.0) * floor(coord / vec2(8.0)));
  int b = 0;
  for (int i = 0; i < 3; i++) {
    int bit = 2 - i;
    int qx = (p.x >> uint(bit)) & 1;
    int qy = (p.y >> uint(bit)) & 1;
    b += (2 * qx + 3 * qy - 4 * qx * qy) * (1 << uint(2 * i));
  }
  return float(b) / 63.0;`,
      )],
    }
    functions.push(bayerFn)

    // Shape SDF functions (only for non-square shapes)
    let sdfFnName: string | null = null
    if (!isSquare) {
      if (SHARED_SHAPES[shape]) {
        sdfFnName = `sdf_${shape}`
        functions.push({
          key: sdfFnName,
          name: sdfFnName,
          params: [{ name: 'p', type: 'vec2' }],
          returnType: 'float',
          body: [raw(SHARED_SHAPES[shape])],
        })
      } else if (shape === 'diamond') {
        sdfFnName = 'sdf_diamond'
        functions.push({
          key: 'sdf_diamond',
          name: 'sdf_diamond',
          params: [{ name: 'p', type: 'vec2' }],
          returnType: 'float',
          body: [raw(`return (abs(p.x) + abs(p.y)) - 0.63;`)],
        })
      } else if (shape === 'triangle') {
        sdfFnName = 'sdf_triangle'
        functions.push({
          key: 'sdf_triangle',
          name: 'sdf_triangle',
          params: [{ name: 'p', type: 'vec2' }],
          returnType: 'float',
          body: [raw(`p.y = -p.y + 0.05;
  float k = 1.732050808;
  p.x = abs(p.x) - 0.45;
  p.y = p.y + 0.45 / k;
  if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) / 2.0;
  p.x -= clamp(p.x, -0.9, 0.0);
  return -length(p) * sign(p.y);`)],
        })
      } else {
        // Default: circle
        sdfFnName = 'sdf_circle'
        functions.push({
          key: 'sdf_circle',
          name: 'sdf_circle',
          params: [{ name: 'p', type: 'vec2' }],
          returnType: 'float',
          body: [raw(`return length(p) - 0.45;`)],
        })
      }
    }

    // --- Main computation as IR statements ---
    const px = `pg_px_${id}`
    const cell = `pg_cell_${id}`
    const size = `pg_size_${id}`
    const bv = `pg_bv_${id}`
    const mask = `pg_m_${id}`

    const stmts = [
      // Pixel coordinates from the anchor, y-down on both backends. See glsl().
      declare(px, 'vec2',
        binary('-', fragCoord('yDown'), binary('*', variable('u_resolution'), variable('u_anchor'), 'vec2'), 'vec2'),
      ),
      // See the glsl() note: reference px -> device px, quantised, shared by the
      // cell grid, the in-cell fract and the cell-centre resample.
      raw(
        `float ${size} = max(1.0, floor(${ctx.inputs.pixelSize} * u_frame_scale + 0.5));`,
      ),
      // Cell index (which big pixel)
      declare(cell, 'vec2',
        call('floor', [
          binary('/', variable(px), variable(size), 'vec2'),
        ], 'vec2'),
      ),
      // Bayer threshold at cell index
      declare(bv, 'float', call('bayer8x8', [variable(cell)], 'float')),
    ]

    if (isSquare) {
      // Binary threshold: cell is fully on or fully off
      stmts.push(
        declare(mask, 'float',
          call('step', [variable(bv), variable(ctx.inputs.threshold)], 'float'),
        ),
      )
    } else {
      // SDF shape + binary threshold + dither edge
      const cf = `pg_cf_${id}`
      const dist = `pg_d_${id}`
      const sm = `pg_sm_${id}`

      stmts.push(
        // Fractional position within cell, centered
        declare(cf, 'vec2',
          binary('-',
            call('fract', [
              binary('/', variable(px), variable(size), 'vec2'),
            ], 'vec2'),
            literal('float', 0.5),
            'vec2',
          ),
        ),
        // SDF distance
        declare(dist, 'float', call(sdfFnName!, [variable(cf)], 'float')),
        // Smooth mask with dither
        declare(sm, 'float',
          call('step', [
            binary('-',
              variable(dist),
              binary('*',
                binary('*',
                  variable(ctx.inputs.dither),
                  binary('-', variable(bv), literal('float', 0.5), 'float'),
                  'float',
                ),
                literal('float', 0.5),
                'float',
              ),
              'float',
            ),
            literal('float', 0.0),
          ], 'float'),
        ),
        // Combined mask: shape * threshold
        declare(mask, 'float',
          binary('*',
            variable(sm),
            call('step', [variable(bv), variable(ctx.inputs.threshold)], 'float'),
            'float',
          ),
        ),
      )
    }

    // Colour source (mirrors GLSL): 'cell' resamples the upstream FBO at each
    // cell's centre (flat per-cell block = true pixelation); 'live' uses this
    // fragment's own colour. Unwired → default literal.
    const colorSource = (ctx.params.colorSource as string) || 'cell'
    const colVar = `pg_col_${id}`
    const samplerName = ctx.textureSamplers?.color
    const standardUniforms = new Set(['u_resolution', 'u_anchor', 'u_frame_scale'])
    if (samplerName) {
      standardUniforms.add('u_viewport')
      const suv = `pg_suv_${id}`
      if (colorSource === 'live') {
        stmts.push(declare(suv, 'vec2',
          binary('/', fragCoord('native'), variable('u_viewport'), 'vec2')))
      } else {
        stmts.push(declare(suv, 'vec2',
          binary('/',
            nativeToYDown(binary('+',
              binary('*',
                binary('+', variable(cell), literal('vec2', [0.5, 0.5]), 'vec2'),
                construct('vec2', [variable(size)]),
                'vec2',
              ),
              binary('*', variable('u_resolution'), variable('u_anchor'), 'vec2'),
              'vec2',
            )),
            variable('u_viewport'),
            'vec2',
          )))
      }
      stmts.push(declare(colVar, 'vec4', textureSample(samplerName, variable(suv))))
    } else {
      stmts.push(declare(colVar, 'vec4', variable(ctx.inputs.color)))
    }

    // Output: mask darkens RGB only; alpha always passes through untouched.
    // Rule: mask/effect primitives never feed a composite into the alpha channel
    // (no invented alpha) — masked-out cells are opaque black, not transparent. Mirrors GLSL.
    stmts.push(
      declare(ctx.outputs.result, 'vec4',
        construct('vec4', [
          binary('*', swizzle(variable(colVar), 'rgb', 'vec3'), variable(mask), 'vec3'),
          swizzle(variable(colVar), 'a', 'float'),
        ]),
      ),
    )

    return {
      statements: stmts,
      uniforms: [],
      standardUniforms,
      functions,
    }
  },
}
