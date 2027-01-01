/** NodeDefinitions for made nodes, so the canvas, wires and files treat them like any other node. */
import type { NodeDefinition, NodeParameter, PortDefinition } from '../nodes/types'
import { nodeRegistry } from '../nodes/registry'
import { IN_TYPE, madeIdOf, madeType, NEW_HANDLE, OUT_TYPE, type MadeDef, type MadeDefs, type MadeInput } from './types'

/** Reached only if a made node got to a compiler without flattenDoc. */
const notFlattened = (): never => {
  throw new Error('A made node reached the compiler unflattened')
}

const inputPort = (i: MadeInput): PortDefinition => ({
  id: i.id, label: i.label, type: i.type,
  ...(i.coords ? { default: 'auto_uv' } : {}),
  ...(i.isField ? { isField: true } : {}),
})

export const inputParam = (i: MadeInput): NodeParameter => ({ ...i.param!, id: i.id, label: i.label })

/** Does the node that draws the first output have a picture of its own? */
function drawsPicture(def: MadeDef, made: MadeDefs, seen = new Set<string>()): boolean {
  if (seen.has(def.id)) return false
  seen.add(def.id)
  const out = def.nodes.find((n) => n.data.type === OUT_TYPE)
  const wire = def.edges.find((e) => e.target === out?.id && e.targetHandle === def.outputs[0]?.id)
  const source = def.nodes.find((n) => n.id === wire?.source)
  if (!source) return false
  if (source.data.type === IN_TYPE) return true
  const inner = madeIdOf(source.data.type)
  if (inner !== null) return !!made[inner] && drawsPicture(made[inner], made, seen)
  return !nodeRegistry.get(source.data.type)?.hidePreview
}

export function madeDefinition(def: MadeDef, made: MadeDefs): NodeDefinition {
  return {
    type: madeType(def.id),
    label: def.name,
    category: 'My nodes',
    description: 'A node you made',
    inputs: def.inputs.filter((i) => !i.param).map(inputPort),
    outputs: def.outputs.map((o) => ({ id: o.id, label: o.label, type: o.type })),
    params: def.inputs.filter((i) => i.param).map(inputParam),
    hidePreview: !drawsPicture(def, made),
    glsl: notFlattened,
  }
}

/** Inputs and Output as seen inside `def`. `live`: with the circle that adds one. */
export function endDefinitions(def: MadeDef, live: boolean): NodeDefinition[] {
  const extra = live ? [{ id: NEW_HANDLE, label: 'New', type: 'float' as const }] : []
  return [
    {
      type: IN_TYPE, label: 'Inputs', category: '', glsl: notFlattened, inputs: [],
      // A menu or checkbox takes no wire, so it has no circle.
      outputs: [...def.inputs.filter((i) => !i.param || i.param.connectable).map(inputPort), ...extra],
    },
    {
      type: OUT_TYPE, label: 'Output', category: '', glsl: notFlattened, hidePreview: true, outputs: [],
      inputs: [...def.outputs.map((o) => ({ id: o.id, label: o.label, type: o.type })), ...extra],
    },
  ]
}

/** Every definition a document needs besides the built-in ones; `open` is the made node being edited. */
export function docDefinitions(made: MadeDefs, open?: string | null, live = true): NodeDefinition[] {
  return [
    ...Object.values(made).map((d) => madeDefinition(d, made)),
    ...(open && made[open] ? endDefinitions(made[open], live) : []),
  ]
}
