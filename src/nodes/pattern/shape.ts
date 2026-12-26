/**
 * Shape — one shape in the middle of the pattern space: circle, box, polygon,
 * star or ring. Outputs a mask (1 inside, 0 outside) and the signed distance to
 * the edge (negative inside), from which outlines and glows are made.
 *
 * Sizes are px in reference units (`u_ref_size`), like Gradient's Pinned points,
 * so a shape keeps its size in the composition at any resolution. Distance is in
 * coordinate units (1 = the reference size), so it feeds sliders and ramps directly.
 *
 * The centre is coords 0.5, the middle of the canvas and of every Tile cell.
 */

import type { NodeDefinition, SpatialConfig } from '../types'
import { getSpatialParams } from '../types'
import { variable, call, binary, literal, declare, swizzle, construct, ternary } from '../../compiler/ir/types'
import type { IRContext, IRExpr, IRStmt, IRType } from '../../compiler/ir/types'
import { lowerNodeOutputToGLSL } from '../../compiler/ir/glsl-backend'

const TRANSFORMS = { transforms: ['scale', 'rotate', 'translate'] } satisfies SpatialConfig

const SHAPES = ['circle', 'box', 'polygon', 'star', 'ring'] as const
type Shape = (typeof SHAPES)[number]

/** An unknown saved value draws a circle rather than broken shader text. */
function shapeOf(params: Record<string, unknown>): Shape {
  return SHAPES.find((s) => s === params.shape) ?? 'circle'
}

const f = (n: number) => literal('float', n)
const add = (a: IRExpr, b: IRExpr, t: IRType = 'float') => binary('+', a, b, t)
const sub = (a: IRExpr, b: IRExpr, t: IRType = 'float') => binary('-', a, b, t)
const mul = (a: IRExpr, b: IRExpr, t: IRType = 'float') => binary('*', a, b, t)
const div = (a: IRExpr, b: IRExpr, t: IRType = 'float') => binary('/', a, b, t)
const fn = (name: string, ...args: IRExpr[]) => call(name, args, 'float')
const x = (e: IRExpr) => swizzle(e, 'x', 'float')
const y = (e: IRExpr) => swizzle(e, 'y', 'float')
const vec2 = (a: IRExpr, b: IRExpr) => construct('vec2', [a, b])

function build(ctx: Pick<IRContext, 'nodeId' | 'inputs' | 'outputs' | 'params' | 'isPreview'>): IRStmt[] {
  const shape = shapeOf(ctx.params)
  const id = ctx.nodeId.replace(/-/g, '_')
  const input = (name: string) => variable(ctx.inputs[name])
  const statements: IRStmt[] = []
  /** Declare a local and hand back a reference to it. */
  const local = (name: string, type: IRType, value: IRExpr) => {
    const v = `shp_${name}_${id}`
    statements.push(declare(v, type, value))
    return variable(v)
  }

  // Outer half extent. A box has two; the others are round, so one.
  const half = shape === 'box'
    ? local('half', 'vec2', vec2(
        mul(fn('max', input('width'), f(0)), f(0.5)),
        mul(fn('max', input('height'), f(0)), f(0.5)),
      ))
    : undefined
  const radius = half ? undefined : local('radius', 'float', mul(fn('max', input('size'), f(0)), f(0.5)))

  // Position from the centre, in reference px. A node thumbnail covers only a few
  // px of the canvas, so there the shape is drawn fitted
  // instead, as Gradient does, and only Rotate shows. `v_uv` runs up on both backends.
  const middle = literal('vec2', [0.5, 0.5])
  const extent = half ? fn('max', x(half), y(half)) : radius!
  let p: IRExpr
  if (ctx.isPreview) {
    const v = local('v', 'vec2', mul(
      sub(vec2(x(variable('v_uv')), sub(f(1), y(variable('v_uv')))), middle, 'vec2'),
      mul(fn('max', extent, f(0.5)), f(2.5)), 'vec2'))
    const turn = local('turn', 'float', mul(input('srt_rotate'), f(Math.PI / 180)))
    const c = fn('cos', turn), s = fn('sin', turn)
    p = local('p', 'vec2', vec2(sub(mul(x(v), c), mul(y(v), s)), add(mul(x(v), s), mul(y(v), c))))
  } else {
    p = local('p', 'vec2', mul(sub(input('coords'), middle, 'vec2'), variable('u_ref_size'), 'vec2'))
  }

  let distance: IRExpr
  if (half) {
    // Rounded box: Roundness 1 rounds the short side completely (a pill).
    const r = local('r', 'float', mul(fn('min', x(half), y(half)), input('roundness')))
    const q = local('q', 'vec2', add(sub(call('abs', [p], 'vec2'), half, 'vec2'), vec2(r, r), 'vec2'))
    distance = sub(
      add(
        fn('length', call('max', [q, literal('vec2', [0, 0])], 'vec2')),
        fn('min', fn('max', x(q), y(q)), f(0)),
      ), r)
  } else if (shape === 'ring') {
    // Size is the outer edge. Whichever edge is nearer counts, so once Thickness
    // passes the middle the hole is gone and this is a plain disc.
    const len = local('len', 'float', fn('length', p))
    const hole = sub(radius!, fn('max', input('thickness'), f(0)))
    distance = fn('max', sub(len, radius!), sub(hole, len))
  } else if (shape === 'circle') {
    distance = sub(fn('length', p), radius!)
  } else {
    // A polygon is a star whose inner corners lie on the straight edge between two
    // tips. Both fold every sector onto one line: tip (s, 0) to inner corner.
    const count = shape === 'star' ? input('points') : input('sides')
    const step = local('step', 'float', div(f(Math.PI), fn('max', fn('floor', add(count, f(0.5))), f(3))))
    const inner = shape === 'star' ? fn('clamp', input('inner'), f(0.01), f(1)) : fn('cos', step)
    const corner = local('corner', 'vec2', mul(vec2(fn('cos', step), fn('sin', step)), local('inner', 'float', inner), 'vec2'))
    const edge = local('edge', 'vec2', sub(corner, literal('vec2', [1, 0]), 'vec2'))
    // Rounding shrinks the shape and grows it back by r, so straight edges stay put.
    const s = local('s', 'float', mul(radius!, sub(f(1), input('roundness'))))
    const r = local('r', 'float', div(mul(mul(radius!, input('roundness')), y(edge)), fn('length', edge)))
    // Angle from straight up, folded to 0 at a tip and `step` at an inner corner.
    const angle = local('angle', 'float', div(fn('atan', x(p), sub(f(0), y(p))), mul(step, f(2))))
    const fold = local('fold', 'float', mul(mul(fn('abs', sub(fn('fract', add(angle, f(0.5))), f(0.5))), step), f(2)))
    const q = local('q', 'vec2', sub(mul(vec2(fn('cos', fold), fn('sin', fold)), fn('length', p), 'vec2'), vec2(s, f(0)), 'vec2'))
    const e = local('e', 'vec2', mul(edge, s, 'vec2'))
    const h = local('h', 'float', fn('clamp', div(fn('dot', q, e), fn('max', fn('dot', e, e), f(0.000001))), f(0), f(1)))
    const side = ternary(
      binary('>', sub(mul(x(e), y(q)), mul(y(e), x(q))), f(0), 'bool'), f(-1), f(1), 'float')
    distance = sub(mul(fn('length', sub(q, mul(e, h, 'vec2'), 'vec2')), side), r)
  }

  const d = local('d', 'float', distance)
  // The edge is about one screen pixel wide, plus Softness. The pixel size is read
  // from the distance itself, so it is right under any scale; the cap keeps a jump
  // in the coords (a Tile seam) from drawing a line.
  const pixel = ctx.isPreview
    ? fn('fwidth', d)
    : fn('min', fn('fwidth', d), div(f(2), variable('u_frame_scale')))
  const blur = local('blur', 'float',
    fn('max', add(mul(pixel, f(0.75)), mul(input('softness'), f(0.5))), f(0.0001)))
  statements.push(
    declare(ctx.outputs.mask, 'float', sub(f(1), fn('smoothstep', sub(f(0), blur), blur, d))),
    declare(ctx.outputs.distance, 'float', div(d, variable('u_ref_size'))),
  )
  return statements
}

const uniformsOf = (isPreview?: boolean) => isPreview ? ['u_ref_size'] : ['u_ref_size', 'u_frame_scale']

export const shapeNode: NodeDefinition = {
  type: 'shape',
  label: 'Shape',
  category: 'Pattern',
  description: 'Circle, box, polygon, star or ring — a mask, and the distance to its edge for outlines and glows',
  spatial: TRANSFORMS,

  inputs: [
    { id: 'coords', label: 'Coords', type: 'vec2', default: 'auto_uv' },
  ],

  outputs: [
    { id: 'mask', label: 'Mask', type: 'float' },
    { id: 'distance', label: 'Distance', type: 'float' },
  ],

  params: [
    ...getSpatialParams(TRANSFORMS),
    {
      id: 'shape', label: 'Shape', type: 'enum', default: 'circle',
      options: [
        { value: 'circle', label: 'Circle' },
        { value: 'box', label: 'Box' },
        { value: 'polygon', label: 'Polygon' },
        { value: 'star', label: 'Star' },
        { value: 'ring', label: 'Ring' },
      ],
      updateMode: 'recompile',
    },
    { id: 'size', label: 'Size', type: 'float', default: 240, min: 0, max: 1000, step: 1, connectable: true, updateMode: 'uniform', showWhen: { shape: ['circle', 'polygon', 'star', 'ring'] } },
    { id: 'width', label: 'Width', type: 'float', default: 240, min: 0, max: 1000, step: 1, connectable: true, updateMode: 'uniform', showWhen: { shape: 'box' } },
    { id: 'height', label: 'Height', type: 'float', default: 160, min: 0, max: 1000, step: 1, connectable: true, updateMode: 'uniform', showWhen: { shape: 'box' } },
    { id: 'sides', label: 'Sides', type: 'float', default: 6, min: 3, max: 12, step: 1, connectable: true, updateMode: 'uniform', showWhen: { shape: 'polygon' } },
    { id: 'points', label: 'Points', type: 'float', default: 5, min: 3, max: 16, step: 1, connectable: true, updateMode: 'uniform', showWhen: { shape: 'star' } },
    { id: 'inner', label: 'Inner Size', type: 'float', default: 0.4, min: 0.05, max: 1, step: 0.01, connectable: true, updateMode: 'uniform', showWhen: { shape: 'star' } },
    { id: 'thickness', label: 'Thickness', type: 'float', default: 40, min: 0, max: 500, step: 1, connectable: true, updateMode: 'uniform', showWhen: { shape: 'ring' } },
    { id: 'roundness', label: 'Roundness', type: 'float', default: 0, min: 0, max: 1, step: 0.01, connectable: true, updateMode: 'uniform', showWhen: { shape: ['box', 'polygon', 'star'] } },
    { id: 'softness', label: 'Softness', type: 'float', default: 0, min: 0, max: 200, step: 1, connectable: true, updateMode: 'uniform' },
  ],

  glsl: (ctx) => {
    for (const u of uniformsOf(ctx.isPreview)) ctx.uniforms.add(u)
    return lowerNodeOutputToGLSL({ statements: build(ctx), uniforms: [], standardUniforms: new Set() }).join('\n  ')
  },

  ir: (ctx) => ({
    statements: build(ctx),
    uniforms: [],
    standardUniforms: new Set(uniformsOf(ctx.isPreview)),
  }),
}
