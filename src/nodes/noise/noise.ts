/**
 * Noise — simplex, value, worley or box, plain or fractal (octaves added up as
 * standard FBM, turbulence or ridged). Outputs: value (float, sampled).
 *
 * Fractal "None" is the default and adds nothing to the shader, so a graph saved
 * before the setting existed compiles to exactly what it did then. With Fractal on
 * it samples as the retired FBM node did, so an old FBM node converts to it without
 * a visible change (src/utils/convert-fbm.ts).
 */

import type { NodeDefinition, NodeParameter, SpatialConfig } from '../types'
import { getSpatialParams } from '../types'
import { NOISE_TYPE_OPTIONS, resolveNoiseFn, registerNoiseType, getIRNoiseFunctions } from './noise-functions'
import { FRACTAL_MODE_OPTIONS, fractalFnName, fractalIRFunction, registerFractal } from './fractal'
import { variable, call, declare, construct, raw, binary } from '../../compiler/ir/types'
import type { IRFunction } from '../../compiler/ir/types'

/** The chosen fractal mode; 'none' when a saved node predates the setting or holds an unknown one. */
const fractalOf = (params: Record<string, unknown>) =>
  FRACTAL_MODE_OPTIONS.find((o) => o.value === params.fractalMode)?.value ?? 'none'

const OCTAVE_PARAMS: NodeParameter[] = [
  // The loop has a compile-time bound (8) + a runtime early break, so octaves
  // rides as a uniform: changing it uploads, no recompile.
  { id: 'octaves', label: 'Octaves', type: 'float', default: 4, min: 1, max: 8, step: 1, connectable: true, updateMode: 'uniform', warnAbove: 6 },
  { id: 'lacunarity', label: 'Lacunarity', type: 'float', default: 2.0, min: 1.0, max: 4.0, step: 0.1, connectable: true, updateMode: 'uniform' },
  { id: 'gain', label: 'Gain', type: 'float', default: 0.5, min: 0, max: 1, step: 0.05, connectable: true, updateMode: 'uniform' },
]

export const noiseNode: NodeDefinition = {
  type: 'noise',
  label: 'Noise',
  category: 'Noise',
  description: 'Simplex, value, worley or box noise — plain, or fractal (FBM, turbulence, ridged) with octaves',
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
      id: 'noiseType', label: 'Type', type: 'enum', default: 'simplex',
      options: NOISE_TYPE_OPTIONS, updateMode: 'recompile',
    },
    {
      id: 'fractalMode', label: 'Fractal', type: 'enum', default: 'none',
      options: [{ value: 'none', label: 'None' }, ...FRACTAL_MODE_OPTIONS], updateMode: 'recompile',
    },
    { id: 'seed', label: 'Seed', type: 'float', default: 12345, min: 0, max: 99999, step: 1, connectable: true, updateMode: 'uniform' },
  ],
  // Real params only while Fractal is on: plain noise carries no unused uniforms
  // and publishes no dead embed knobs.
  dynamicParams: (params) => {
    const all = noiseNode.params ?? []
    if (fractalOf(params) === 'none') return all
    return all.flatMap((p) => (p.id === 'fractalMode' ? [p, ...OCTAVE_PARAMS] : [p]))
  },

  glsl: (ctx) => {
    const { inputs, outputs, params } = ctx
    const noiseType = (params.noiseType as string) || 'simplex'
    const noiseFn = resolveNoiseFn(noiseType)

    // Register GLSL functions for the selected noise type
    registerNoiseType(ctx, noiseType)

    const id = ctx.nodeId.replace(/-/g, '_')
    const seedOff = `n_soff_${id}`
    const sc = `n_sc_${id}`
    const seedLine = `vec2 ${seedOff} = fract(vec2(${inputs.seed}) * vec2(12.9898, 78.233)) * 1000.0;`
    const coordsLine = `vec2 ${sc} = ${inputs.coords} + ${seedOff};`

    const fractalMode = fractalOf(params)
    // Value and box noise use floor(p)/fract(p) — scale 4x to match simplex feature density.
    // Not with Fractal on: FBM never did, and its saved graphs must look the same here.
    const needsFreqNorm = fractalMode === 'none' && (noiseType === 'value' || noiseType === 'box')
    const coordExpr = needsFreqNorm
      ? `vec3(${sc}, ${inputs.phase}) * 4.0`
      : `vec3(${sc}, ${inputs.phase})`

    const sample = fractalMode === 'none'
      ? `${noiseFn}(${coordExpr})`
      : `${registerFractal(ctx, fractalMode, noiseType)}(${coordExpr}, ${inputs.octaves}, ${inputs.lacunarity}, ${inputs.gain})`

    return `${seedLine}\n  ${coordsLine}\n  float ${outputs.value} = ${sample};`
  },

  ir: (ctx) => {
    const noiseType = (ctx.params.noiseType as string) || 'simplex'
    const noiseFn = resolveNoiseFn(noiseType)
    const id = ctx.nodeId.replace(/-/g, '_')
    const seedOff = `n_soff_${id}`
    const sc = `n_sc_${id}`

    const functions: IRFunction[] = getIRNoiseFunctions(noiseType)

    // Seed offset preamble (shared pattern with FBM)
    const preamble = raw(
      `vec2 ${seedOff} = fract(vec2(${ctx.inputs.seed}) * vec2(12.9898, 78.233)) * 1000.0;\n` +
      `vec2 ${sc} = ${ctx.inputs.coords} + ${seedOff};`,
    )

    const fractalMode = fractalOf(ctx.params)
    // Same rule as glsl() above.
    const needsFreqNorm = fractalMode === 'none' && (noiseType === 'value' || noiseType === 'box')
    const coordExpr = needsFreqNorm
      ? binary('*',
          construct('vec3', [variable(sc), variable(ctx.inputs.phase)]),
          { kind: 'literal' as const, type: 'float' as const, value: 4.0 },
          'vec3',
        )
      : construct('vec3', [variable(sc), variable(ctx.inputs.phase)])

    if (fractalMode !== 'none') functions.push(fractalIRFunction(fractalMode, noiseType))
    const sample = fractalMode === 'none'
      ? call(noiseFn, [coordExpr], 'float')
      : call(fractalFnName(fractalMode, noiseType), [
          coordExpr, variable(ctx.inputs.octaves), variable(ctx.inputs.lacunarity), variable(ctx.inputs.gain),
        ], 'float')

    return {
      statements: [
        preamble,
        declare(ctx.outputs.value, 'float', sample),
      ],
      uniforms: [],
      standardUniforms: new Set<string>(),
      functions,
    }
  },
}
