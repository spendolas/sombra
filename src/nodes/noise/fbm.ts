/**
 * FBM — retired: the Noise node does this now (its Fractal setting).
 *
 * The type stays registered so graphs, links and clipboard text that hold it
 * still load, render the same pixels and publish the same embed knob keys. It is
 * `retired`, so it is not offered for new graphs.
 *
 * Not turned into a Noise node on load on purpose: Noise samples Value and Box
 * four times finer than this node does, and the knob keys come from the name.
 */

import type { NodeDefinition, SpatialConfig } from '../types'
import { getSpatialParams } from '../types'
import { NOISE_TYPE_OPTIONS, registerNoiseType, getIRNoiseFunctions } from './noise-functions'
import { FRACTAL_MODE_OPTIONS, fractalFnName, fractalIRFunction, registerFractal } from './fractal'
import { variable, call, declare, construct, raw } from '../../compiler/ir/types'
import type { IRFunction } from '../../compiler/ir/types'

export const fbmNode: NodeDefinition = {
  type: 'fbm',
  label: 'FBM',
  category: 'Noise',
  retired: true,
  description: 'Multi-octave fractal noise with selectable noise type and fractal mode',
  spatial: { transforms: ['scale', 'rotate', 'translate'] } satisfies SpatialConfig,

  inputs: [
    { id: 'coords', label: 'Coords', type: 'vec2', default: 'auto_uv' },
    { id: 'phase', label: 'Phase', type: 'float', default: 0.0 },
  ],

  outputs: [
    { id: 'value', label: 'Value', type: 'float' },
  ],

  params: [
    ...getSpatialParams({ transforms: ['scale', 'rotate', 'translate'] }),
    {
      id: 'noiseType', label: 'Noise Type', type: 'enum', default: 'simplex',
      options: NOISE_TYPE_OPTIONS, updateMode: 'recompile',
    },
    {
      id: 'fractalMode', label: 'Fractal Mode', type: 'enum', default: 'standard',
      options: FRACTAL_MODE_OPTIONS,
      updateMode: 'recompile',
    },
    // Loop has a compile-time bound (8) + runtime early break `if (float(i) >= oct)`,
    // so octaves rides as a uniform (`oct` arg) — changing it uploads, no recompile.
    { id: 'octaves', label: 'Octaves', type: 'float', default: 4, min: 1, max: 8, step: 1, connectable: true, updateMode: 'uniform', warnAbove: 6 },
    { id: 'lacunarity', label: 'Lacunarity', type: 'float', default: 2.0, min: 1.0, max: 4.0, step: 0.1, connectable: true, updateMode: 'uniform' },
    { id: 'gain', label: 'Gain', type: 'float', default: 0.5, min: 0, max: 1, step: 0.05, connectable: true, updateMode: 'uniform' },
    { id: 'seed', label: 'Seed', type: 'float', default: 12345, min: 0, max: 99999, step: 1, connectable: true, updateMode: 'uniform' },
  ],

  glsl: (ctx) => {
    const { inputs, outputs, params } = ctx
    const fractalMode = (params.fractalMode as string) || 'standard'
    const noiseType = (params.noiseType as string) || 'simplex'

    registerNoiseType(ctx, noiseType)
    const sanitizedId = ctx.nodeId.replace(/-/g, '_')
    const fbmKey = registerFractal(ctx, fractalMode, noiseType)

    const seedOff = `fbm_soff_${sanitizedId}`
    const sc = `fbm_sc_${sanitizedId}`
    return `vec2 ${seedOff} = fract(vec2(${inputs.seed}) * vec2(12.9898, 78.233)) * 1000.0;\n  vec2 ${sc} = ${inputs.coords} + ${seedOff};\n  float ${outputs.value} = ${fbmKey}(vec3(${sc}, ${inputs.phase}), ${inputs.octaves}, ${inputs.lacunarity}, ${inputs.gain});`
  },

  ir: (ctx) => {
    const fractalMode = (ctx.params.fractalMode as string) || 'standard'
    const noiseType = (ctx.params.noiseType as string) || 'simplex'
    const sanitizedId = ctx.nodeId.replace(/-/g, '_')
    const fbmKey = fractalFnName(fractalMode, noiseType)
    const seedOff = `fbm_soff_${sanitizedId}`
    const sc = `fbm_sc_${sanitizedId}`

    // Noise dependency functions + the octave loop itself
    const functions: IRFunction[] = [...getIRNoiseFunctions(noiseType), fractalIRFunction(fractalMode, noiseType)]

    return {
      statements: [
        // Seed offset preamble
        raw(
          `vec2 ${seedOff} = fract(vec2(${ctx.inputs.seed}) * vec2(12.9898, 78.233)) * 1000.0;\n` +
          `vec2 ${sc} = ${ctx.inputs.coords} + ${seedOff};`,
        ),
        // Call FBM function
        declare(ctx.outputs.value, 'float',
          call(fbmKey, [
            construct('vec3', [variable(sc), variable(ctx.inputs.phase)]),
            variable(ctx.inputs.octaves),
            variable(ctx.inputs.lacunarity),
            variable(ctx.inputs.gain),
          ], 'float'),
        ),
      ],
      uniforms: [],
      standardUniforms: new Set<string>(),
      functions,
    }
  },
}
