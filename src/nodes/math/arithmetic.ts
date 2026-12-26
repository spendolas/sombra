/**
 * Math node - unified add/subtract/multiply/divide over 2-16 values.
 *
 * Shown as "Math"; the type id stays `arithmetic`, which is what saved files and
 * share links store. Each value (A, B, …) is a connectable param: a slider that
 * can also be wired.
 */

import type { NodeDefinition, NodeParameter } from '../types'
import { variable, binary, declare, type IRExpr } from '../../compiler/ir/types'

const OPERATIONS = [
  { value: 'add', label: 'Add' },
  { value: 'subtract', label: 'Subtract' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'divide', label: 'Divide' },
]

const OP_SYMBOLS: Record<string, string> = {
  add: '+',
  subtract: '-',
  multiply: '*',
  divide: '/',
}

const OP_DEFAULTS: Record<string, number> = {
  add: 0.0,
  subtract: 0.0,
  multiply: 1.0,
  divide: 1.0,
}

/** Highest value count (A to P). The node's +/- row reads it from the param's `max`. */
const MAX_INPUTS = 16

const STATIC_PARAMS: NodeParameter[] = [
  {
    id: 'operation',
    label: 'Operation',
    type: 'enum',
    default: 'add',
    options: OPERATIONS,
    updateMode: 'recompile',
  },
  {
    id: 'inputCount',
    label: 'Input Count',
    type: 'float',
    default: 2,
    min: 2,
    max: MAX_INPUTS,
    step: 1,
    hidden: true,
    updateMode: 'recompile',
  },
]

function inputCount(params: Record<string, unknown>): number {
  return Math.floor(Math.max(2, Math.min(MAX_INPUTS, Number(params.inputCount) || 2)))
}

/**
 * One slider per value. Only ever dynamic, never in the static `params`: the
 * static list is written into nodes on create and on file open, and a stored 0
 * would turn an older file's Multiply with an open input into 0. Left unset, a
 * value follows the operation's neutral default (0 for +/−, 1 for ×/÷).
 */
function valueParams(params: Record<string, unknown>): NodeParameter[] {
  const op = (params.operation as string) || 'add'
  const defaultVal = OP_DEFAULTS[op] ?? 0.0
  return Array.from({ length: inputCount(params) }, (_, i) => ({
    id: `in_${i}`,
    label: String.fromCharCode(65 + i),
    type: 'float' as const,
    default: defaultVal,
    min: -10,
    max: 10,
    step: 0.01,
    connectable: true,
    updateMode: 'uniform' as const,
  }))
}

export const arithmeticNode: NodeDefinition = {
  type: 'arithmetic',
  label: 'Math',
  category: 'Math',
  description: 'Arithmetic: add, subtract, multiply, or divide 2-16 values',
  conditionalPreview: true,

  inputs: [],

  outputs: [
    { id: 'result', label: 'Result', type: 'float' },
  ],

  params: STATIC_PARAMS,
  dynamicParams: (params) => [...STATIC_PARAMS, ...valueParams(params)],

  // The values are the node's real inputs, so a wire into one is what makes a
  // preview meaningful (params do not count by default).
  previewPorts: (params) => valueParams(params).map((p) => p.id),

  glsl: (ctx) => {
    const { inputs, outputs, params } = ctx
    const op = (params.operation as string) || 'add'
    const count = inputCount(params)
    const symbol = OP_SYMBOLS[op] || '+'

    const parts: string[] = []
    for (let i = 0; i < count; i++) {
      parts.push(inputs[`in_${i}`])
    }

    return `float ${outputs.result} = ${parts.join(` ${symbol} `)};`
  },

  ir: (ctx) => {
    const op = (ctx.params.operation as string) || 'add'
    const count = inputCount(ctx.params)
    const IR_OP_SYMBOLS: Record<string, '+' | '-' | '*' | '/'> = {
      add: '+', subtract: '-', multiply: '*', divide: '/',
    }
    const symbol = IR_OP_SYMBOLS[op] || '+'

    // Build a left-associative chain: ((in_0 op in_1) op in_2) ...
    let expr: IRExpr = variable(ctx.inputs.in_0)
    for (let i = 1; i < count; i++) {
      expr = binary(symbol, expr, variable(ctx.inputs[`in_${i}`]), 'float')
    }

    return {
      statements: [declare(ctx.outputs.result, 'float', expr)],
      uniforms: [],
      standardUniforms: new Set(),
    }
  },
}
