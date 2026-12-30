/**
 * Displace — push a picture's pixels around with a second picture (the map).
 *
 * Mid grey (0.5) leaves a pixel where it is. Brighter and darker push it in opposite
 * directions, by up to Strength X / Y at pure white and black. Strengths are
 * reference px, so the look does not change with canvas size, export size or dpr.
 *
 * ONE SOURCE: `build` is structured IR and `glsl()` lowers it, as Stack does.
 */

import type { GLSLContext, NodeDefinition } from '../types'
import type { IRContext, IRExpr, IRNodeOutput, IRStmt } from '../../compiler/ir/types'
import {
  binary, call, construct, declare, fragCoord, framebufferY, literal, swizzle, textureSample, variable,
} from '../../compiler/ir/types'
import { lowerNodeOutputToGLSL } from '../../compiler/ir/glsl-backend'
import { EDGE_OPTIONS, wrapUV } from '../shared/edge-wrap'
import { FIELD_INPUT } from '../field/field-input'

function build(ctx: Pick<IRContext, 'nodeId' | 'inputs' | 'outputs' | 'params' | 'textureSamplers'>): IRNodeOutput {
  const { inputs, outputs, params } = ctx
  const id = ctx.nodeId.replace(/-/g, '_')
  const sampler = ctx.textureSamplers?.source
  if (!sampler) {
    return {
      statements: [declare(outputs.color, 'vec4', variable(inputs.source))],
      uniforms: [], standardUniforms: new Set(),
    }
  }

  const f = (n: number) => literal('float', n)
  const map = `dsp_map_${id}`, push = `dsp_push_${id}`, uv = `dsp_uv_${id}`
  const luma = call('dot', [
    swizzle(variable(map), 'rgb', 'vec3'), literal('vec3', [0.2126, 0.7152, 0.0722]),
  ], 'float')
  const amount: IRExpr = params.mapMode === 'rg'
    ? swizzle(variable(map), 'rg', 'vec2')
    : construct('vec2', [luma])

  const statements: IRStmt[] = [
    declare(map, 'vec4', variable(inputs.map)),
    // −1..1 around mid grey, then reference px → device px. Written y-down, so a
    // positive Y strength means the same direction on both backends.
    declare(push, 'vec2', binary('*',
      binary('*', binary('-', amount, construct('vec2', [f(0.5)]), 'vec2'), f(2), 'vec2'),
      binary('*', construct('vec2', [variable(inputs.strengthX), variable(inputs.strengthY)]),
        variable('u_frame_scale'), 'vec2'), 'vec2')),
    // Minus: bright areas of the map move the picture right and down.
    declare(uv, 'vec2', binary('/',
      binary('-', fragCoord('native'), framebufferY(variable(push), 'yDown'), 'vec2'),
      variable('u_viewport'), 'vec2')),
    declare(outputs.color, 'vec4', textureSample(sampler, wrapUV(variable(uv), (params.edge as string) || 'clamp'))),
  ]
  return { statements, uniforms: [], standardUniforms: new Set(['u_viewport', 'u_frame_scale']) }
}

export const displaceNode: NodeDefinition = {
  type: 'displace',
  label: 'Displace',
  category: 'Distort',
  description: 'Push a picture around with a map: grey stays, bright and dark move',
  conditionalPreview: true,
  previewPorts: () => ['source'],

  inputs: [
    { id: 'source', label: 'Source', type: 'color', textureInput: true, default: [0, 0, 0] },
    { id: 'map', label: 'Map', type: 'color', default: [0.5, 0.5, 0.5] },
    FIELD_INPUT,
  ],
  outputs: [{ id: 'color', label: 'Color', type: 'color' }],

  params: [
    {
      id: 'mapMode', label: 'Map Uses', type: 'enum', default: 'luma',
      options: [
        { value: 'luma', label: 'Brightness' },
        { value: 'rg', label: 'Red = X, Green = Y' },
      ],
      updateMode: 'recompile',
    },
    { id: 'strengthX', fieldRest: 0, label: 'Strength X', type: 'float', default: 40, min: -200, max: 200, step: 1, connectable: true, updateMode: 'uniform' },
    { id: 'strengthY', fieldRest: 0, label: 'Strength Y', type: 'float', default: 40, min: -200, max: 200, step: 1, connectable: true, updateMode: 'uniform' },
    { id: 'edge', label: 'Edge', type: 'enum', default: 'clamp', options: EDGE_OPTIONS, updateMode: 'recompile' },
  ],

  ir: (ctx) => build(ctx),
  glsl: (ctx: GLSLContext) => {
    const out = build(ctx)
    for (const u of out.standardUniforms) ctx.uniforms.add(u)
    return lowerNodeOutputToGLSL(out).join('\n  ')
  },
}
