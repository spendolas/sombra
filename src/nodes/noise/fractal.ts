/**
 * The octave loop that turns one noise function into fractal noise — shared by
 * the Noise node and the retired FBM node, so both build the very same function.
 */

import type { GLSLContext } from '../types'
import { addFunction } from '../types'
import { resolveNoiseFn } from './noise-functions'
import { variable, call, declare, assign, binary, forLoop, literal, raw } from '../../compiler/ir/types'
import type { IRFunction, IRStmt } from '../../compiler/ir/types'

/** How octaves are added up. */
export const FRACTAL_MODE_OPTIONS = [
  { value: 'standard', label: 'Standard' },
  { value: 'turbulence', label: 'Turbulence' },
  { value: 'ridged', label: 'Ridged' },
]

/** Content-addressed name: nodes with the same mode and noise type share one function. */
export function fractalFnName(fractalMode: string, noiseType: string): string {
  return `fbm_${fractalMode}_${noiseType}`
}

/** Register the GLSL function `name(vec3 p, float oct, float lac, float g)`. Returns its name. */
export function registerFractal(ctx: GLSLContext, fractalMode: string, noiseType: string): string {
  const noiseFn = resolveNoiseFn(noiseType)
  const name = fractalFnName(fractalMode, noiseType)

  let loopBody: string
  if (fractalMode === 'turbulence') {
    loopBody = `      total += abs(${noiseFn}(p) * 2.0 - 1.0) * amp;`
  } else if (fractalMode === 'ridged') {
    loopBody = `      float n = 1.0 - abs(${noiseFn}(p) * 2.0 - 1.0);\n      total += n * n * amp;`
  } else {
    loopBody = `      total += ${noiseFn}(p) * amp;`
  }

  addFunction(ctx, name, `float ${name}(vec3 p, float oct, float lac, float g) {
  float total = 0.0;
  float amp = 0.5;
  float maxAmp = 0.0;
  for (int i = 0; i < 8; i++) {
      if (float(i) >= oct) break;
${loopBody}
      maxAmp += amp;
      p *= lac;
      amp *= g;
  }
  return total / maxAmp;
}`)
  return name
}

/** The IR twin of `registerFractal`. */
export function fractalIRFunction(fractalMode: string, noiseType: string): IRFunction {
  const noiseFn = resolveNoiseFn(noiseType)
  const name = fractalFnName(fractalMode, noiseType)

  // `noiseFn(p) * 2.0 - 1.0`, the signed sample the two non-standard modes fold.
  const f = (n: number) => literal('float', n)
  const signedSample = binary('-', binary('*', call(noiseFn, [variable('p')], 'float'), f(2.0), 'float'), f(1.0), 'float')

  // The per-octave accumulation, one statement list per fractal mode.
  let accumulate: IRStmt[]
  if (fractalMode === 'turbulence') {
    accumulate = [assign('total', binary('+', variable('total'),
      binary('*', call('abs', [signedSample], 'float'), variable('amp'), 'float'), 'float'))]
  } else if (fractalMode === 'ridged') {
    accumulate = [
      declare('n', 'float', binary('-', f(1.0), call('abs', [signedSample], 'float'), 'float')),
      assign('total', binary('+', variable('total'),
        binary('*', binary('*', variable('n'), variable('n'), 'float'), variable('amp'), 'float'), 'float')),
    ]
  } else {
    accumulate = [assign('total', binary('+', variable('total'),
      binary('*', call(noiseFn, [variable('p')], 'float'), variable('amp'), 'float'), 'float'))]
  }

  // `return total / maxAmp;` stays raw: the IR has no return statement, so every
  // IRFunction in the codebase ends this way.
  return {
    key: name,
    name,
    params: [
      { name: 'p', type: 'vec3' },
      { name: 'oct', type: 'float' },
      { name: 'lac', type: 'float' },
      { name: 'g', type: 'float' },
    ],
    returnType: 'float',
    body: [
      declare('total', 'float', f(0.0)),
      declare('amp', 'float', f(0.5)),
      declare('maxAmp', 'float', f(0.0)),
      forLoop('i', literal('int', 0), literal('int', 8), [
        ...accumulate,
        assign('maxAmp', binary('+', variable('maxAmp'), variable('amp'), 'float')),
        assign('p', binary('*', variable('p'), variable('lac'), 'vec3')),
        assign('amp', binary('*', variable('amp'), variable('g'), 'float')),
      ], variable('oct')),
      raw('return total / maxAmp;'),
    ],
  }
}
