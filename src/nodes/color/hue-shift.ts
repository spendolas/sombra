/**
 * Hue / Saturation — rotate a colour's hue around the grey axis, then adjust its
 * saturation and lightness. The type id stays `hue_shift`, which saved files store.
 *
 * Uses a Rodrigues rotation about (1,1,1)/√3 instead of an RGB→HSV→RGB round-trip:
 * cheaper (no branchy rgb2hsv), smooth with no hue-seam discontinuity, and
 * luma-stable (rotating about the grey axis preserves perceived brightness).
 * Per-pixel colour op → single-pass. Alpha passes through untouched.
 */

import type { GLSLContext, NodeDefinition } from '../types'
import { addFunction } from '../types'
import { FIELD_INPUT } from '../field/field-input'
import { variable, binary, call, declare, construct, literal, swizzle, raw } from '../../compiler/ir/types'
import type { IRContext, IRExpr, IRFunction, IRStmt } from '../../compiler/ir/types'
import { lowerNodeOutputToGLSL } from '../../compiler/ir/glsl-backend'

const HUE_SHIFT_GLSL = `vec3 hueShift(vec3 col, float a) {
  const vec3 k = vec3(0.57735026919);
  float c = cos(a);
  float s = sin(a);
  return col * c + cross(k, col) * s + k * dot(k, col) * (1.0 - c);
}`


/**
 * The one source both backends lower.
 *
 *   saturation  −100 → grey, 0 → unchanged, 100 → twice as far from grey
 *   lightness   −100 → black, 0 → unchanged, 100 → white
 *
 * At 0 both steps are the identity, so a graph saved with the old Hue Shift renders
 * the same. Values are left unclamped, as the hue rotation always has.
 */
function build(ctx: Pick<IRContext, 'nodeId' | 'inputs' | 'outputs'>): IRStmt[] {
  const id = ctx.nodeId.replace(/-/g, '_')
  const rot = `hs_rot_${id}`, sat = `hs_sat_${id}`, light = `hs_light_${id}`, rgb = `hs_rgb_${id}`
  const f = (n: number) => literal('float', n)
  const v3 = (e: IRExpr) => construct('vec3', [e])
  const color = variable(ctx.inputs.color)
  return [
    // radians() exists in GLSL + WGSL, so shift stays authored in degrees.
    declare(rot, 'vec3', call('hueShift', [
      swizzle(color, 'rgb', 'vec3'),
      call('radians', [variable(ctx.inputs.shift)], 'float'),
    ], 'vec3')),
    // The weights sum to 1, so mixing away from this grey keeps the brightness.
    declare(sat, 'vec3', call('mix', [
      v3(call('dot', [variable(rot), literal('vec3', [0.2126, 0.7152, 0.0722])], 'float')),
      variable(rot),
      v3(binary('+', f(1), binary('/', variable(ctx.inputs.saturation), f(100), 'float'), 'float')),
    ], 'vec3')),
    declare(light, 'float', binary('/', variable(ctx.inputs.lightness), f(100), 'float')),
    // Toward white above 0, toward black below it.
    declare(rgb, 'vec3', call('mix', [
      variable(sat),
      v3(call('step', [f(0), variable(light)], 'float')),
      v3(call('abs', [variable(light)], 'float')),
    ], 'vec3')),
    declare(ctx.outputs.result, 'vec4', construct('vec4', [variable(rgb), swizzle(color, 'a', 'float')])),
  ]
}

export const hueShiftNode: NodeDefinition = {
  type: 'hue_shift',
  label: 'Hue / Saturation',
  // Embed knobs keep the key they were published under.
  knobNodeName: 'Hue Shift',
  category: 'Color',
  description: 'Shift hue, saturation and lightness',

  inputs: [
    { id: 'color', label: 'Color', type: 'color', default: [0.5, 0.5, 0.5] },
    FIELD_INPUT,
  ],

  outputs: [
    { id: 'result', label: 'Result', type: 'color' },
  ],

  params: [
    {
      id: 'shift', fieldRest: 0, label: 'Shift', type: 'float', default: 0,
      min: -180, max: 180, step: 1, connectable: true, updateMode: 'uniform',
    },
    {
      id: 'saturation', fieldRest: 0, label: 'Saturation', type: 'float', default: 0,
      min: -100, max: 100, step: 1, connectable: true, updateMode: 'uniform',
    },
    {
      id: 'lightness', fieldRest: 0, label: 'Lightness', type: 'float', default: 0,
      min: -100, max: 100, step: 1, connectable: true, updateMode: 'uniform',
    },
  ],

  glsl: (ctx: GLSLContext) => {
    addFunction(ctx, 'hueShift', HUE_SHIFT_GLSL)
    return lowerNodeOutputToGLSL({ statements: build(ctx), uniforms: [], standardUniforms: new Set() }).join('\n  ')
  },

  ir: (ctx) => {
    const hueShiftFn: IRFunction = {
      key: 'hueShift',
      name: 'hueShift',
      params: [
        { name: 'col', type: 'vec3' },
        { name: 'a', type: 'float' },
      ],
      returnType: 'vec3',
      // `const vec3 k` translates mechanically to `const k: vec3f` — WGSL allows const
      // at function scope for a const-expression, so no hand-written WGSL arm is needed.
      body: [raw(
        `const vec3 k = vec3(0.57735026919);\n  float c = cos(a);\n  float s = sin(a);\n  return col * c + cross(k, col) * s + k * dot(k, col) * (1.0 - c);`,
      )],
    }
    return { statements: build(ctx), uniforms: [], standardUniforms: new Set<string>(), functions: [hueShiftFn] }
  },
}
