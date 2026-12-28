/**
 * Mouse node — the live pointer, as three outputs.
 *
 * The host page (or the editor) feeds it; nothing in the shader changes when the
 * pointer moves, so no recompile. Backed by three built-in uniforms:
 *   u_mouse        vec2   0–1 over the canvas, y DOWN (DOM order). Default (0.5, 0.5).
 *   u_mouse_vel    vec2   canvas-fractions per second.            Default (0, 0).
 *   u_mouse_active float  1 while the pointer is over the canvas / a touch is down.
 *
 * `position` is converted into the SAME space as the default Coords (auto_uv:
 * anchor-relative, reference-sized, y down), so `length(coords - position)` is a
 * distance in the scene's own units and stays put when the canvas is resized.
 */

import type { NodeDefinition } from '../types'
import { declare, variable, binary } from '../../compiler/ir/types'

const STD = ['u_mouse', 'u_mouse_vel', 'u_mouse_active', 'u_resolution', 'u_anchor', 'u_frame_scale', 'u_ref_size']

export const mouseNode: NodeDefinition = {
  type: 'mouse',
  label: 'Mouse',
  category: 'Input',
  description: 'Live pointer position, velocity and active flag (fed by the host page)',
  hidePreview: true,

  inputs: [],

  outputs: [
    { id: 'position', label: 'Position', type: 'vec2' },
    { id: 'velocity', label: 'Velocity', type: 'vec2' },
    { id: 'active', label: 'Active', type: 'float' },
  ],

  params: [],

  glsl: (ctx) => {
    const { outputs, uniforms } = ctx
    for (const u of STD) uniforms.add(u)
    return [
      `vec2 ${outputs.position} = (u_mouse * u_resolution - u_resolution * u_anchor) / (u_frame_scale * u_ref_size) + u_anchor;`,
      `vec2 ${outputs.velocity} = u_mouse_vel;`,
      `float ${outputs.active} = u_mouse_active;`,
    ].join('\n  ')
  },

  ir: (ctx) => {
    const v = variable
    const px = binary('*', v('u_mouse'), v('u_resolution'), 'vec2')
    const anchorPx = binary('*', v('u_resolution'), v('u_anchor'), 'vec2')
    const refPx = binary('*', v('u_frame_scale'), v('u_ref_size'), 'float')
    return {
      statements: [
        declare(ctx.outputs.position, 'vec2',
          binary('+', binary('/', binary('-', px, anchorPx, 'vec2'), refPx, 'vec2'), v('u_anchor'), 'vec2')),
        declare(ctx.outputs.velocity, 'vec2', v('u_mouse_vel')),
        declare(ctx.outputs.active, 'float', v('u_mouse_active')),
      ],
      uniforms: [],
      standardUniforms: new Set(STD),
    }
  },
}
