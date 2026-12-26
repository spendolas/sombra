/**
 * Trig node - unified sin/cos/tan/abs with connectable frequency, amplitude and phase
 */

import type { NodeDefinition } from '../types'
import { variable, binary, call, declare, literal } from '../../compiler/ir/types'
import type { IRContext, IRStmt } from '../../compiler/ir/types'
import { lowerNodeOutputToGLSL } from '../../compiler/ir/glsl-backend'

const FUNCTIONS = [
  { value: 'sin', label: 'Sin' },
  { value: 'cos', label: 'Cos' },
  { value: 'tan', label: 'Tan' },
  { value: 'abs', label: 'Abs' },
]

const GLSL_FN: Record<string, string> = {
  sin: 'sin',
  cos: 'cos',
  tan: 'tan',
  abs: 'abs',
}

/** Radians per percent of phase: 100% is one full turn (one cycle of sin and cos). */
export const PHASE_RADIANS = (2 * Math.PI) / 100

/** The one source both backends lower: fn(value · frequency + phase) · amplitude. */
function build(ctx: Pick<IRContext, 'inputs' | 'outputs' | 'params'>): IRStmt[] {
  const func = (ctx.params.func as string) || 'sin'
  const fn = GLSL_FN[func] || 'sin'
  const scaled = binary('*', variable(ctx.inputs.value), variable(ctx.inputs.frequency), 'float')
  const arg = fn === 'abs' ? scaled : binary('+', scaled,
    binary('*', variable(ctx.inputs.phase), literal('float', PHASE_RADIANS), 'float'), 'float')
  return [
    declare(ctx.outputs.result, 'float',
      binary('*', call(fn, [arg], 'float'), variable(ctx.inputs.amplitude), 'float')),
  ]
}

export const trigNode: NodeDefinition = {
  type: 'trig',
  label: 'Trig',
  category: 'Math',
  description: 'Trigonometric and absolute value functions',
  conditionalPreview: true,

  inputs: [
    { id: 'value', label: 'Value', type: 'float', default: 0.0 },
  ],

  outputs: [
    { id: 'result', label: 'Result', type: 'float' },
  ],

  params: [
    {
      id: 'func',
      label: 'Function',
      type: 'enum',
      default: 'sin',
      options: FUNCTIONS,
      updateMode: 'recompile',
    },
    {
      id: 'frequency',
      label: 'Frequency',
      type: 'float',
      default: 1.0,
      min: 0.1,
      max: 30,
      step: 0.1,
      connectable: true,
      updateMode: 'uniform',
    },
    {
      id: 'amplitude',
      label: 'Amplitude',
      type: 'float',
      default: 1.0,
      min: 0,
      max: 2,
      step: 0.01,
      connectable: true,
      updateMode: 'uniform',
    },
    {
      // Percent of one full cycle. Abs has no cycle to shift along.
      id: 'phase',
      label: 'Phase %',
      type: 'float',
      default: 0,
      min: -100,
      max: 100,
      step: 1,
      connectable: true,
      showWhen: { func: ['sin', 'cos', 'tan'] },
      updateMode: 'uniform',
    },
  ],

  glsl: (ctx) =>
    lowerNodeOutputToGLSL({ statements: build(ctx), uniforms: [], standardUniforms: new Set() }).join('\n  '),

  ir: (ctx) => ({ statements: build(ctx), uniforms: [], standardUniforms: new Set() }),
}
