# Image Crop Editor

| Field | Value |
|---|---|
| Figma ID | `1037:11374` |
| React File | `src/components/ImageCropEditor.tsx` |
| React Component | `<ImageCropEditor />` |
| Figma URL | [Open in Figma](https://www.figma.com/design/rkjKvEFljv5OkNzmAIHKVa/Sombra?node-id=1037-11374) |

Replaces the picture in the Image node while cropping. It shows the whole picture, faded outside the crop. Drag inside to move the crop, an edge or corner to resize it.

| Part | Value |
|---|---|
| Outside the crop | the picture at 30% |
| Crop outline | indigo/default, 1px |
| Corners | 6px squares, surface/default with an indigo/default outline |
| Size | full width × the picture's own aspect |

The code draws this itself, so there is no `ds.*` entry and `tokens:audit` does not compare it.
