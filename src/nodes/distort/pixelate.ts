/**
 * Pixelate — Snap UV to pixel grid, sampling one color per cell block.
 */

import type { NodeDefinition } from '../types'
import { FIELD_INPUT, colorStrength } from '../field/field-input'
import { lowerStmtToGLSL } from '../../compiler/ir/glsl-backend'
import type { IRContext, IRExpr, IRNodeOutput, IRStmt } from '../../compiler/ir/types'
import { variable, declare, construct, binary, literal, call, textureSample, raw, fragCoord, nativeToYDown, assign, forLoop } from '../../compiler/ir/types'

/** Halvings from the largest block down to one device pixel (2^12 px is far past any block). */
const MAX_LEVELS = 12

/**
 * With a Field wired, a block splits in four, again and again, until it is about as big as the
 * Field asks for AT THE BLOCK'S OWN CENTRE. Reading the Field per pixel would tear the blocks.
 * Full strength keeps Pixel Size; zero ends at single pixels, i.e. the untouched picture.
 * Leaves the block's centre (px from the anchor, y down) in `pxl_fc_<id>`.
 */
function fieldCells(id: string, sampler: string): IRStmt[] {
  const v = variable, f = (n: number) => literal('float', n)
  const p = v(`pxl_centered_${id}`), size = v(`pxl_size_${id}`)
  const fs = `pxl_fs_${id}`, fc = `pxl_fc_${id}`, stop = `pxl_stop_${id}`, done = `pxl_done_${id}`
  const vec = (e: IRExpr) => construct('vec2', [e])
  return [
    declare(fs, 'float', size),
    declare(fc, 'vec2', p),
    declare(stop, 'float', f(99)),
    forLoop(`pxl_i_${id}`, literal('int', 0), literal('int', MAX_LEVELS), [
      assign(fc, call('mix', [
        binary('*', binary('+', call('floor', [binary('/', p, vec(v(fs)), 'vec2')], 'vec2'), literal('vec2', [0.5, 0.5]), 'vec2'), vec(v(fs)), 'vec2'),
        p,
        vec(call('step', [v(fs), f(1)], 'float')),
      ], 'vec2')),
      declare(`pxl_ft_${id}`, 'vec4', textureSample(sampler,
        binary('/', nativeToYDown(binary('+', v(fc), binary('*', v('u_resolution'), v('u_anchor'), 'vec2'), 'vec2')), v('u_viewport'), 'vec2'),
        'vec4', f(0))),
      declare(`pxl_fv_${id}`, 'float', colorStrength(v(`pxl_ft_${id}`))),
      declare(done, 'float', call('max', [
        call('step', [binary('*', v(fs), f(0.75), 'float'), binary('*', size, v(`pxl_fv_${id}`), 'float')], 'float'),
        call('step', [v(fs), f(1)], 'float'),
      ], 'float')),
      assign(stop, binary('*', f(99), binary('-', f(1), v(done), 'float'), 'float')),
      assign(fs, call('mix', [binary('*', v(fs), f(0.5), 'float'), v(fs), v(done)], 'float')),
    ], v(stop)),
  ]
}

export const pixelateNode: NodeDefinition = {
  type: 'pixelate',
  label: 'Pixelate',
  category: 'Effect',
  description: 'Reduce image to chunky pixel blocks',
  textureFilter: 'nearest',

  inputs: [
    { id: 'source', label: 'Source', type: 'color', textureInput: true, default: [0, 0, 0] },
    { ...FIELD_INPUT, textureInput: true },
    // NOTE: a 'coords' input existed here but was never read by either generator
    // (grid is computed from gl_FragCoord) — removed as a dead handle.
    // Old saves wiring it are cleaned up by importFromFile's stale-handle filter.
  ],

  outputs: [
    { id: 'color', label: 'Color', type: 'color' },
    { id: 'uv', label: 'UV', type: 'vec2' },
  ],

  params: [
    {
      id: 'pixelSize',
      label: 'Pixel Size',
      type: 'float',
      default: 8,
      min: 2,
      max: 100,
      step: 1,
      connectable: true,
      updateMode: 'uniform',
    },
  ],

  glsl: (ctx) => {
    const { inputs, outputs, uniforms } = ctx
    uniforms.add('u_viewport')
    uniforms.add('u_resolution')
    uniforms.add('u_frame_scale')
    uniforms.add('u_ref_size')
    uniforms.add('u_anchor')
    const id = ctx.nodeId.replace(/-/g, '_')

    const lines: string[] = []

    // Grid in pixel space, centered on canvas center
    lines.push(`vec2 pxl_centered_${id} = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y) - u_resolution * u_anchor;`)
    // Pixel Size is authored in reference px, so scale by u_frame_scale to get device px —
    // without it a block is u_frame_scale times smaller on a hi-DPI display, unlike every
    // other spatial node in the repo. Quantised and reused at BOTH sites so the
    // cell grid and the cell centre cannot disagree.
    lines.push(`float pxl_size_${id} = max(1.0, floor(${inputs.pixelSize} * u_frame_scale + 0.5));`)
    if (ctx.textureSamplers?.field) lines.push(...fieldCells(id, ctx.textureSamplers.field).map((s) => lowerStmtToGLSL(s, '')))
    lines.push(`vec2 pxl_cell_${id} = floor(pxl_centered_${id} / vec2(pxl_size_${id}));`)
    lines.push(`vec2 pxl_px_${id} = (pxl_cell_${id} + 0.5) * vec2(pxl_size_${id}) + u_resolution * u_anchor;`)
    if (ctx.textureSamplers?.field) lines.push(`pxl_px_${id} = pxl_fc_${id} + u_resolution * u_anchor;`)
    // Screen UV for FBO sampling. The grid is y-down, like the anchor it is pinned to; the
    // source is stored in GLSL's own bottom-up order, so flip the cell centre here only.
    lines.push(`vec2 pxl_screenUV_${id} = vec2(pxl_px_${id}.x, u_resolution.y - pxl_px_${id}.y) / u_viewport;`)
    // Frozen-ref UV for downstream nodes.
    lines.push(`vec2 ${outputs.uv} = (pxl_px_${id} - u_resolution * u_anchor) / (u_frame_scale * u_ref_size) + u_anchor;`)

    // Color output
    const samplerName = ctx.textureSamplers?.source
    if (samplerName) {
      // Full RGBA sample — alpha rides with the pixel (see rgba-node-audit.md).
      lines.push(`vec4 ${outputs.color} = texture(${samplerName}, pxl_screenUV_${id});`)
    } else {
      lines.push(`float pxl_ck_${id} = mod(pxl_cell_${id}.x + pxl_cell_${id}.y, 2.0);`)
      lines.push(`vec4 ${outputs.color} = vec4(mix(vec3(0.15), vec3(0.3), pxl_ck_${id}), 1.0);`)
    }

    return lines.join('\n  ')
  },

  ir: (ctx: IRContext): IRNodeOutput => {
    const id = ctx.nodeId.replace(/-/g, '_')
    const samplerName = ctx.textureSamplers?.source

    const standardUniforms = new Set<string>(['u_viewport'])

    const stmts: IRStmt[] = [
      // Grid in pixel space, centered on canvas center
      declare(`pxl_centered_${id}`, 'vec2',
        binary('-', fragCoord('yDown'), binary('*', variable('u_resolution'), variable('u_anchor'), 'vec2'), 'vec2'),
      ),
      // See the glsl() note: reference px -> device px, quantised, shared by the
      // cell grid and the cell centre.
      raw(
        `float pxl_size_${id} = max(1.0, floor(${ctx.inputs.pixelSize} * u_frame_scale + 0.5));`,
      ),
      ...(ctx.textureSamplers?.field ? fieldCells(id, ctx.textureSamplers.field) : []),
      declare(`pxl_cell_${id}`, 'vec2',
        call('floor', [
          binary('/', variable(`pxl_centered_${id}`), construct('vec2', [variable(`pxl_size_${id}`)]), 'vec2'),
        ], 'vec2'),
      ),
      // Pixel center in screen space (add center offset back)
      declare(`pxl_px_${id}`, 'vec2',
        binary('+',
          binary('*',
            binary('+', variable(`pxl_cell_${id}`), literal('vec2', [0.5, 0.5]), 'vec2'),
            construct('vec2', [variable(`pxl_size_${id}`)]),
            'vec2',
          ),
          binary('*', variable('u_resolution'), variable('u_anchor'), 'vec2'),
          'vec2',
        ),
      ),
      ...(ctx.textureSamplers?.field ? [assign(`pxl_px_${id}`, binary('+', variable(`pxl_fc_${id}`),
        binary('*', variable('u_resolution'), variable('u_anchor'), 'vec2'), 'vec2'))] : []),
      // Screen UV (0→1) for FBO texture sampling: y-down cell centre to native. See glsl().
      declare(`pxl_screenUV_${id}`, 'vec2',
        binary('/', nativeToYDown(variable(`pxl_px_${id}`)), variable('u_viewport'), 'vec2'),
      ),
      // Frozen-ref UV for downstream nodes (same formula as auto_uv).
      declare(ctx.outputs.uv, 'vec2',
        binary('+',
          binary('/',
            binary('-', variable(`pxl_px_${id}`), binary('*', variable('u_resolution'), variable('u_anchor'), 'vec2'), 'vec2'),
            binary('*', variable('u_frame_scale'), variable('u_ref_size'), 'float'),
            'vec2',
          ),
          variable('u_anchor'),
          'vec2',
        ),
      ),
    ]

    standardUniforms.add('u_resolution')
    standardUniforms.add('u_frame_scale')
    standardUniforms.add('u_ref_size')
    standardUniforms.add('u_anchor')

    if (samplerName) {
      // Texture mode: sample from FBO at quantized screen UV (not frozen-ref UV).
      // Full RGBA sample — alpha rides with the pixel (see rgba-node-audit.md).
      stmts.push(
        declare(ctx.outputs.color, 'vec4',
          textureSample(samplerName, variable(`pxl_screenUV_${id}`)),
        ),
      )
    } else {
      // No source: checkerboard fallback
      stmts.push(
        raw(`float pxl_ck_${id} = mod(pxl_cell_${id}.x + pxl_cell_${id}.y, 2.0);
  vec4 ${ctx.outputs.color} = vec4(mix(vec3(0.15), vec3(0.3), pxl_ck_${id}), 1.0);`),
      )
    }

    return {
      statements: stmts,
      uniforms: [],
      standardUniforms,
    }
  },
}
