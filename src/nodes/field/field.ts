/**
 * Field - where, and how strongly, an effect applies: 1 is full effect, 0 is none.
 *
 * q runs from 0 at the edge of the shape to 1 at its centre. Inner Offset widens the part at full
 * strength, the falloff curve shapes the rest, Strength scales the result. Distances are reference
 * px from the same origin the preview handles use. glsl() lowers the same IR, so the two backends
 * cannot drift.
 */
import type { GizmoFigure, NodeDefinition, NodeParameter } from '../types'
import type { IRContext, IRExpr, IRStmt } from '../../compiler/ir/types'
import {
  assign, binary, call, construct, declare, fragCoord, literal, nativeToYDown, swizzle, textureSample, variable,
} from '../../compiler/ir/types'
import { lowerStmtToGLSL } from '../../compiler/ir/glsl-backend'
import { WIRED_PARAM } from '../../compiler/graph-prep'
import { curveStatements, normalizeCurve } from './curve'

export const FIELD_PARAMS: NodeParameter[] = [
  {
    id: 'shapeType', drawnByBody: true, label: 'Shape', type: 'enum', default: 'circle', updateMode: 'recompile',
    options: [{ value: 'circle', label: 'Circle' }, { value: 'box', label: 'Box' }, { value: 'linear', label: 'Linear' }],
  },
  { id: 'x', drawnByBody: true, label: 'X', type: 'float', default: 0, min: -500, max: 500, step: 1, updateMode: 'uniform' },
  { id: 'y', drawnByBody: true, label: 'Y', type: 'float', default: 0, min: -500, max: 500, step: 1, updateMode: 'uniform' },
  { id: 'size', label: 'Size', type: 'float', default: 330, min: 0, max: 1000, step: 1, connectable: true, updateMode: 'uniform' },
  { id: 'rotate', label: 'Rotate', type: 'float', default: 0, min: -180, max: 180, step: 1, connectable: true, updateMode: 'uniform', showWhen: { shapeType: ['box', 'linear'] } },
  { id: 'inner', label: 'Inner Offset', type: 'float', default: 0, min: 0, max: 1, step: 0.01, display: 'percent', connectable: true, updateMode: 'uniform' },
  { id: 'strength', label: 'Strength', type: 'float', default: 1, min: 0, max: 1, step: 0.01, display: 'percent', connectable: true, updateMode: 'uniform' },
  // Points (see curve.ts); 0 stands for "not edited yet".
  { id: 'curve', label: 'Falloff Curve', type: 'float', default: 0, hidden: true, updateMode: 'recompile' },
]

const STD = ['u_resolution', 'u_viewport', 'u_anchor', 'u_frame_scale', 'u_ref_size']

function build(ctx: Pick<IRContext, 'nodeId' | 'inputs' | 'outputs' | 'params' | 'textureSamplers'>): IRStmt[] {
  const id = ctx.nodeId.replace(/-/g, '_')
  const n = (s: string) => `fld_${s}_${id}`
  const v = variable
  const f = (x: number) => literal('float', x)
  const half = literal('vec2', [0.5, 0.5])
  const op = (o: '+' | '-' | '*' | '/', a: IRExpr, b: IRExpr) => binary(o, a, b, 'float')
  const op2 = (o: '+' | '-' | '*' | '/', a: IRExpr, b: IRExpr) => binary(o, a, b, 'vec2')
  const vec = (a: IRExpr, b?: IRExpr) => construct('vec2', b ? [a, b] : [a])
  const x = (e: string) => swizzle(v(e), 'x', 'float')
  const y = (e: string) => swizzle(v(e), 'y', 'float')
  const wired = (ctx.params[WIRED_PARAM] as string[] | undefined) ?? []
  const ref = v('u_ref_size')
  const sampler = ctx.textureSamplers?.shape
  const shape = sampler ? 'image' : (ctx.params.shapeType as string) ?? 'circle'

  const out: IRStmt[] = [
    // Reference px from coords (0.5, 0.5), y down: where the preview handles put (0, 0).
    declare(n('p'), 'vec2', op2('+',
      op2('/', op2('-', fragCoord('yDown'), op2('*', v('u_resolution'), v('u_anchor'))), vec(v('u_frame_scale'))),
      op2('*', op2('-', v('u_anchor'), half), vec(ref)))),
    declare(n('c'), 'vec2', wired.includes('position')
      ? op2('*', op2('-', v(ctx.inputs.position), half), vec(ref))
      : vec(v(ctx.inputs.x), op('-', f(0), v(ctx.inputs.y)))),
    declare(n('d'), 'vec2', op2('-', v(n('p')), v(n('c')))),
    declare(n('r'), 'float', call('max', [op('*', v(ctx.inputs.size), f(0.5)), f(0.5)], 'float')),
  ]
  if (shape === 'box' || shape === 'linear') {
    out.push(
      declare(n('a'), 'float', call('radians', [v(ctx.inputs.rotate)], 'float')),
      declare(n('cs'), 'float', call('cos', [v(n('a'))], 'float')),
      declare(n('sn'), 'float', call('sin', [v(n('a'))], 'float')),
      assign(n('d'), vec(
        op('-', op('*', x(n('d')), v(n('cs'))), op('*', y(n('d')), v(n('sn')))),
        op('+', op('*', x(n('d')), v(n('sn'))), op('*', y(n('d')), v(n('cs')))),
      )),
    )
  }
  const e = n('e')
  out.push(declare(e, 'vec2', op2('/', v(n('d')), vec(v(n('r'))))))
  const reach = call('max', [call('abs', [x(e)], 'float'), call('abs', [y(e)], 'float')], 'float')
  if (shape === 'image') {
    // The wired picture's middle square, fitted into the Field; its brightness is the strength.
    const short = call('min', [x('u_resolution'), y('u_resolution')], 'float')
    const px = op2('+', op2('*', v('u_resolution'), half), op2('*', v(e), vec(op('*', short, f(0.5)))))
    out.push(
      declare(n('t'), 'vec4', textureSample(sampler!, op2('/', nativeToYDown(px), v('u_viewport')), 'vec4', f(0))),
      declare(n('q'), 'float', op('*', op('*',
        call('dot', [swizzle(v(n('t')), 'xyz', 'vec3'), literal('vec3', [0.2126, 0.7152, 0.0722])], 'float'),
        swizzle(v(n('t')), 'w', 'float')),
      call('step', [reach, f(1)], 'float'))),
    )
  } else {
    out.push(declare(n('q'), 'float',
      shape === 'box' ? op('-', f(1), reach)
        : shape === 'linear' ? op('+', op('*', x(e), f(0.5)), f(0.5))
          : op('-', f(1), call('length', [v(e)], 'float'))))
  }
  out.push(
    declare(n('u'), 'float', call('clamp', [
      op('/', v(n('q')), call('max', [op('-', f(1), v(ctx.inputs.inner)), f(0.0001)], 'float')), f(0), f(1)], 'float')),
    ...curveStatements(normalizeCurve(ctx.params.curve), v(n('u')), n('v')),
    declare(ctx.outputs.field, 'float', op('*', v(n('v')), call('clamp', [v(ctx.inputs.strength), f(0), f(1)], 'float'))),
  )
  return out
}

/** The Field's outline on the canvas, its Inner Offset line, and a handle for each (y down, as the overlay wants). */
function fieldFigure(value: (id: string) => number, params: Record<string, unknown>): GizmoFigure {
  const circle = (params.shapeType ?? 'circle') === 'circle'
  const c = { x: value('x'), y: -value('y') }, r = value('size') / 2, inner = r * value('inner')
  const a = circle ? 0 : (-value('rotate') * Math.PI) / 180
  const at = (dx: number, dy: number) => ({ x: c.x + dx * Math.cos(a) - dy * Math.sin(a), y: c.y + dx * Math.sin(a) + dy * Math.cos(a) })
  const outline = (h: number) => {
    const p = (dx: number, dy: number) => { const q = at(dx, dy); return `${q.x} ${q.y}` }
    return circle
      ? `M${p(h, 0)}A${h} ${h} 0 1 1 ${p(-h, 0)}A${h} ${h} 0 1 1 ${p(h, 0)}Z`
      : `M${p(-h, -h)}L${p(h, -h)}L${p(h, h)}L${p(-h, h)}Z`
  }
  const reach = (to: { x: number; y: number }) => Math.hypot(to.x - c.x, to.y - c.y)
  const uses = ['position', 'size', ...(circle ? [] : ['rotate'])]
  return {
    path: outline(r) + (inner > 1 ? outline(inner) : ''),
    uses: [...uses, 'inner'],
    handles: [
      // Size on the right, Inner Offset on the left, so neither hides the other.
      { id: 'size', title: 'Size', at: at(r, 0), uses, drag: (to) => ({ size: Math.round(Math.min(1000, reach(to) * 2)) }) },
      { id: 'inner', title: 'Inner Offset', at: at(-Math.max(inner, 22), 0), uses: [...uses, 'inner'], drag: (to) => ({ inner: Math.round(Math.min(1, reach(to) / Math.max(r, 1)) * 100) / 100 }) },
    ],
  }
}

export const fieldNode: NodeDefinition = {
  type: 'field',
  label: 'Field',
  category: 'Field',
  description: 'Where an effect applies, and how strongly it fades out',
  portsRenderedByComponent: true,
  inputs: [
    { id: 'shape', label: 'Shape', type: 'color', textureInput: true, default: [0, 0, 0, 1] },
    { id: 'position', label: 'Position', type: 'vec2', default: [0.5, 0.5] },
    { id: 'curve', label: 'Falloff Curve', type: 'curve' },
  ],
  outputs: [{ id: 'field', label: 'Field', type: 'float' }],
  params: FIELD_PARAMS,
  gizmo: {
    points: [{ id: 'centre', xParam: 'x', yParam: 'y', role: 'center' }],
    figure: fieldFigure,
    hideWhenWired: 'position',
  },
  glsl: (ctx) => {
    for (const u of STD) ctx.uniforms.add(u)
    return build(ctx).map((s) => lowerStmtToGLSL(s, '')).join('\n  ')
  },
  ir: (ctx) => ({ statements: build(ctx), uniforms: [], standardUniforms: new Set(STD) }),
}
