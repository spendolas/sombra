/**
 * Sliders whose range changed on 2026-12-25 (more useful ranges). A range is
 * advisory in a published manifest; keys, order, labels, defaults and values did
 * not change. Snapshot gates rewrite exactly these ranges back before comparing,
 * and only when the knob carries the listed NEW range — any other range change
 * still fails there. [min, max, step], keyed `nodeType.param` (`*` = any node).
 */
import type { KnobDescriptor } from '../../src/embed/artifact'

type Range = [number, number, number]
export const RERANGED: Readonly<Record<string, { was: Range; now: Range }>> = {
  '*.scale': { was: [0, 10, 0.01], now: [0.05, 5, 0.01] },
  '*.scale-x': { was: [0, 10, 0.01], now: [0.05, 5, 0.01] },
  '*.scale-y': { was: [0, 10, 0.01], now: [0.05, 5, 0.01] },
  'time.speed': { was: [0, 2, 0.001], now: [0, 1, 0.001] },
  'random.min': { was: [-99999, 99999, 1], now: [-10, 10, 0.01] },
  'random.max': { was: [-99999, 99999, 1], now: [-10, 10, 0.01] },
  'trig.frequency': { was: [0.1, 10, 0.1], now: [0.1, 30, 0.1] },
  'trig.amplitude': { was: [0.1, 5, 0.1], now: [0, 2, 0.01] },
  'fbm.gain': { was: [0.1, 0.9, 0.05], now: [0, 1, 0.05] },
  'warp.strength': { was: [0, 10, 0.01], now: [0, 2, 0.01] },
  'tile.count-x': { was: [1, 64, 1], now: [1, 20, 1] },
  'tile.count-y': { was: [1, 64, 1], now: [1, 20, 1] },
  'pixelate.pixel-size': { was: [2, 256, 1], now: [2, 100, 1] },
  'dither.pixel-size': { was: [2, 64, 1], now: [2, 32, 1] },
  'posterize.levels': { was: [2, 32, 1], now: [2, 16, 1] },
  'brightness_contrast.contrast': { was: [-1, 1, 0.01], now: [-1, 3, 0.01] },
  'checkerboard.cell-size': { was: [1, 512, 1], now: [1, 200, 1] },
  'checkerboard.density': { was: [1, 128, 1], now: [1, 50, 1] },
  'stripes.width': { was: [1, 512, 1], now: [1, 200, 1] },
  'stripes.gap': { was: [0, 512, 1], now: [0, 200, 1] },
  'dots.radius': { was: [1, 256, 1], now: [1, 100, 1] },
  'dots.gap-x': { was: [0, 512, 1], now: [0, 200, 1] },
  'dots.gap-y': { was: [0, 512, 1], now: [0, 200, 1] },
  'gradient.aspect': { was: [0.1, 10, 0.01], now: [0.1, 4, 0.01] },
  'gradient.aspect-2': { was: [0.1, 10, 0.01], now: [0.1, 4, 0.01] },
  'reeded_glass.rib-width': { was: [2, 400, 1], now: [2, 800, 1] },
  'reeded_glass.ior': { was: [1, 3, 0.01], now: [1, 2, 0.01] },
  'reeded_glass.bow': { was: [-1, 1, 0.01], now: [-3, 3, 0.01] },
}

/** The manifest with every listed new range put back to the old one. */
export function restoreOldRanges<K extends Pick<KnobDescriptor, 'nodeType' | 'param' | 'min' | 'max' | 'step'>>(manifest: K[]): { kept: K[]; restored: number } {
  let restored = 0
  const kept = manifest.map((k) => {
    const r = RERANGED[`${k.nodeType}.${k.param}`] ?? RERANGED[`*.${k.param}`]
    if (!r || k.min !== r.now[0] || k.max !== r.now[1] || k.step !== r.now[2]) return k
    restored++
    return { ...k, min: r.was[0], max: r.was[1], step: r.was[2] }
  })
  return { kept, restored }
}
