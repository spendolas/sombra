/**
 * The Field input of an effect: where, and how strongly, the whole node applies.
 *
 * Anything can feed it, not only a Field node, so there is one rule for every source: its
 * brightness times its alpha, held to 0..1. A number is its own brightness.
 *
 * A node opts in by adding FIELD_INPUT to its inputs and a `fieldRest` to each setting that makes
 * up the effect. With a wire the compilers slide those settings from their rest value to the value
 * the user set (applyField), so the node's own code does not change. The picture is never blended
 * with its source. Without a wire nothing is emitted: the shader is the one from before the input.
 *
 * Pixelate is the exception. It must read the Field at each block's centre, so it takes it as a
 * texture and uses colorStrength() itself.
 */
import type { NodeParameter, PortDefinition, PortType } from '../types'
import type { IRExpr, IRStmt } from '../../compiler/ir/types'
import { binary, call, construct, declare, literal, swizzle, variable } from '../../compiler/ir/types'

export const FIELD_INPUT: PortDefinition = { id: 'field', label: 'Field', type: 'float', default: 1, isField: true }

const f = (n: number) => literal('float', n)
const luma = (rgb: IRExpr) => call('dot', [rgb, literal('vec3', [0.2126, 0.7152, 0.0722])], 'float')

/** How strongly a colour drives an effect. `color` is evaluated twice: pass a variable. */
export const colorStrength = (color: IRExpr): IRExpr =>
  binary('*', luma(swizzle(color, 'xyz', 'vec3')), swizzle(color, 'w', 'float'), 'float')

/** The same rule for an output of any type, read straight from its variable. */
function strengthOf(name: string, type: PortType): IRExpr {
  const v = variable(name)
  if (type === 'color' || type === 'vec4') return colorStrength(v)
  if (type === 'vec3') return luma(v)
  if (type === 'vec2') return luma(construct('vec3', [v, f(0)]))
  return v
}

/**
 * Scale the node's effect settings by the wired source. Rewrites `inputs` in place. Returns the
 * strength's variable, and the statements that must run before the node's own code.
 */
export function applyField(
  id: string,
  params: NodeParameter[],
  source: { name: string; type: PortType },
  inputs: Record<string, string>,
): { strength: string; statements: IRStmt[] } {
  const strength = `fld_k_${id}`
  const statements: IRStmt[] = [declare(strength, 'float', call('clamp', [strengthOf(source.name, source.type), f(0), f(1)], 'float'))]
  for (const p of params) {
    if (p.fieldRest === undefined || !(p.id in inputs)) continue
    const name = `fld_${p.id}_${id}`
    statements.push(declare(name, 'float', call('mix', [f(p.fieldRest), variable(inputs[p.id]), variable(strength)], 'float')))
    inputs[p.id] = name
  }
  return { strength, statements }
}
