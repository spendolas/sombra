/**
 * Color Ramp node — Map a float value (0-1) to a color gradient via multi-stop ramp.
 *
 * The stops, their uniforms and the code that blends them are shared with
 * Gradient: ramp-stops.ts.
 */

import type { NodeDefinition, NodeParameter } from '../types'
import { lowerNodeOutputToGLSL } from '../../compiler/ir/glsl-backend'
import { STOPS_PARAM, rampStatements, stopParams } from './ramp-stops'

const STATIC_PARAMS: NodeParameter[] = [
  {
    id: 'interpolation', drawnByBody: true,
    label: 'Interpolation',
    type: 'enum',
    default: 'smooth',
    options: [
      { value: 'smooth', label: 'Smooth' },
      { value: 'linear', label: 'Linear' },
      { value: 'constant', label: 'Constant' },
    ],
    updateMode: 'recompile',
  },
  STOPS_PARAM,
]

export const colorRampNode: NodeDefinition = {
  type: 'color_ramp',
  label: 'Color Ramp',
  category: 'Color',
  description: 'Map a float value to a color gradient',

  inputs: [
    { id: 't', label: 'Value', type: 'float', default: 0.5 },
  ],

  outputs: [
    { id: 'color', label: 'Color', type: 'color' },
  ],

  params: STATIC_PARAMS,
  dynamicParams: (params) => [...STATIC_PARAMS, ...stopParams(params)],

  glsl: (ctx) => lowerNodeOutputToGLSL({
    statements: rampStatements(ctx.inputs, ctx.params, ctx.inputs.t, ctx.outputs.color, 'color_ramp'),
    uniforms: [],
    standardUniforms: new Set(),
  }).join('\n  '),

  ir: (ctx) => ({
    statements: rampStatements(ctx.inputs, ctx.params, ctx.inputs.t, ctx.outputs.color, 'color_ramp'),
    uniforms: [],
    standardUniforms: new Set<string>(),
  }),
}
