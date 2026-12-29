/**
 * Curve - an editable curve to wire into a Field's Falloff Curve. It carries points, not a
 * per-pixel value, so it generates no shader code (see compiler/graph-prep.ts).
 */
import type { NodeDefinition } from '../types'

export const curveNode: NodeDefinition = {
  type: 'curve',
  label: 'Curve',
  category: 'Field',
  description: 'An editable curve, with presets, for a Field\'s falloff',
  hidePreview: true,
  inputs: [],
  outputs: [{ id: 'curve', label: 'Curve', type: 'curve' }],
  params: [
    // The real value is an array of points; 0 stands for "not edited yet", like Color Ramp's stops.
    { id: 'points', label: 'Points', type: 'float', default: 0, hidden: true, updateMode: 'recompile' },
  ],
  glsl: () => '',
  ir: () => ({ statements: [], uniforms: [], standardUniforms: new Set() }),
}
