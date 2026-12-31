# Gradient Editor

## Overview

| Field | Value |
|---|---|
| Figma ID | set [`1064:11497`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11497); `Selected=false` [`111:949`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=111-949), `Selected=true` [`1064:11448`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11448) |
| Figma Page | Components (Molecules, Row 3) |
| Type | COMPONENT_SET |
| Variants | `Selected` = `false` (nothing selected: colours as text) or `true` (a stop is selected: its colour and place) |
| Design data | `111:949` in `tokens/sombra.ds.json` (the key stays the `Selected=false` variant) |
| React File | `src/components/ColorRampEditor.tsx` |
| Used by | Color Ramp [`123:1824`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=123-1824) and Gradient [`441:880`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=441-880) templates |

## Parts

Top to bottom, 168 px wide, gap `spacing/sm` (6).

| Part | Figma | Size | In code |
|---|---|---|---|
| Preset select | [`354:9`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=354-9) (Select Frame) | 28 high | `ds.enumSelect.trigger` |
| Track | [`111:933`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=111-933) | 168 x 42 | `ds.gradientEditor.track` |
| Bar | [`111:932`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=111-932) | 168 x 32, 5 from the top, 1 px `edge/default` outside | `ds.gradientEditor.bar` |
| Pin | [`1064:11409`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11409) | 11 x 42, 2 px white inside | `ds.gradientEditor.pin` |
| Selected pin | [`1064:11456`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11456) | same, with a 3 px `indigo/default` ring | `ds.gradientEditor.pinSelected` |
| Midpoint | [`1064:11485`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11485) | 8 x 8, turned 45 degrees | `ds.gradientEditor.mid` |
| Row | [`111:938`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=111-938) | 28 high, gap `spacing/xs` (4) | `ds.gradientEditor.row` |
| Colours as text | [`1064:11417`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11417) | fills the row | `ds.copyPasteField.field` |
| Copy icon | [`1064:11419`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11419) | 24 wide, icon 14 | `ds.copyPasteField.copyInside` |
| Reverse, Space evenly, Delete stop | in the rows | 28 x 28, icon 14 | `ds.segmented.segment` (`RowButton`) |
| Stop colour | [`1064:11487`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11487) | fills the row | `ds.colorSwatch.chip` |
| Position | [`1064:11489`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11489) | 52 x 28 | `ds.gradientEditor.position` |
| Label row | [`1064:11435`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11435) | 2 px above | `ds.gradientEditor.labelRow` |
| Interpolation name | [`1064:11437`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11437) | | `ds.gradientEditor.labelValue` |
| Interpolation buttons | [`1064:11438`](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1064-11438) | three equal, 28 high, gap `spacing/2xs` (2) | `ds.segmented.segment`, `segmentActive` |

Only in code: the ghost pin, the tip and the preset menu's group titles (`pinGhost`, `tip`, `presetGroup`).

## What the audit skips, and why

| Part | Skipped | Reason |
|---|---|---|
| `bar` | fill, stroke, width, overflow | the gradient is the user's; the outline is a ring; the width comes from the track |
| `mid` | radius, width, height | fixed 1.5 px corner; Figma reports the box of the turned square (11 px) |
| `position`, `field`, `chip` | layout, align (`chip` also justify) | Figma needs auto layout to place text; code uses an input or a button |
| `position` | width | 52 px is in the part's `extra`, which the audit does not read |
| `field` | right padding | room for the copy icon, added in code |
| `copyInside` | text colour, height | the colour sits on the icon; the height comes from the row |
| `chip` | fill, text colour | the stop's colour, and the ink that reads on it |
| `labelRow` | top padding | it is in the part's `extra`, which the audit does not read |
| `labelValue` | text | the text style comes from the label row |
