/**
 * Tile — repeat UV coordinates with optional mirroring.
 * Outputs tiled coordinates in [0, 1] range per cell.
 */

import type { NodeDefinition } from '../types'
import type { IRContext, IRNodeOutput, IRStmt } from '../../compiler/ir/types'
import { variable, declare, construct, binary, literal, call, nativeUvToYDown, textureSample, raw } from '../../compiler/ir/types'

export const tileNode: NodeDefinition = {
  type: 'tile',
  label: 'Tile',
  category: 'Distort',
  description: 'Repeat coordinates with optional mirroring',

  inputs: [
    { id: 'source', label: 'Source', type: 'color', textureInput: true, default: [0, 0, 0] },
    { id: 'coords', label: 'Coords', type: 'vec2', default: 'auto_uv' },
  ],

  outputs: [
    { id: 'color', label: 'Color', type: 'color' },
    { id: 'uv', label: 'UV', type: 'vec2' },
  ],

  params: [
    {
      id: 'countX', label: 'Count X', type: 'float', default: 4,
      min: 1, max: 20, step: 1,
      connectable: true, updateMode: 'uniform',
    },
    {
      id: 'countY', label: 'Count Y', type: 'float', default: 4,
      min: 1, max: 20, step: 1,
      connectable: true, updateMode: 'uniform',
    },
    {
      id: 'mirror', label: 'Mirror', type: 'enum', default: 'none',
      options: [
        { value: 'none', label: 'None' },
        { value: 'x', label: 'X' },
        { value: 'y', label: 'Y' },
        { value: 'xy', label: 'XY' },
      ],
      updateMode: 'recompile',
    },
  ],

  glsl: (ctx) => {
    const { inputs, outputs, params } = ctx
    const mirror = (params.mirror as string) || 'none'
    const id = ctx.nodeId.replace(/-/g, '_')
    const mirrorX = mirror === 'x' || mirror === 'xy'
    const mirrorY = mirror === 'y' || mirror === 'xy'

    // Tiles are counted from the top, so `uv` is worked out from y-down coords
    // (ctx.coordsYDown in texture mode). The source is stored in GLSL's own bottom-up
    // order, so the finished position is flipped once, at the sample.
    const tileLines = (c: string, out: string): string[] => {
      if (!mirrorX && !mirrorY) {
        return [`vec2 ${out} = fract(${c} * vec2(${inputs.countX}, ${inputs.countY}));`]
      }
      const lines = [`vec2 tile_sc_${id} = ${c} * vec2(${inputs.countX}, ${inputs.countY});`]
      if (mirrorX) {
        lines.push(`float tile_mx_${id} = mod(tile_sc_${id}.x, 2.0);`)
        lines.push(`float tile_tx_${id} = tile_mx_${id} < 1.0 ? tile_mx_${id} : 2.0 - tile_mx_${id};`)
      } else {
        lines.push(`float tile_tx_${id} = fract(tile_sc_${id}.x);`)
      }
      if (mirrorY) {
        lines.push(`float tile_my_${id} = mod(tile_sc_${id}.y, 2.0);`)
        lines.push(`float tile_ty_${id} = tile_my_${id} < 1.0 ? tile_my_${id} : 2.0 - tile_my_${id};`)
      } else {
        lines.push(`float tile_ty_${id} = fract(tile_sc_${id}.y);`)
      }
      lines.push(`vec2 ${out} = vec2(tile_tx_${id}, tile_ty_${id});`)
      return lines
    }
    const lines = tileLines(ctx.coordsYDown ?? inputs.coords, outputs.uv)

    const samplerName = ctx.textureSamplers?.source
    if (samplerName) {
      // Full RGBA sample — alpha rides with the pixel (see rgba-node-audit.md).
      lines.push(`vec4 ${outputs.color} = texture(${samplerName}, vec2(${outputs.uv}.x, 1.0 - ${outputs.uv}.y));`)
    } else {
      lines.push(`vec4 ${outputs.color} = vec4(${outputs.uv}, 0.5, 1.0);`)
    }

    return lines.join('\n  ')
  },

  ir: (ctx: IRContext): IRNodeOutput => {
    const mirror = (ctx.params.mirror as string) || 'none'
    const id = ctx.nodeId.replace(/-/g, '_')
    const mirrorX = mirror === 'x' || mirror === 'xy'
    const mirrorY = mirror === 'y' || mirror === 'xy'
    const samplerName = ctx.textureSamplers?.source

    const stmts: IRStmt[] = []

    // Worked out y-down, flipped once at the sample. See glsl().
    const tileStmts = (c: string, out: string): IRStmt[] => {
      if (!mirrorX && !mirrorY) {
        // Simple fract tiling
        return [
          declare(out, 'vec2',
            call('fract', [
              binary('*',
                variable(c),
                construct('vec2', [variable(ctx.inputs.countX), variable(ctx.inputs.countY)]),
                'vec2',
              ),
            ], 'vec2'),
          ),
        ]
      }
      // Mirror tiling: scale, then mirror per-axis
      const sc = `tile_sc_${id}`
      const out2: IRStmt[] = [
        declare(sc, 'vec2',
          binary('*',
            variable(c),
            construct('vec2', [variable(ctx.inputs.countX), variable(ctx.inputs.countY)]),
            'vec2',
          ),
        ),
      ]
      if (mirrorX) {
        out2.push(
          raw(`float tile_mx_${id} = mod(${sc}.x, 2.0);`),
          raw(`float tile_tx_${id} = tile_mx_${id} < 1.0 ? tile_mx_${id} : 2.0 - tile_mx_${id};`),
        )
      } else {
        out2.push(raw(`float tile_tx_${id} = fract(${sc}.x);`))
      }
      if (mirrorY) {
        out2.push(
          raw(`float tile_my_${id} = mod(${sc}.y, 2.0);`),
          raw(`float tile_ty_${id} = tile_my_${id} < 1.0 ? tile_my_${id} : 2.0 - tile_my_${id};`),
        )
      } else {
        out2.push(raw(`float tile_ty_${id} = fract(${sc}.y);`))
      }
      out2.push(declare(out, 'vec2', construct('vec2', [variable(`tile_tx_${id}`), variable(`tile_ty_${id}`)])))
      return out2
    }
    stmts.push(...tileStmts(ctx.coordsYDown ?? ctx.inputs.coords, ctx.outputs.uv))

    // Color output — full RGBA sample, alpha rides with the pixel (see rgba-node-audit.md).
    if (samplerName) {
      stmts.push(
        declare(ctx.outputs.color, 'vec4',
          textureSample(samplerName, nativeUvToYDown(variable(ctx.outputs.uv))),
        ),
      )
    } else {
      stmts.push(
        declare(ctx.outputs.color, 'vec4',
          construct('vec4', [variable(ctx.outputs.uv), literal('float', 0.5), literal('float', 1.0)]),
        ),
      )
    }

    return {
      statements: stmts,
      uniforms: [],
      standardUniforms: new Set(),
    }
  },
}
