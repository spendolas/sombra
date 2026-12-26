# Trig Wave

| Field | Value |
|---|---|
| Figma ID | `1037:11371` |
| React File | `src/components/TrigWave.tsx` |
| React Component | `<TrigWave />` |
| Figma URL | [Open in Figma](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1037-11371) |

The wave drawn at the bottom of the Trig node: input 0 to 2π across, ±1 up and down. It follows Function, Frequency, Amplitude and Phase; the Figma drawing shows Sin at its defaults.

| Part | Value |
|---|---|
| Background | surface/raised, radius/sm |
| Zero line | edge/default, 1px |
| Wave | indigo/default, 1.5px |
| Size | full width × 56px |

The code draws this itself, so there is no `ds.*` entry and `tokens:audit` does not compare it.
