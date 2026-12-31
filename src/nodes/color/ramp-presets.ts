/** The gradient presets: evenly spaced colours, in the groups of the preset menu. */
import type { RampStop } from './ramp-stops'
import { hexColor, makeStops, sameColor } from './ramp-text'

const even = (name: string, colors: string) => {
  const list = colors.split(' ')
  return { name, stops: makeStops(list.map((hex, i) => ({ position: i / (list.length - 1), color: hexColor(hex) }))) }
}

export const RAMP_PRESETS: ReadonlyArray<{ group: string; items: ReadonlyArray<{ name: string; stops: readonly RampStop[] }> }> = [
  {
    group: 'Basic',
    items: [
      even('Black to White', '000000 FFFFFF'),
      even('White to Clear', 'FFFFFFFF FFFFFF00'),
      even('Soft Edges', 'FFFFFF00 FFFFFFFF FFFFFF00'),
      even('Spectrum', 'FF3B30 FFCC00 34C759 32D4F5 5E5CE6 FF2D92'),
    ],
  },
  {
    group: 'Dark to light',
    items: [
      even('Cobalt Drift', '05070D 233B6A 3C6FFF 8CC6FF A9BAD6'),
      even('Violet Ember', '0A0710 2A0F3B 6A1FD1 FF6AD5 F4B9E1'),
      even('Teal Afterglow', '04080A 0F2F3A 1C9FA6 69C0B3 D4EDE1'),
      even('Solar Ember', '100605 3B0F0A 88271A BD5C24 FFD18A'),
      even('Citrus Pulse', '0F0705 3A1E0C 7A3F16 9C521D D6A05C'),
      even('Rose Heat', '120507 3B0A18 A3173F FF4B6E FFC0C8'),
    ],
  },
  {
    group: 'Bright',
    items: [
      even('Sunset', '2B1B6B B5338A FF6F61 FFC371'),
      even('Lagoon', '0B3954 087E8B 3FD0C9 FFF3C4'),
      even('Candy', 'FF5F9E FFB36B FFF07C 7CF5D0 6BB8FF'),
      even('Aurora', '07122E 0E6E6E 41E296 C7F464 7A5CFF'),
      even('Heat', '000000 7A0000 FF4500 FFC800 FFFFFF'),
      even('Viridis', '440154 3B528B 21918C 5EC962 FDE725'),
    ],
  },
]

export const rampPreset = (name: string) => RAMP_PRESETS.flatMap((g) => g.items).find((p) => p.name === name)

/** The preset these stops are, or undefined for the user's own. */
export function rampPresetName(stops: readonly RampStop[]): string | undefined {
  return RAMP_PRESETS.flatMap((g) => g.items).find((p) => p.stops.length === stops.length && p.stops.every((q, i) =>
    stops[i].mid === undefined && Math.abs(q.position - stops[i].position) < 0.002 && sameColor(q.color, stops[i].color)))?.name
}
