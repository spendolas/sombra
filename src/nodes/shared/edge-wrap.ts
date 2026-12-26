/**
 * What a picture-sampling effect shows past the edge of its source. Structured IR, so
 * one expression serves both backends.
 */

import type { IRExpr } from '../../compiler/ir/types'
import { binary, call, construct, literal } from '../../compiler/ir/types'

export const EDGE_OPTIONS = [
  { value: 'clamp', label: 'Clamp' },
  { value: 'repeat', label: 'Repeat' },
  { value: 'mirror', label: 'Mirror' },
]

const v2 = (n: number) => construct('vec2', [literal('float', n)])

/** Bring a 0..1 texture coordinate back inside the picture. Unknown modes clamp. */
export function wrapUV(uv: IRExpr, mode: string): IRExpr {
  if (mode === 'repeat') return call('fract', [uv], 'vec2')
  if (mode === 'mirror') {
    // Triangle wave with period 2: 0→0, 1→1, 2→0.
    return binary('-', v2(1),
      call('abs', [binary('-',
        binary('*', call('fract', [binary('*', uv, v2(0.5), 'vec2')], 'vec2'), v2(2), 'vec2'),
        v2(1), 'vec2')], 'vec2'), 'vec2')
  }
  return call('clamp', [uv, v2(0), v2(1)], 'vec2')
}
