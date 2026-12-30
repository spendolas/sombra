/**
 * Glitch — broken-signal look: rows and blocks jump sideways, the colour channels
 * drift apart, and scan lines darken the picture.
 *
 * The pattern holds still between steps and redraws Speed times a second, driven by
 * u_time alone, so an export repeats exactly. Speed 0 freezes it. Sizes are reference
 * px measured from the Output anchor, so resizing the canvas reveals more of the same
 * pattern.
 *
 * ONE SOURCE: `build` is structured IR and `glsl()` lowers it, as Stack does.
 */

import type { GLSLContext, NodeDefinition } from '../types'
import { addFunction } from '../types'
import type { IRContext, IRExpr, IRFunction, IRNodeOutput, IRStmt } from '../../compiler/ir/types'
import {
  binary, call, construct, declare, fragCoord, framebufferY, literal, raw, swizzle, textureSample, variable,
} from '../../compiler/ir/types'
import { lowerFunctionToGLSL, lowerNodeOutputToGLSL } from '../../compiler/ir/glsl-backend'
import { EDGE_OPTIONS, wrapUV } from '../shared/edge-wrap'
import { FIELD_INPUT } from '../field/field-input'

/** Sideways jump at Amount 1, in reference px either way. */
const MAX_SHIFT = 120
/** Scan line pitch in reference px. */
const SCAN_PITCH = 4

/** Sine-free hash (Hoskins): the same on every GPU, unlike fract(sin(x)). */
const HASH: IRFunction = {
  key: 'glitch_hash',
  name: 'glitch_hash',
  params: [{ name: 'p', type: 'vec2' }],
  returnType: 'float',
  body: [raw(`vec3 q = fract(vec3(p.x, p.y, p.x) * 0.1031);
  float d = dot(q, vec3(q.y, q.z, q.x) + vec3(33.33));
  q = q + vec3(d);
  return fract((q.x + q.y) * q.z);`)],
}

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

  const n = (s: string) => `glt_${s}_${id}`
  const f = (x: number) => literal('float', x)
  const v = (name: string) => variable(name)
  const mul = (a: IRExpr, b: IRExpr) => binary('*', a, b, 'float')
  const add = (a: IRExpr, b: IRExpr) => binary('+', a, b, 'float')
  const sub = (a: IRExpr, b: IRExpr) => binary('-', a, b, 'float')
  const v2 = (a: IRExpr, b: IRExpr) => construct('vec2', [a, b])
  const hash = (a: IRExpr, b: IRExpr) => call('glitch_hash', [v2(a, b)], 'float')
  /** 1 when this row or block is glitching: a random draw against a chance. */
  const hit = (draw: IRExpr, chance: IRExpr) => call('step', [sub(f(1), chance), draw], 'float')
  const edge = (params.edge as string) || 'clamp'

  /** The source, sampled `dx` reference px to the side (y-down, so x only). */
  const tap = (dx: IRExpr) => textureSample(sampler, wrapUV(
    binary('/',
      binary('-', fragCoord('native'),
        framebufferY(v2(mul(dx, v('u_frame_scale')), f(0)), 'yDown'), 'vec2'),
      v('u_viewport'), 'vec2'), edge))

  const statements: IRStmt[] = [
    // Which redraw we are on. The seed offsets it, so two nodes differ.
    declare(n('t'), 'float', add(
      call('floor', [mul(v('u_time'), v(inputs.speed))], 'float'),
      mul(v(inputs.seed), f(7.31)))),
    // Reference px from the anchor, y-down on both backends.
    declare(n('p'), 'vec2', binary('/',
      binary('-', fragCoord('yDown'), binary('*', v('u_resolution'), v('u_anchor'), 'vec2'), 'vec2'),
      v('u_frame_scale'), 'vec2')),
    declare(n('size'), 'float', call('max', [v(inputs.blockSize), f(1)], 'float')),
    // Rows: thin full-width bands that jump sideways.
    declare(n('row'), 'float', call('floor', [binary('/', swizzle(v(n('p')), 'y', 'float'), v(n('size')), 'float')], 'float')),
    // Blocks: larger cells, rarer, that jump on top of their row.
    declare(n('cell'), 'vec2', call('floor', [binary('/', v(n('p')),
      binary('*', v(n('size')), literal('vec2', [5, 2.5]), 'vec2'), 'vec2')], 'vec2')),
    declare(n('cellKey'), 'float', add(
      mul(swizzle(v(n('cell')), 'x', 'float'), f(17)), mul(swizzle(v(n('cell')), 'y', 'float'), f(59)))),
    declare(n('jump'), 'float', add(
      mul(hit(hash(v(n('row')), v(n('t'))), mul(v(inputs.amount), f(0.5))),
        sub(hash(v(n('row')), add(v(n('t')), f(41.7))), f(0.5))),
      mul(hit(hash(v(n('cellKey')), add(v(n('t')), f(13.1))), mul(v(inputs.amount), f(0.25))),
        sub(hash(v(n('cellKey')), add(v(n('t')), f(87.3))), f(0.5))))),
    declare(n('shift'), 'float', mul(v(n('jump')), mul(v(inputs.amount), f(MAX_SHIFT * 2)))),
    // The split breathes between half and full on each redraw.
    declare(n('split'), 'float', mul(v(inputs.rgbSplit), add(f(0.5), mul(hash(f(3.7), v(n('t'))), f(0.5))))),
    declare(n('mid'), 'vec4', tap(v(n('shift')))),
    declare(n('red'), 'vec4', tap(add(v(n('shift')), v(n('split'))))),
    declare(n('blue'), 'vec4', tap(sub(v(n('shift')), v(n('split'))))),
    declare(n('scan'), 'float', sub(f(1), mul(v(inputs.scanLines),
      call('step', [f(0.5), call('fract', [binary('/', swizzle(v(n('p')), 'y', 'float'), f(SCAN_PITCH), 'float')], 'float')], 'float')))),
    // Alpha is the unsplit sample's own: never invented.
    declare(outputs.color, 'vec4', construct('vec4', [
      binary('*', construct('vec3', [
        swizzle(v(n('red')), 'r', 'float'), swizzle(v(n('mid')), 'g', 'float'), swizzle(v(n('blue')), 'b', 'float'),
      ]), v(n('scan')), 'vec3'),
      swizzle(v(n('mid')), 'a', 'float'),
    ])),
  ]
  return {
    statements,
    uniforms: [],
    standardUniforms: new Set(['u_time', 'u_resolution', 'u_anchor', 'u_frame_scale', 'u_viewport']),
    functions: [HASH],
  }
}

export const glitchNode: NodeDefinition = {
  type: 'glitch',
  label: 'Glitch',
  category: 'Effect',
  description: 'Broken-signal look: jumping rows and blocks, colour split and scan lines',
  conditionalPreview: true,
  previewPorts: () => ['source'],

  inputs: [
    { id: 'source', label: 'Source', type: 'color', textureInput: true, default: [0, 0, 0] },
    FIELD_INPUT,
  ],
  outputs: [{ id: 'color', label: 'Color', type: 'color' }],

  params: [
    { id: 'amount', fieldRest: 0, label: 'Amount', type: 'float', default: 0.5, min: 0, max: 1, step: 0.01, connectable: true, updateMode: 'uniform' },
    { id: 'blockSize', label: 'Block Size', type: 'float', default: 24, min: 2, max: 200, step: 1, connectable: true, updateMode: 'uniform' },
    { id: 'rgbSplit', fieldRest: 0, label: 'RGB Split', type: 'float', default: 8, min: 0, max: 60, step: 0.5, connectable: true, updateMode: 'uniform' },
    { id: 'scanLines', fieldRest: 0, label: 'Scan Lines', type: 'float', default: 0.2, min: 0, max: 1, step: 0.01, connectable: true, updateMode: 'uniform' },
    { id: 'speed', label: 'Speed', type: 'float', default: 8, min: 0, max: 30, step: 0.5, connectable: true, updateMode: 'uniform' },
    { id: 'seed', label: 'Seed', type: 'float', default: 1, min: 0, max: 100, step: 1, connectable: true, updateMode: 'uniform' },
    { id: 'edge', label: 'Edge', type: 'enum', default: 'clamp', options: EDGE_OPTIONS, updateMode: 'recompile' },
  ],

  ir: (ctx) => build(ctx),
  glsl: (ctx: GLSLContext) => {
    const out = build(ctx)
    for (const u of out.standardUniforms) ctx.uniforms.add(u)
    for (const fn of out.functions ?? []) addFunction(ctx, fn.key, lowerFunctionToGLSL(fn))
    return lowerNodeOutputToGLSL(out).join('\n  ')
  },
}
