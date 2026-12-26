# Radius

**Figma Collection:** Radius (`VariableCollectionId:106:33`)
**Modes:** Single mode (no dark/light variant)
**Usage:** Corner radius on cards, buttons, inputs, handles

## Token Table

| Variable | Figma ID | Value (px) | Tailwind Class | Match |
|---|---|---|---|---|
| radius/xs | `336:7` | 2 | `rounded-xs` | ✅ |
| sm/4 | `106:34` | 4 | `rounded-sm` | ✅ |
| md/8 | `106:35` | 8 | `rounded-md` | ✅ |
| lg/12 | `106:36` | 12 | `rounded-lg` | ✅ |
| full/9999 | `106:37` | 9999 | `rounded-full` (9999px) | ✅ |

Tailwind reads these from the generated `--radius-*` values in `src/index.css`.

## Usage Map

| Component | Token | Value | Tailwind | Match |
|---|---|---|---|---|
| Handle | full/9999 | 9999px | `rounded-full` | ✅ |
| Node Card | md/8 | 8px | `rounded-md` | ✅ |
| Float Slider thumb | full/9999 | 9999px | `rounded-full` | ✅ |
| Float Slider track | full/9999 | 9999px | `rounded-full` | ✅ |
| Enum Select | sm/4 | 4px | `rounded-sm` | ✅ |
| Palette Item | sm/4 | 4px | `rounded-sm` | ✅ |
| Zoom Bar | sm/4 | 4px | `rounded-sm` | ✅ |
| Floating Preview | md/8 | 8px | `rounded-md` | ✅ |

## Notes

- `lg/12` was 10 until 2026-12-26. Modals, the colour picker and the Nodes panel use it.
- `full/9999` (9999px) is used for all circular elements (handles, slider thumbs/tracks).
- All radius properties across all 22 components are bound to V2 collection variables (`106:*`).

## Parity: ⚠️ 3/4 exact match, 1 minor discrepancy (sm/4: 4px vs ~6px)
