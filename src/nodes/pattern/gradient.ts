/**
 * Gradient — procedural gradient pattern with multiple modes, mapped through a
 * built-in color ramp (stops + interpolation, mirroring color-ramp.ts).
 *
 * The Type field (linear/radial/angular/diamond) computes a local scalar `field`
 * (0-1, unclamped for radial/diamond at corners) which is exposed as `value` and
 * also fed as `t` into the stops mix-chain to produce `color`.
 */

import type { NodeDefinition, SpatialConfig, GizmoConfig } from '../types'
import { getSpatialParams } from '../types'
import { variable, call, binary, literal, declare, assign, swizzle, construct, ternary, raw } from '../../compiler/ir/types'
import { emitSRT } from '../../compiler/ir/srt'
import { lowerNodeOutputToGLSL } from '../../compiler/ir/glsl-backend'
import type { IRContext, IRSpatialTransform, IRStmt, IRExpr } from '../../compiler/ir/types'
import { normalizeStops, sortStops, stopColorParams, stopUniform } from '../color/ramp-stops'

/** Format number as GLSL float literal */
function flt(n: number): string {
  return Number.isInteger(n) ? `${n}.0` : `${n}`
}

const TRANSFORMS = { transforms: ['scale', 'rotate', 'translate'] } satisfies SpatialConfig

type BuildContext = Pick<IRContext, 'nodeId' | 'inputs'>

/**
 * Stretch's coordinate: `v_uv` (0..1 across the canvas, y up) with the Transform
 * applied. The Transform works in reference px, y down, about the Output anchor —
 * the same for every node — so step into that space, apply it, and step back. A
 * turn is then a true turn on any canvas shape, and a Transform left alone gives
 * `v_uv` back. Wired Coords stay unused here, as Stretch always fills the canvas.
 */
function stretchUv(ctx: BuildContext): { statements: IRStmt[]; uv: string; uniforms: string[] } {
  const id = ctx.nodeId.replace(/-/g, '_')
  const span = variable(`grad_span_${id}`), from = `grad_from_${id}`, to = `grad_to_${id}`, screen = `grad_screen_${id}`, uv = `grad_uv_${id}`
  const anchor = variable('u_anchor')
  const flip = (e: IRExpr) => construct('vec2', [
    swizzle(e, 'x', 'float'), binary('-', literal('float', 1), swizzle(e, 'y', 'float'), 'float'),
  ])
  const srt: IRSpatialTransform = {
    coordsVar: from, outputVar: to,
    scaleUniform: ctx.inputs.srt_scale, rotateUniform: ctx.inputs.srt_rotate,
    translateXUniform: ctx.inputs.srt_translateX, translateYUniform: ctx.inputs.srt_translateY,
  }
  return {
    uv,
    uniforms: ['u_resolution', 'u_anchor', 'u_frame_scale', 'u_ref_size'],
    statements: [
      // Canvas size in reference units.
      declare(span.name, 'vec2', binary('/', variable('u_resolution'),
        binary('*', variable('u_frame_scale'), variable('u_ref_size'), 'float'), 'vec2')),
      declare(from, 'vec2', binary('+',
        binary('*', binary('-', flip(variable('v_uv')), anchor, 'vec2'), span, 'vec2'), anchor, 'vec2')),
      // One emitter for both languages (ir/srt.ts), so this cannot drift.
      raw(emitSRT(srt, 'glsl').join('\n  '), emitSRT(srt, 'wgsl').join('\n  ')),
      declare(screen, 'vec2', binary('+',
        binary('/', binary('-', variable(to), anchor, 'vec2'), span, 'vec2'), anchor, 'vec2')),
      declare(uv, 'vec2', flip(variable(screen))),
    ],
  }
}

/** The thumbnail shows the gradient fitted and centred, so of the Transform only Rotate shows. */
function thumbnailAxis(ctx: BuildContext, axis: string, out: string): IRStmt[] {
  const id = ctx.nodeId.replace(/-/g, '_')
  const angle = variable(`rg_turn_${id}`), c = call('cos', [angle], 'float'), s = call('sin', [angle], 'float')
  const x = swizzle(variable(axis), 'x', 'float'), y = swizzle(variable(axis), 'y', 'float')
  return [
    declare(angle.name, 'float', binary('*', variable(ctx.inputs.srt_rotate), literal('float', Math.PI / 180), 'float')),
    declare(out, 'vec2', construct('vec2', [
      binary('-', binary('*', x, c, 'float'), binary('*', y, s, 'float'), 'float'),
      binary('+', binary('*', x, s, 'float'), binary('*', y, c, 'float'), 'float'),
    ])),
  ]
}

const glslLines = (statements: IRStmt[]) =>
  lowerNodeOutputToGLSL({ statements, uniforms: [], standardUniforms: new Set() })

export const gradientNode: NodeDefinition = {
  type: 'gradient',
  label: 'Gradient',
  category: 'Pattern',
  description: 'Procedural gradient — linear, radial, angular, or diamond, mapped through color stops',
  spatial: TRANSFORMS,

  inputs: [
    { id: 'coords', label: 'Coords', type: 'vec2', default: 'auto_uv' },
  ],

  outputs: [
    { id: 'color', label: 'Color', type: 'color' },
    { id: 'value', label: 'Value', type: 'float' },
  ],

  params: [
    // Pinned reads it through `coords`; Stretch and the thumbnail apply it
    // themselves (stretchUv, thumbnailAxis).
    ...getSpatialParams(TRANSFORMS),
    {
      id: 'gradientType', label: 'Type', type: 'enum', default: 'linear',
      options: [
        { value: 'linear', label: 'Linear' },
        { value: 'radial', label: 'Radial' },
        { value: 'angular', label: 'Angular' },
        { value: 'diamond', label: 'Diamond' },
      ],
      updateMode: 'recompile',
    },
    {
      id: 'drawMode', label: 'Draw Mode', type: 'enum', default: 'stretch',
      options: [
        { value: 'stretch', label: 'Stretch' },
        { value: 'pinned', label: 'Pinned' },
      ],
      updateMode: 'recompile',
    },
    // Pinned control points — SHARED across all gradient types, so switching
    // `gradientType` never moves the gradient. P0 = Start/Center, P1 =
    // End/Edge/Ref/Corner depending on type; `aspect` scales the perpendicular
    // axis for radial (ellipse)/angular (elliptical angle)/diamond (rhombus).
    {
      id: 'p0x', label: 'Start / Center X', type: 'float', default: 0,
      min: -1000, max: 1000, step: 1,
      connectable: true, updateMode: 'uniform',
      showWhen: { drawMode: 'pinned' },
    },
    {
      id: 'p0y', label: 'Start / Center Y', type: 'float', default: 0,
      min: -1000, max: 1000, step: 1,
      connectable: true, updateMode: 'uniform',
      showWhen: { drawMode: 'pinned' },
    },
    {
      id: 'p1x', label: 'End / Edge / Ref / Corner X', type: 'float', default: 150,
      min: -1000, max: 1000, step: 1,
      connectable: true, updateMode: 'uniform',
      showWhen: { drawMode: 'pinned' },
    },
    {
      id: 'p1y', label: 'End / Edge / Ref / Corner Y', type: 'float', default: 0,
      min: -1000, max: 1000, step: 1,
      connectable: true, updateMode: 'uniform',
      showWhen: { drawMode: 'pinned' },
    },
    {
      id: 'aspect', label: 'Aspect', type: 'float', default: 1,
      min: 0.1, max: 4, step: 0.01,
      connectable: true, updateMode: 'uniform',
      showWhen: { drawMode: 'pinned', gradientType: ['radial', 'angular', 'diamond'] },
    },
    // Stretch control points — UV (normalized 0..1 across canvas, bottom-left
    // origin, Y-up = v_uv). Renormalize on resize, so anchor-snapped handles
    // track their canvas landmark. Centre-origin defaults match Pinned
    // semantics (P0 = Start/Center). NOTE: this makes Stretch `linear` a
    // centre-origin gradient (t=0 at centre) rather than the old full-span
    // `v_uv.x`; drag P0 to the left edge to restore the old look.
    {
      id: 'p0u', label: 'Start / Center U', type: 'float', default: 0.5,
      min: 0, max: 1, step: 0.01,
      connectable: true, updateMode: 'uniform',
      showWhen: { drawMode: 'stretch' },
    },
    {
      id: 'p0v', label: 'Start / Center V', type: 'float', default: 0.5,
      min: 0, max: 1, step: 0.01,
      connectable: true, updateMode: 'uniform',
      showWhen: { drawMode: 'stretch' },
    },
    {
      id: 'p1u', label: 'End / Edge U', type: 'float', default: 1,
      min: 0, max: 1, step: 0.01,
      connectable: true, updateMode: 'uniform',
      showWhen: { drawMode: 'stretch' },
    },
    {
      id: 'p1v', label: 'End / Edge V', type: 'float', default: 0.5,
      min: 0, max: 1, step: 0.01,
      connectable: true, updateMode: 'uniform',
      showWhen: { drawMode: 'stretch' },
    },
    {
      id: 'aspectUV', label: 'Aspect', type: 'float', default: 1,
      min: 0.1, max: 4, step: 0.01,
      connectable: true, updateMode: 'uniform',
      showWhen: { drawMode: 'stretch', gradientType: ['radial', 'angular', 'diamond'] },
    },
    {
      id: 'interpolation',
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
    {
      id: 'stops',
      label: 'Stops',
      type: 'float',
      default: 0,
      hidden: true,
      updateMode: 'recompile',
    },
  ],
  // The static params + one hidden uniform `color` param per stop (Stop 0..N-1
  // by position) — appended last, so every existing param keeps its order.
  dynamicParams: (params) => [...(gradientNode.params ?? []), ...stopColorParams(params)],

  // Two gizmo sets, gated by drawMode: 'p*' in px (Pinned, frozen) and 'p*uv'
  // in UV (Stretch, resize-tracking). No top-level showWhen — one set is always
  // visible; per-element showWhen selects which.
  gizmo: {
    points: [
      { id: 'p0', xParam: 'p0x', yParam: 'p0y', shape: 'circle', showWhen: { drawMode: 'pinned' } },
      { id: 'p1', xParam: 'p1x', yParam: 'p1y', shape: 'circle', showWhen: { drawMode: 'pinned' } },
      { id: 'p0uv', xParam: 'p0u', yParam: 'p0v', shape: 'circle', space: 'uv', showWhen: { drawMode: 'stretch' } },
      { id: 'p1uv', xParam: 'p1u', yParam: 'p1v', shape: 'circle', space: 'uv', showWhen: { drawMode: 'stretch' } },
    ],
    connectors: [
      { from: 'p0', to: 'p1' },
      { from: 'p0uv', to: 'p1uv' },
    ],
    aspectHandles: [
      {
        id: 'asp', shape: 'circle', aspectParam: 'aspect', centerPoint: 'p0', endPoint: 'p1',
        showWhen: { drawMode: 'pinned', gradientType: ['radial', 'angular', 'diamond'] },
      },
      {
        id: 'aspUV', shape: 'circle', aspectParam: 'aspectUV', centerPoint: 'p0uv', endPoint: 'p1uv',
        showWhen: { drawMode: 'stretch', gradientType: ['radial', 'angular', 'diamond'] },
      },
    ],
    outline: [
      {
        shape: 'ellipse', centerPoint: 'p0', endPoint: 'p1', aspectParam: 'aspect',
        showWhen: { drawMode: 'pinned', gradientType: ['radial', 'angular'] },
      },
      {
        shape: 'diamond', centerPoint: 'p0', endPoint: 'p1', aspectParam: 'aspect',
        showWhen: { drawMode: 'pinned', gradientType: 'diamond' },
      },
      {
        shape: 'ellipse', centerPoint: 'p0uv', endPoint: 'p1uv', aspectParam: 'aspectUV',
        showWhen: { drawMode: 'stretch', gradientType: ['radial', 'angular'] },
      },
      {
        shape: 'diamond', centerPoint: 'p0uv', endPoint: 'p1uv', aspectParam: 'aspectUV',
        showWhen: { drawMode: 'stretch', gradientType: 'diamond' },
      },
    ],
  } satisfies GizmoConfig,

  glsl: (ctx) => {
    const { inputs, outputs, params } = ctx
    const gradType = (params.gradientType as string) || 'linear'
    const drawMode = (params.drawMode as string) || 'stretch'
    const interp = (params.interpolation as string) || 'smooth'
    const id = ctx.nodeId.replace(/-/g, '_')
    const field = `grad_field_${id}`

    const lines: string[] = []

    if (ctx.isPreview) {
      // Node thumbnail: the gradient's own field — same ORIENTATION (P0→P1
      // direction) + aspect as the shader — centred at the thumb centre and
      // fit-scaled (larger semi-axis → half the thumb), independent of the
      // absolute pin position / output anchor. Stable across anchor switches:
      // the compensation preserves P1−P0, and only the direction is used.
      const asp = drawMode === 'stretch' ? inputs.aspectUV : inputs.aspect
      const dirExpr = drawMode === 'stretch'
        ? `vec2(${inputs.p1u} - ${inputs.p0u}, ${inputs.p1v} - ${inputs.p0v})`
        : `vec2(${inputs.p1x} - ${inputs.p0x}, ${inputs.p1y} - ${inputs.p0y})` // px py>0 = up = v_uv +y (thumbnail is v_uv Y-up, not coords Y-down)
      lines.push(`vec2 rg_dir_${id} = ${dirExpr};`)
      lines.push(`float rg_dl_${id} = length(rg_dir_${id});`)
      lines.push(`vec2 rg_u0_${id} = rg_dl_${id} > 1e-4 ? rg_dir_${id} / rg_dl_${id} : vec2(1.0, 0.0);`)
      lines.push(...glslLines(thumbnailAxis(ctx, `rg_u0_${id}`, `rg_uh_${id}`)))
      lines.push(`vec2 rg_vh_${id} = vec2(-rg_uh_${id}.y, rg_uh_${id}.x);`)
      lines.push(`vec2 rg_pd_${id} = v_uv - 0.5;`)
      if (gradType === 'linear') {
        // full ramp edge→edge along the axis (aspect N/A)
        lines.push(`float ${field} = dot(rg_pd_${id}, rg_uh_${id}) + 0.5;`)
      } else {
        // fit: larger semi-axis → half the thumb
        lines.push(`float rg_R_${id} = 0.5 / max(1.0, ${asp});`)
        lines.push(`float rg_pa_${id} = dot(rg_pd_${id}, rg_uh_${id}) / rg_R_${id};`)
        lines.push(`float rg_pb_${id} = dot(rg_pd_${id}, rg_vh_${id}) / (${asp} * rg_R_${id});`)
        switch (gradType) {
          case 'radial':
            lines.push(`float ${field} = clamp(length(vec2(rg_pa_${id}, rg_pb_${id})), 0.0, 1.0);`)
            break
          case 'angular':
            lines.push(`float ${field} = atan(rg_pb_${id}, rg_pa_${id}) * (1.0 / 6.28318530718);`)
            lines.push(`${field} = ${field} < 0.0 ? ${field} + 1.0 : ${field};`)
            break
          case 'diamond':
            lines.push(`float ${field} = clamp(abs(rg_pa_${id}) + abs(rg_pb_${id}), 0.0, 1.0);`)
            break
        }
      }
    } else if (drawMode === 'pinned') {
      // Pinned: P0/P1 are CSS px offsets from `grad_center` = vec2(0.5). Because
      // `auto_uv` (coords) is anchor-relative, holding grad_center constant pins
      // the gradient to the Output node anchor on resize. On anchor SWITCH the
      // app compensates p0/p1 (graphStore.setOutputAnchor) so it holds position
      // (survives) — the node thumbnail stays stable regardless because it renders
      // the isPreview canonical branch above, not p0/p1. Y flipped (px Y-down).
      // Pinned body divides by u_ref_size only; u_anchor/u_resolution/u_frame_scale are
      // added by auto_uv (unwired coords) or the SRT preamble when actually used.
      ctx.uniforms.add('u_ref_size')
      lines.push(`vec2 grad_center_${id} = vec2(0.5);`)

      const pt = (varName: string, pxExpr: string, pyExpr: string) => {
        lines.push(`vec2 ${varName} = grad_center_${id} + vec2(${pxExpr}, -(${pyExpr})) / u_ref_size;`)
      }

      // Shared field basis for ALL types: C = P0, P = P1, so switching
      // gradientType never moves the gradient. u = P - C is the primary axis;
      // vh is its perpendicular, scaled by `aspect` for radial/angular/diamond.
      const C = `grad_C_${id}`
      const P = `grad_P_${id}`
      const u = `grad_u_${id}`
      const L = `grad_L_${id}`
      const uh = `grad_uh_${id}`
      const vh = `grad_vh_${id}`
      const d = `grad_d_${id}`
      const a = `grad_a_${id}`
      const b = `grad_b_${id}`
      pt(C, inputs.p0x, inputs.p0y)
      pt(P, inputs.p1x, inputs.p1y)
      lines.push(`vec2 ${u} = ${P} - ${C};`)
      lines.push(`float ${L} = max(length(${u}), 1e-6);`)
      lines.push(`vec2 ${uh} = ${u} / ${L};`)
      lines.push(`vec2 ${vh} = vec2(-${uh}.y, ${uh}.x);`)
      lines.push(`vec2 ${d} = ${inputs.coords} - ${C};`)
      lines.push(`float ${a} = dot(${d}, ${uh}) / ${L};`)
      lines.push(`float ${b} = dot(${d}, ${vh}) / (${inputs.aspect} * ${L});`)

      switch (gradType) {
        case 'radial': {
          lines.push(`float ${field} = length(vec2(${a}, ${b}));`)
          break
        }
        case 'angular': {
          const ang = `grad_ang_${id}`
          lines.push(`float ${ang} = atan(${b}, ${a});`)
          lines.push(`float ${field} = ${ang} * (1.0 / 6.28318530718);`)
          lines.push(`${field} = ${field} < 0.0 ? ${field} + 1.0 : ${field};`)
          break
        }
        case 'diamond': {
          lines.push(`float ${field} = abs(${a}) + abs(${b});`)
          break
        }
        default: { // linear
          lines.push(`float ${field} = ${a};`)
        }
      }
    } else {
      // Stretch: same field basis as Pinned but in raw normalized v_uv (0..1
      // across the full canvas, aspect-distorting) — control points are UV, so
      // they renormalize on resize (a corner-snapped handle stays on the corner)
      // and only the Transform (stretchUv) involves u_ref_size and the anchor. C = P0, P = P1; `aspectUV`
      // scales the perpendicular axis for radial/angular/diamond.
      const C = `grad_C_${id}`
      const P = `grad_P_${id}`
      const u = `grad_u_${id}`
      const L = `grad_L_${id}`
      const uh = `grad_uh_${id}`
      const vh = `grad_vh_${id}`
      const d = `grad_d_${id}`
      const a = `grad_a_${id}`
      const b = `grad_b_${id}`
      lines.push(`vec2 ${C} = vec2(${inputs.p0u}, ${inputs.p0v});`)
      lines.push(`vec2 ${P} = vec2(${inputs.p1u}, ${inputs.p1v});`)
      lines.push(`vec2 ${u} = ${P} - ${C};`)
      lines.push(`float ${L} = max(length(${u}), 1e-6);`)
      lines.push(`vec2 ${uh} = ${u} / ${L};`)
      lines.push(`vec2 ${vh} = vec2(-${uh}.y, ${uh}.x);`)
      const { statements, uv, uniforms } = stretchUv(ctx)
      for (const name of uniforms) ctx.uniforms.add(name)
      lines.push(...glslLines(statements))
      lines.push(`vec2 ${d} = ${uv} - ${C};`)
      lines.push(`float ${a} = dot(${d}, ${uh}) / ${L};`)
      lines.push(`float ${b} = dot(${d}, ${vh}) / (${inputs.aspectUV} * ${L});`)

      switch (gradType) {
        case 'radial': {
          lines.push(`float ${field} = length(vec2(${a}, ${b}));`)
          break
        }
        case 'angular': {
          const ang = `grad_ang_${id}`
          lines.push(`float ${ang} = atan(${b}, ${a});`)
          lines.push(`float ${field} = ${ang} * (1.0 / 6.28318530718);`)
          lines.push(`${field} = ${field} < 0.0 ? ${field} + 1.0 : ${field};`)
          break
        }
        case 'diamond': {
          lines.push(`float ${field} = abs(${a}) + abs(${b});`)
          break
        }
        default: { // linear
          lines.push(`float ${field} = ${a};`)
        }
      }
    }

    lines.push(`float ${outputs.value} = ${field};`)

    // Stops by position (equal positions keep stored order); missing/unusable →
    // black-white. Colours are runtime uniforms (ramp-stops.ts), positions baked.
    const stops = sortStops(normalizeStops(params.stops))

    const c = outputs.color
    const t = field

    // Initialize with first stop color
    lines.push(`vec4 ${c} = ${stopUniform(inputs, stops[0], 'gradient')};`)

    // Chain mix() calls for each subsequent stop
    for (let i = 1; i < stops.length; i++) {
      const prev = stops[i - 1]
      const curr = stops[i]
      const colorExpr = stopUniform(inputs, curr, 'gradient')

      let factor: string
      if (Math.abs(curr.position - prev.position) < 0.0001) {
        // Same position — hard step regardless of mode
        factor = `step(${flt(curr.position)}, ${t})`
      } else if (interp === 'smooth') {
        factor = `smoothstep(${flt(prev.position)}, ${flt(curr.position)}, ${t})`
      } else if (interp === 'linear') {
        factor = `clamp((${t} - ${flt(prev.position)}) / (${flt(curr.position)} - ${flt(prev.position)}), 0.0, 1.0)`
      } else {
        // constant
        factor = `step(${flt(curr.position)}, ${t})`
      }

      lines.push(`${c} = mix(${c}, ${colorExpr}, ${factor});`)
    }

    return lines.join('\n  ')
  },

  ir: (ctx) => {
    const gradType = (ctx.params.gradientType as string) || 'linear'
    const drawMode = (ctx.params.drawMode as string) || 'stretch'
    const interp = (ctx.params.interpolation as string) || 'smooth'
    const coords = variable(ctx.inputs.coords)
    const id = ctx.nodeId.replace(/-/g, '_')
    const field = `grad_field_${id}`

    const statements: IRStmt[] = []
    const standardUniforms = new Set<string>()

    if (ctx.isPreview) {
      // Node thumbnail: the gradient's own field — same ORIENTATION (P0→P1
      // direction) + aspect as the shader — centred + fit-scaled, independent of
      // absolute pin position / output anchor. Mirrors GLSL. Stable across anchor
      // switches (compensation preserves P1−P0; only direction is used).
      const asp = variable(drawMode === 'stretch' ? ctx.inputs.aspectUV : ctx.inputs.aspect)
      const dir = `rg_dir_${id}`, dl = `rg_dl_${id}`, uh = `rg_uh_${id}`, vh = `rg_vh_${id}`, pd = `rg_pd_${id}`
      const dirExpr = drawMode === 'stretch'
        ? construct('vec2', [
            binary('-', variable(ctx.inputs.p1u), variable(ctx.inputs.p0u), 'float'),
            binary('-', variable(ctx.inputs.p1v), variable(ctx.inputs.p0v), 'float'),
          ])
        : construct('vec2', [
            binary('-', variable(ctx.inputs.p1x), variable(ctx.inputs.p0x), 'float'),
            binary('-', variable(ctx.inputs.p1y), variable(ctx.inputs.p0y), 'float'), // px py>0 = up = v_uv +y (thumbnail is v_uv Y-up, not coords Y-down)
          ])
      statements.push(declare(dir, 'vec2', dirExpr))
      statements.push(declare(dl, 'float', call('length', [variable(dir)], 'float')))
      const u0 = `rg_u0_${id}`
      statements.push(declare(u0, 'vec2',
        ternary(
          binary('>', variable(dl), literal('float', 1e-4), 'bool'),
          binary('/', variable(dir), variable(dl), 'vec2'),
          construct('vec2', [literal('float', 1.0), literal('float', 0.0)]),
          'vec2',
        ),
      ))
      statements.push(...thumbnailAxis(ctx, u0, uh))
      statements.push(declare(vh, 'vec2', construct('vec2', [
        binary('*', literal('float', -1.0), swizzle(variable(uh), 'y', 'float'), 'float'),
        swizzle(variable(uh), 'x', 'float'),
      ])))
      statements.push(declare(pd, 'vec2', binary('-', variable('v_uv'), literal('vec2', [0.5, 0.5]), 'vec2')))
      if (gradType === 'linear') {
        statements.push(declare(field, 'float',
          binary('+', call('dot', [variable(pd), variable(uh)], 'float'), literal('float', 0.5), 'float'),
        ))
      } else {
        const R = `rg_R_${id}`, pa = `rg_pa_${id}`, pb = `rg_pb_${id}`
        statements.push(declare(R, 'float',
          binary('/', literal('float', 0.5), call('max', [literal('float', 1.0), asp], 'float'), 'float'),
        ))
        statements.push(declare(pa, 'float',
          binary('/', call('dot', [variable(pd), variable(uh)], 'float'), variable(R), 'float'),
        ))
        statements.push(declare(pb, 'float',
          binary('/', call('dot', [variable(pd), variable(vh)], 'float'), binary('*', asp, variable(R), 'float'), 'float'),
        ))
        switch (gradType) {
          case 'radial':
            statements.push(declare(field, 'float',
              call('clamp', [call('length', [construct('vec2', [variable(pa), variable(pb)])], 'float'), literal('float', 0.0), literal('float', 1.0)], 'float'),
            ))
            break
          case 'angular':
            statements.push(declare(field, 'float',
              binary('*', call('atan', [variable(pb), variable(pa)], 'float'), literal('float', 1.0 / 6.28318530718), 'float'),
            ))
            statements.push(assign(field,
              ternary(binary('<', variable(field), literal('float', 0.0), 'bool'), binary('+', variable(field), literal('float', 1.0), 'float'), variable(field), 'float'),
            ))
            break
          case 'diamond':
            statements.push(declare(field, 'float',
              call('clamp', [binary('+', call('abs', [variable(pa)], 'float'), call('abs', [variable(pb)], 'float'), 'float'), literal('float', 0.0), literal('float', 1.0)], 'float'),
            ))
            break
        }
      }
    } else if (drawMode === 'pinned') {
      // Pinned: P0/P1 are CSS px offsets from `grad_center`, a fixed coords value
      // (0.5) that maps to the canvas centre at the REFERENCE size. Because
      // `auto_uv` (coords) is anchor-relative, holding grad_center constant makes
      // the gradient PIN to the output anchor on resize (like the rest of the
      // output) instead of staying centred. Y flipped (px Y-down, coords Y-up);
      // px→units divides by u_ref_size only.
      // Pinned body divides by u_ref_size only; u_anchor/u_resolution/u_frame_scale are
      // added by auto_uv (unwired coords) or the SRT preamble when actually used.
      standardUniforms.add('u_ref_size')

      // grad_center = vec2(0.5) (see GLSL comment): fixed coords → pins to the
      // Output node anchor on resize via anchor-relative auto_uv; the app
      // compensates p0/p1 on anchor switch (setOutputAnchor) so it survives.
      const center = `grad_center_${id}`
      statements.push(declare(center, 'vec2',
        construct('vec2', [literal('float', 0.5), literal('float', 0.5)]),
      ))

      // pt = grad_center + vec2(px, -py) / u_ref_size
      // WGSL has no scalar±vector +/-, so the vec2 is built per-component and
      // only vec2±vec2 / vec2÷scalar ops are used.
      const ptExpr = (pxId: string, pyId: string): IRExpr =>
        binary('+',
          variable(center),
          binary('/',
            construct('vec2', [
              variable(ctx.inputs[pxId]),
              binary('*', literal('float', -1.0), variable(ctx.inputs[pyId]), 'float'),
            ]),
            variable('u_ref_size'),
            'vec2',
          ),
          'vec2',
        )

      // Shared field basis for ALL types: C = P0, P = P1, so switching
      // gradientType never moves the gradient. u = P - C is the primary axis;
      // vh is its perpendicular, scaled by `aspect` for radial/angular/diamond.
      const C = `grad_C_${id}`
      const P = `grad_P_${id}`
      const u = `grad_u_${id}`
      const L = `grad_L_${id}`
      const uh = `grad_uh_${id}`
      const vh = `grad_vh_${id}`
      const d = `grad_d_${id}`
      const a = `grad_a_${id}`
      const b = `grad_b_${id}`
      statements.push(declare(C, 'vec2', ptExpr('p0x', 'p0y')))
      statements.push(declare(P, 'vec2', ptExpr('p1x', 'p1y')))
      statements.push(declare(u, 'vec2', binary('-', variable(P), variable(C), 'vec2')))
      statements.push(declare(L, 'float',
        call('max', [call('length', [variable(u)], 'float'), literal('float', 1e-6)], 'float'),
      ))
      statements.push(declare(uh, 'vec2', binary('/', variable(u), variable(L), 'vec2')))
      // perpendicular: (-uh.y, uh.x)
      statements.push(declare(vh, 'vec2', construct('vec2', [
        binary('*', literal('float', -1.0), swizzle(variable(uh), 'y', 'float'), 'float'),
        swizzle(variable(uh), 'x', 'float'),
      ])))
      statements.push(declare(d, 'vec2', binary('-', coords, variable(C), 'vec2')))
      // a = dot(d, uh) / L
      statements.push(declare(a, 'float',
        binary('/', call('dot', [variable(d), variable(uh)], 'float'), variable(L), 'float'),
      ))
      // b = dot(d, vh) / (aspect * L)
      statements.push(declare(b, 'float',
        binary('/',
          call('dot', [variable(d), variable(vh)], 'float'),
          binary('*', variable(ctx.inputs.aspect), variable(L), 'float'),
          'float',
        ),
      ))

      switch (gradType) {
        case 'radial': {
          // length(vec2(a, b))
          statements.push(
            declare(field, 'float',
              call('length', [construct('vec2', [variable(a), variable(b)])], 'float'),
            ),
          )
          break
        }
        case 'angular': {
          const ang = `grad_ang_${id}`
          // ang = atan(b, a); field = ang / (2*pi); field = field < 0 ? field + 1 : field
          statements.push(declare(ang, 'float', call('atan', [variable(b), variable(a)], 'float')))
          statements.push(
            declare(field, 'float',
              binary('*', variable(ang), literal('float', 1.0 / 6.28318530718), 'float'),
            ),
          )
          statements.push(
            assign(field,
              ternary(
                binary('<', variable(field), literal('float', 0.0), 'bool'),
                binary('+', variable(field), literal('float', 1.0), 'float'),
                variable(field),
                'float',
              ),
            ),
          )
          break
        }
        case 'diamond': {
          // abs(a) + abs(b)
          statements.push(
            declare(field, 'float',
              binary('+',
                call('abs', [variable(a)], 'float'),
                call('abs', [variable(b)], 'float'),
                'float',
              ),
            ),
          )
          break
        }
        default: { // linear
          statements.push(declare(field, 'float', variable(a)))
        }
      }
    } else {
      // Stretch: same field basis as Pinned but in raw normalized v_uv (0..1
      // across the full canvas, aspect-distorting). Control points are UV, so
      // they renormalize on resize (a corner-snapped handle stays on the corner)
      // and only the Transform (stretchUv) involves u_ref_size and the anchor. C = P0, P = P1; `aspectUV`
      // scales the perpendicular axis. Bare `v_uv` mirrors image.ts's screen_uv
      // mechanism; the WGSL assembler rewrites it to `in.v_uv`.
      const C = `grad_C_${id}`
      const P = `grad_P_${id}`
      const u = `grad_u_${id}`
      const L = `grad_L_${id}`
      const uh = `grad_uh_${id}`
      const vh = `grad_vh_${id}`
      const d = `grad_d_${id}`
      const a = `grad_a_${id}`
      const b = `grad_b_${id}`
      statements.push(declare(C, 'vec2', construct('vec2', [variable(ctx.inputs.p0u), variable(ctx.inputs.p0v)])))
      statements.push(declare(P, 'vec2', construct('vec2', [variable(ctx.inputs.p1u), variable(ctx.inputs.p1v)])))
      statements.push(declare(u, 'vec2', binary('-', variable(P), variable(C), 'vec2')))
      statements.push(declare(L, 'float',
        call('max', [call('length', [variable(u)], 'float'), literal('float', 1e-6)], 'float'),
      ))
      statements.push(declare(uh, 'vec2', binary('/', variable(u), variable(L), 'vec2')))
      statements.push(declare(vh, 'vec2', construct('vec2', [
        binary('*', literal('float', -1.0), swizzle(variable(uh), 'y', 'float'), 'float'),
        swizzle(variable(uh), 'x', 'float'),
      ])))
      const stretch = stretchUv(ctx)
      stretch.uniforms.forEach((name) => standardUniforms.add(name))
      statements.push(...stretch.statements)
      statements.push(declare(d, 'vec2', binary('-', variable(stretch.uv), variable(C), 'vec2')))
      statements.push(declare(a, 'float',
        binary('/', call('dot', [variable(d), variable(uh)], 'float'), variable(L), 'float'),
      ))
      statements.push(declare(b, 'float',
        binary('/',
          call('dot', [variable(d), variable(vh)], 'float'),
          binary('*', variable(ctx.inputs.aspectUV), variable(L), 'float'),
          'float',
        ),
      ))

      switch (gradType) {
        case 'radial': {
          statements.push(
            declare(field, 'float',
              call('length', [construct('vec2', [variable(a), variable(b)])], 'float'),
            ),
          )
          break
        }
        case 'angular': {
          const ang = `grad_ang_${id}`
          statements.push(declare(ang, 'float', call('atan', [variable(b), variable(a)], 'float')))
          statements.push(
            declare(field, 'float',
              binary('*', variable(ang), literal('float', 1.0 / 6.28318530718), 'float'),
            ),
          )
          statements.push(
            assign(field,
              ternary(
                binary('<', variable(field), literal('float', 0.0), 'bool'),
                binary('+', variable(field), literal('float', 1.0), 'float'),
                variable(field),
                'float',
              ),
            ),
          )
          break
        }
        case 'diamond': {
          statements.push(
            declare(field, 'float',
              binary('+',
                call('abs', [variable(a)], 'float'),
                call('abs', [variable(b)], 'float'),
                'float',
              ),
            ),
          )
          break
        }
        default: { // linear
          statements.push(declare(field, 'float', variable(a)))
        }
      }
    }

    statements.push(declare(ctx.outputs.value, 'float', variable(field)))

    // Stops by position (equal positions keep stored order); missing/unusable →
    // black-white. Colours are runtime uniforms (ramp-stops.ts), positions baked.
    const stops = sortStops(normalizeStops(ctx.params.stops))

    const c = ctx.outputs.color
    const t = variable(field)

    // Initialize with first stop color
    statements.push(declare(c, 'vec4', variable(stopUniform(ctx.inputs, stops[0], 'gradient'))))

    // Chain mix() calls for each subsequent stop
    for (let i = 1; i < stops.length; i++) {
      const prev = stops[i - 1]
      const curr = stops[i]
      const colorExpr: IRExpr = variable(stopUniform(ctx.inputs, curr, 'gradient'))

      let factor: IRExpr
      if (Math.abs(curr.position - prev.position) < 0.0001) {
        // Same position — hard step
        factor = call('step', [literal('float', curr.position), t], 'float')
      } else if (interp === 'smooth') {
        factor = call('smoothstep', [
          literal('float', prev.position),
          literal('float', curr.position),
          t,
        ], 'float')
      } else if (interp === 'linear') {
        // clamp((t - prev) / (curr - prev), 0.0, 1.0)
        factor = call('clamp', [
          binary('/',
            binary('-', t, literal('float', prev.position), 'float'),
            literal('float', curr.position - prev.position),
            'float',
          ),
          literal('float', 0.0),
          literal('float', 1.0),
        ], 'float')
      } else {
        // constant
        factor = call('step', [literal('float', curr.position), t], 'float')
      }

      statements.push(
        assign(c, call('mix', [variable(c), colorExpr, factor], 'vec4')),
      )
    }

    return {
      statements,
      uniforms: [],
      standardUniforms,
    }
  },
}
