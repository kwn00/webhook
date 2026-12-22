# Art pipeline

Everything 3D in the game is made here, in code: models with Blender's Python
module (`bpy`), textures with numpy, Pillow and Cycles. `build.py` turns it
into the files under `public/gfx` that `src/client/render/gl/g3` loads.

```
python3.13 -m venv venv && venv/bin/pip install bpy==5.3.1 pillow numpy
venv/bin/python tools/art/build.py            # or --only pack | materials | atlas | rooms
```

Meshes carry the sign atlas coordinates, so when `--only atlas` changes the
layout the pack is rebuilt with it.

## Look

A living neon mega-city at night, grounded and industrial: poured concrete,
tiled facades, painted steel, cables, condensers, wet roofs; real materials
under coloured light. Medium-scale detail (frames, pipes, bolts, seams) with
bevelled edges that catch highlights. Emissive parts are thin and deliberate:
tubes, strips, screens. Everything is original: no real brands, no characters
or designs from existing games or films.

## Space and units

Models are written x right, **y up**, z towards the viewer; the exporter flips
to the game's y-down space. 1 unit = 1 world unit: the courier is about 60
tall, a storey 84. Most models are seen from the front and slightly above,
from 700 to 1000 units away: one unit is 1 to 3 pixels on screen. Detail below
half a unit is wasted; silhouettes and bevels are what reads.

## Modelling (`lib/model.py`)

`Model(name)` + `box / cyl / tube / prism / lathe / sphere / quad / mesh / use`,
then `subdivide(size)` if large faces need per-vertex shading, `paint(fn)` for
albedo variation (dirt, wear, streaks) and `done(...)`, which bakes ambient
occlusion and registers the mesh. Extra keywords of `done` end up in the pack
as `data` (names ending in `_at` are points and get flipped to game space).

A surface is `M(material, colour, kind=, slot=, strength=)`:

- material: a tiling PBR texture (`lib/spec.py` MATERIALS), box-mapped in the
  shader from object space, so models need no uvs
- colour: display-space albedo multiplier; 0.73 grey leaves the texture as painted
- slot: what recolours it. `none`; `tint` / `glow` (per instance); `primary`,
  `secondary`, `accent`, `danger`, `warm` (the day's palette)
- strength 0..1: emission in the slot's colour (0.25 is a clearly lit tube,
  1.0 a lamp you cannot look at). With strength 0 a palette slot tints the paint.
- kind `window`: glass with a parallax room behind it; needs uv 0..1 (`quad`)
- kind `atlas`: textured from the sign atlas; uv from `textures/atlas.json`
- kind `screen`: animated LED screen, uv 0..1
- kind `facade`: far-away buildings, windows generated in the shader

Each module in `models/` exposes `build()`, which registers its meshes. Modules
build in parallel (`--jobs`) and are cached in `.cache/` until their source, the
library or the atlas layout changes.
`lib/preview.py` renders contact sheets with Cycles.

## Textures (`textures/`)

- `materials.build(name)` -> 1536 x 512 image, three 512 px tiling squares side
  by side: albedo (display space) | normal.x, normal.y (y = down the image),
  roughness | height, ambient occlusion, 0. The world size of a repeat is in
  `src/client/render/gl/g3/materials.ts`. `build.py` stores it as 3 x 2 squares
  with each data channel as its own grey plane: WebP halves the resolution of
  colour, which would blur the normals.
- `atlas.build()` -> 2048 x 2048 image + `{name: [u0, v0, u1, v1]}` (v down).
  Top half: signs, posters, shop fronts, decals. Bottom half: eight 2048 x 128
  LED strips that tile horizontally.
- `rooms.build()` -> 1024 x 1024, 4 x 4 rooms seen through a window: a cube room,
  camera one room width in front of the opening, 53.13 degree field of view, the
  picture exactly filling the opening (back wall = middle half).
