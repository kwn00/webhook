# WebGL2 renderer — core API for layer authors

`docs/RENDERER.md` says what the picture should be. This file says how to draw
it: what the core gives a layer, the conventions every layer follows, and how
to look at your work. The exact types live in `frame.ts`; every core file
starts with a usage comment.

```
renderer.ts   GLRenderer: sizing, context loss/restore, the pass loop
frame.ts      Pass, Layer, RenderCtx, FrameCtx
view.ts       camera -> view transforms, visible rect, culling, world <-> screen
theme.ts      GLTheme (palette as floats + derived colours), Rgb, mixHex, parseColor
lights.ts     light list + light buffer
post.ts       HDR scene target, bloom, composite, shockwaves / flash / kick
core/
  context.ts    GLState (state cache, counted draws), Caps, Stats, Blend
  shader.ts     Program, Programs (rc.programs), #include resolution
  chunks.ts     GLSL chunks, FULLSCREEN_VS, BATCH_VS / BATCH_FS
  batch.ts      SpriteBatch (rc.batch)
  atlas.ts      Atlas (rc.atlas), Region, SkylinePacker
  text.ts       TextCache (rc.text), textStyle
  texture.ts    Texture, RenderTarget
  mesh.ts       Mesh: static and instanced geometry
  frameblock.ts the per-frame uniform block
layers/       sky, backdrop, buildings, structures, street, props, actors,
              particles, weather, foreground (draw order inside every pass)
```

Every layer in `layers/` is one main file plus helpers (`actors-rig.ts`,
`buildings-kit.ts`, ...); each main file's header comment says what it draws
in which pass.

## A frame

```
render(frame)
  view.setCamera, Frame uniform block upload, batch/text/atlas housekeeping
  layer.update(f)   for every layer    advance animation, particles
  layer.light(f)    for every layer    f.lights.point(...) / box(...)
  light buffer      ambient clear + additive light sprites, 1/4 resolution
  scene target      for pass in SKY FAR BACK WORLD ACTORS FX FRONT:
                      for every layer: layer.draw(f, pass)
  post              bloom -> composite to the canvas
  OVERLAY           for every layer: layer.draw(f, Pass.OVERLAY)
```

`draw` is called for every pass; return early from the ones you do not use.
Before each `draw` call the core resets the batch (gain 1, alpha blend, unlit,
standard program), sets the batch view to the play plane (`view.world`; CSS px
`view.screen` in OVERLAY) and sets premultiplied blending. Nothing a layer
changes on the batch or on blending leaks into the next layer.

| pass | for | space you usually draw in |
|---|---|---|
| SKY | sky dome, full screen | full-screen shader |
| FAR | megastructures, skylines, far traffic | `view.plane(...)` |
| BACK | back buildings, checkpoint beams, masts | world / plane 0.8-0.9 |
| WORLD | buildings, structures, street, drones, rings | world |
| ACTORS | ghosts, rope, player | world |
| FX | particles | world |
| FRONT | near weather, foreground, speed lines | `view.screen` / plane > 1 |
| OVERLAY | text labels, aim reticle: after post, crisp, LDR | `view.screen` (or world) |

## Layer lifecycle

```ts
export class Props implements Layer {
  init(rc: RenderCtx) {}                  // programs, textures, meshes. Keep rc.
  setLevel(level: Level, theme: GLTheme) {}  // per-level geometry, atlas sprites, colours
  resize(rc: RenderCtx) {}                // rc.sizes changed
  setQuality(q: Quality) {}
  fx(ev: FxEvent, t: number) {}           // sim event; t = time of the last frame
  update(f: FrameCtx) {}                  // once per frame
  light(f: FrameCtx) {}                   // once per frame
  draw(f: FrameCtx, pass: Pass) {}        // once per pass
  dispose() {}
}
```

Order of calls after construction and after every context restore:
`init` -> `setQuality` -> `resize` -> `setLevel` (when a level is loaded), then
frames. `setLevel` always comes after `init`, and the shared atlas has just
been emptied, so that is where sprites are (re)painted. The layers of the 2D city
(`CITY_2D` in `renderer.ts`) go through this only when they are about to be drawn
and are disposed when the 3D city takes over, so `init` may follow `dispose` on
the same object.

`RenderCtx` is long-lived (`gl`, `st`, `caps`, `batch`, `programs`, `atlas`,
`text`, `post`, `lights`, `view`, `sizes`, `stats`, `quality`, `theme`,
`level`). `FrameCtx` is the same object plus `t`, `dt`, `time`, `frame` (the
`RenderFrame`), `level`, `pass`, `speed01`, `speedSmooth`, `danger`, `alive`.

## Coordinate spaces

- **World**: play-plane units, y down, street at `STREET_Y = 1500`.
  `screenCss = (world - camera) * zoom + centre + shake`.
- **Screen**: CSS px, origin top-left. One CSS px is `view.dpr` device px.
- **Plane**: a parallax plane with its own units (see below).

`View` (`f.view`):

| | |
|---|---|
| `world`, `screen` | view transforms for `batch.setView` / a `uniform vec4` |
| `plane(out, fx, fy, refX, refY, scale)` | view transform of a parallax plane |
| `planeRect(out, ...)` | visible rect of that plane `[x0, y0, x1, y1]` |
| `x0 y0 x1 y1` | visible world rect (already grown by the shake) |
| `overlaps(x, y, w, h, margin)`, `near(x, y, margin)` | culling |
| `sx sy` / `wx wy` | world <-> CSS px |
| `px(n)` | world units spanning n CSS px (line widths that ignore zoom) |
| `density` | device px per world unit (pick texture resolution) |
| `camX camY zoom shakeX shakeY cssW cssH pixelW pixelH dpr` | raw values |

A view transform is a `Float32Array(4)` `[sx, sy, ox, oy]`:
`clip = p * (sx, sy) + (ox, oy)`.

**Parallax planes.** `view.plane(out, 0.3)` scrolls at 30% of the camera's
motion (0 = fixed to the screen, 1 = play plane, above 1 = foreground).
`fy` can differ from `fx` (skylines usually want `fy` near 1 so tall screens
do not expose their feet). The plane follows `ref + (camera - ref) * factor`,
so `ref` is the camera position where plane units line up with world units:
with `refY = 1000` a plane point at y = 1500 sits on the street line while the
camera is at y = 1000. Plane x for a far layer runs from about
`-viewWidth` to `COURSE_LENGTH * fx + viewWidth`. Planes scale with the camera
zoom (`scale` multiplies it). Keep one scratch `Float32Array(4)` per plane as
a field; never allocate it per frame.

## Colour, HDR, blending

- Colours are authored in display space: a sprite drawn with palette colours
  at gain 1 comes out on screen as those colours (the tone curve is the
  identity up to 0.8 and compresses 0.8..1 slightly; grade is neutral).
- Take colours from the theme, never from `level.palette`: the renderer builds
  the theme from `dangerSafe(level.palette)` (neon moved clear of the street's
  red) and `theme.haze` / `skyHaze` / `fog` are the muted *air* colours, not
  the palette's neon haze (see `theme.ts`).
- Brightness above 1 is "hot": it feeds bloom (threshold 1.0, soft knee) and
  the tone curve rolls it off to white. Set it with the batch's **gain**, or
  by writing values above 1 in a custom shader.

| what | gain | notes |
|---|---|---|
| ordinary surfaces, text, UI | 1 | never blooms |
| soft wide glows (`glow`, `glowLine`) | 0.3 - 1.2 | additive; alpha does the rest |
| neon line / tube | 2.3 - 3.2 | hot core, coloured halo from bloom; roof lines 2.6, long hook spans 2.5 |
| hot core (runner's visor and core, rope, sparks, drone eye) | 3.2 - 5 | blooms hard, reads as white |
| a dark pocket behind something that must read on any sky (runner, drones) | 1, not additive | `glow(x, y, r, 0x000000, 0.5)` before its light |
| distant lights, windows | 1 - 1.6 | must not out-shine the play plane |

  Large or crowded additive effects add up: a soft glow of 0.6 over a bright
  sky is already at the bloom threshold, and thirty sparks inside one hoop
  fill it in to a white ball. Keep bursts hollow and their gains moderate
  (see the ring burst in `layers/particles.ts`), and keep long lines cooler
  than short ones.

  Use the **base** palette colour (`theme.primary`) for hot things: the tone
  curve whitens the core and bloom keeps the hue in the halo. The `*Hot`
  variants are for LDR places (OVERLAY, Canvas art) where nothing blooms.
  Bloom shares its energy between a tight glow and a wide haze; a thin line
  carries little energy, so pair it with a `glowLine` underlay when it needs
  a wide soft halo (see `layers/buildings.ts`).
- **Premultiplied alpha everywhere**: blend is `ONE, ONE_MINUS_SRC_ALPHA`.
  A fragment outputs `vec4(rgb * a, a)`. **Additive** is the same blend with
  alpha 0: `vec4(rgb * a, 0)`. The batch does both from its `additive` state,
  so normal and additive sprites share a draw call. Never use straight alpha:
  it makes dark fringes. Canvas sources are uploaded premultiplied for you.
- Every scene-pass fragment shader ends with
  `fragColor = sceneOut(premultipliedColour);` (chunk `scene_out`). On float
  targets it is a no-op; on the RGBA8 fallback it applies the tone curve
  per sprite so hot colours still whiten.
- OVERLAY is LDR straight to the canvas: no bloom, values clamp at 1.

## Lighting

Lit surfaces show `albedo * (ambient + lights)`; emissive things are unlit.
Every emissive object should also register a light so it tints what is near.

```ts
light(f: FrameCtx) {
  f.lights.point(x, y, 240, f.theme.secondary, 1.0);          // radius in world units
  f.lights.box(cx, cy, halfW, 0, 150, f.theme.primary, 0.7);  // a sign, a roof edge, a rail
  f.lights.global(0.4, 0.4, 0.5);                             // lightning: light everywhere this frame
}
```

- Falloff is a smooth quadratic reaching zero `radius` from the point (or from
  the box). A box wider than the view is a horizontal band (street glow).
- Intensity 1 at the centre adds the light's colour once; with the theme's
  `*Lit` albedos that is roughly 3x the unlit brightness. Typical: drones 1,
  player 0.9, roof lines 0.38, bursts 2-3 for a fraction of a second. Walls
  stay dark whatever shines on them (the facade shader soft-caps a lit wall at
  about half brightness): light tints a play-plane solid, it never turns it
  into a bright slab.
- Lit sprites: `batch.lit(1)` with `theme.buildingLit` / `buildingTopLit` /
  `decorLit` / `metalLit` / `metalDarkLit`, or `litAlbedo(color, theme.ambient)`
  for your own. Those albedos are the palette colour divided by the ambient,
  so a surface no light reaches shows exactly the palette colour.
- Custom shader: `#include <light>` then `rgb = lit(albedo, 1.0)` or
  `sceneLight()` (fragment stage), `sceneLightAt(uv)` anywhere.
- The buffer is 1/4 resolution (1/6 on low) and screen-aligned: lights are
  soft and do not cast shadows. At most 256 lights per frame (96 on low);
  `add` culls against the view and returns false when it dropped the light.
  Lights live on the play plane; convert a plane position with `view` first.

## SpriteBatch (`f.batch`)

Colours are `0xRRGGBB` plus alpha; `theme.primary.hex` etc. Sizes are in the
current view's units; `batch.px` is one device pixel in those units.

```ts
const b = f.batch;
b.mode(1, 0, 1);                       // gain, additive, lit: sticky until changed
b.gradient(x, y, w, h, th.buildingTopLit.hex, 1, th.buildingLit.hex, 1);
b.mode(1, 1, 0);
b.glowLine(x0, y, x1, y, 34, th.primary.hex, 0.4);   // wide soft halo
b.mode(3, 1, 0);
b.line(x0, y, x1, y, f.view.px(2.2), th.primary.hex); // hot core
```

| call | draws | quads |
|---|---|---|
| `sprite(r, x, y, w, h, rgb, a)` | atlas region, top-left anchored | 1 |
| `stamp(r, x, y, ax, ay, scale, rgb, a)` | region at natural size around an anchor (labels) | 1 |
| `spriteRot(r, cx, cy, w, h, angle, rgb, a)` | centred, rotated; negative w/h mirror | 1 |
| `spriteQuad(r, x0..y3, rgb, a)` | region over four free corners | 1 |
| `texRect(x, y, w, h, u0, v0, u1, v1, rgb, a)` | explicit uvs of `setTexture(tex)` (scrolling/tiling) | 1 |
| `rect(x, y, w, h, rgb, a)` | solid rectangle | 1 |
| `gradient(...)` / `gradientH(...)` | vertical / horizontal two-colour gradient | 1 |
| `quad(x0..y3, rgb0, a0, ... rgb3, a3)` | free quad, colour per corner (perimeter order) | 1 |
| `line(x0, y0, x1, y1, width, rgb, a, feather)` | anti-aliased round-capped line | 1 |
| `glowLine(x0, y0, x1, y1, width, rgb, a, falloff)` | soft line fading over width/2 | 1 |
| `dashedLine(..., width, dash, gap, phase, rgb, a)` | dashes; animate `phase` | 1 per dash |
| `circle(x, y, r, rgb, a, feather)` | anti-aliased disc | 1 |
| `ring(x, y, r, thickness, rgb, a, feather)` | anti-aliased ring | 1 |
| `arc(x, y, r, thickness, a0, a1, rgb, a)` | part of a ring | 2-64 |
| `glow(x, y, r, rgb, a, falloff)` / `glowEllipse(x, y, rx, ry, ...)` | soft radial glow | 1 |
| `ribbonBegin(glow, falloff)`, `ribbonPoint(x, y, width, rgb, a)`, `ribbonEnd()` | polyline with per-point width and colour (trails, scarves, rope) | 1 per segment |

State: `gain(g)`, `additive(a)`, `lit(l)`, `mode(gain, additive, lit)`,
`reset()`, `setView(view4)`, `setTexture(tex)`, `setProgram(p | null)`,
`flush()`.

Cost model: a quad is 36 typed-array writes, no allocation, no GL call.
Shapes (everything but `sprite*` / `texRect`) are computed in the fragment
shader and need no texture, so they never break a batch. A draw call happens
when the texture, program or view changes, when a custom draw or uniform
change needs ordering, after 8192 quads, and at the end of the scene and of
the overlay. To keep draw calls low: put sprites in the shared atlas, group
what uses another texture/program/view together, and do not alternate.
Lines thinner than a device pixel fade out instead of aliasing.

**Custom batch program** (your fragment shader on batch geometry):

```ts
init(rc) {
  this.holo = rc.programs.create("hologram", BATCH_VS, `
    #include <batch_frag>      // vUv, vColor, uTex, batchColor(), Frame block, light
    #include <scene_out>
    out vec4 fragColor;
    void main() {
      float row = gl_FragCoord.y / (uCamera.w * 3.0) + uClock.x * 1.5;
      fragColor = sceneOut(batchColor() * (0.6 + 0.4 * step(0.5, fract(row))));
    }`);
}
draw(f) {
  f.batch.setProgram(this.holo);   // flushes what was queued, in order
  f.batch.circle(...);
  f.batch.setProgram(null);
}
```

`layers/actors.ts` uses exactly this for the ghosts.

## Atlas sprites (`rc.atlas`)

One shared texture (2048 wide, grows to 4096 high, trilinear, 2 px padding)
for everything Canvas-painted, so sprites from all layers batch together.

```ts
setLevel(level, theme) {
  this.drone = this.rc.atlas.add(64, 30, (g, w, h) => {   // painter units, origin top-left
    g.fillStyle = theme.palette.secondary; ...
  }, 3);                                                  // 3 texels per unit
}
draw(f) { f.batch.stamp(this.drone, x, y, 0.5, 0.5); }
```

- The atlas is emptied right before every `setLevel`: add sprites there (not
  in `init`), and do not keep Regions across levels.
- Size sprites for the largest zoom they are seen at: `scale ~= view.density`
  at the closest camera (about 2-3 on a phone).
- When the atlas is full, `add` returns `atlas.white` and logs once.
- `atlas.white` is a solid white region (for textured programs).
- Need another texture (a big tiling noise, a skyline strip)? Create a
  `Texture` yourself in `init`/`setLevel` (`Texture.fromSource(st, canvas,
  { wrap: "repeat", mipmaps: true })`) and draw it with `batch.setTexture` +
  `texRect`. Dispose it in `dispose` and before re-creating it in `setLevel`.

## Text (`f.text`)

```ts
const TAG = textStyle(11, 700);              // module constant: styles are keyed by identity
const r = f.text.get(ghost.name, TAG);       // cached; no allocation on a hit
f.batch.stamp(r, sx, sy, 0.5, 1, 1, color, 0.9);   // r.w / r.h are CSS px
```

Glyphs are white (tint with the sprite colour), rasterized at the device
pixel ratio, in any script the browser can shape (Korean works). Draw them in
OVERLAY at scale 1 for crisp text. The cache holds about 160 strings and
drops the least recently used; call `get` every frame instead of keeping the
Region. World-space signage that should bloom belongs in the atlas instead
(paint the text into a sprite in `setLevel`).

## Custom shaders

```ts
this.prog = rc.programs.create("skyline", VS, FS);   // no #version / precision: added for you
```

- Order inside a custom draw: set uniforms first, bind textures last. `Program.u*`
  setters flush the batch, and a batch flush rebinds texture unit 0.
- Never copy atlas `Region` uv values into static buffers and assume the atlas
  keeps its size: it can grow while other layers add sprites. The core re-runs
  every `setLevel` once when that happens, so build from Regions in `setLevel`
  (not `init`) and you are safe.
- `#include <chunk>`: `frame`, `view`, `light`, `noise`, `sdf`, `tone`,
  `dither`, `scene_out`, `batch_frag` (see `core/chunks.ts`). Each lands once.
- Defined for you: `VERTEX` / `FRAGMENT`, `HDR` (float scene target),
  `LIGHT_RANGE`; plus anything passed as `defines`.
- The `Frame` block needs no setup: `uWorld`, `uScreen`, `uTarget`,
  `uCamera`, `uClock` (x time, y dt, z speed 0..1, w quality), `uVisible`,
  `uAmbient`, `uFog`.
- Vertex inputs use `layout(location = n)`.
- Uniforms: `prog.u1f / u2f / u3f / u4f / u1i / u3fv / u4fv(name, ...)` and
  `prog.sampler(name, unit)` once. Setting a uniform flushes the batch first,
  so ordering is preserved. Texture units 0-6 are yours
  (`st.bindTexture(unit, tex.handle)`); unit 7 is the light buffer.
- Draw: full screen = `FULLSCREEN_VS` + `prog.use(); st.drawFullscreen()`;
  geometry = a `Mesh`. Both flush the batch first and are counted in stats.
- Blending for your own draws: `st.setBlend(Blend.NONE)` for opaque
  full-screen passes and solid geometry (cheaper), `Blend.MULTIPLY` to tint
  or darken what is already there, `Blend.PREMULT` (the default) otherwise.
  The core restores premultiplied blending before the next layer.

```glsl
#include <view>
#include <noise>
#include <scene_out>
in vec2 vUv; out vec4 fragColor;
uniform vec3 uTop; uniform vec3 uBottom;
void main() {
  vec3 c = mix(uBottom, uTop, vUv.y) + 0.02 * fbm(fragWorld() * 0.002);
  fragColor = sceneOut(vec4(c, 1.0));
}
```

## Static and instanced geometry

Per-level geometry is built once in `setLevel` and drawn with one call.

```ts
setLevel(level, theme) {
  const boxes: number[] = [];                       // x, y, w, h, shade per instance
  for (...) boxes.push(x, top, w, h, rng.next());   // seeded from level.seed
  this.mesh?.dispose();
  this.mesh = new Mesh(this.rc.st, { instances: {
    data: new Float32Array(boxes), stride: 20,
    attribs: [{ loc: 1, size: 4, offset: 0 }, { loc: 2, size: 1, offset: 16 }] } });
}
draw(f, pass) {
  if (pass !== Pass.FAR) return;
  f.st.setBlend(Blend.NONE);
  this.prog.u4fv("uView", f.view.plane(this.viewT, 0.3, 0.85, 0, 1000));
  this.mesh.drawInstanced();                        // or (count, first) for the visible span
}
```

Without `vertices` the base geometry is a unit quad (`layout(location = 0) in
vec2 aCorner`, 0..1). Sort instances by x and keep the offsets of the visible
span to draw only that range. A dynamic instance buffer (`dynamic: true`,
`setInstances(data, count)`) suits GPU particles: write a preallocated
Float32Array each frame and upload once. `layers/backdrop.ts` is the complete
example; `lights.ts` uses a dynamic one.

## Post effects a layer can drive (`rc.post`)

```ts
post.shockwave(x, y, 260, 16, 0.5);   // world pos, final radius, displacement, seconds (8 at once)
post.flash(theme.accent, 0.2);        // full-screen additive flash, decays in ~0.3 s
post.kick(0.005);                     // chromatic aberration impulse
post.params.reflection = 0.3;         // wet-street mirror below STREET_Y (set per level)
```

`post.params` holds the whole look (bloom, tone curve, grade, vignette, grain,
chroma); tuning it is the post engineer's job, in `post.ts`.

## Talking to other layers (`rc.env`, `rc.particles`)

Layers never import each other. Two shared services cover what they need:

- `f.env` (`Environment` in `frame.ts`): `lightning` (0..1, written by Sky),
  `wind` (world units/s, written by Weather), `wetness` and `fog` (0..1, set by
  the core from `level.weather`). Read them freely: the scarf and smoke lean
  with the wind, wet roofs glint, lit things pop on lightning.
- `f.particles.emit(kind, x, y, vx, vy, life, size, color, gain)`
  (`ParticleSink`, `ParticleKind` in `frame.ts`): spawn sparks, smoke, dust,
  droplets, ripples... from any layer; the Particles layer simulates and draws
  them in the FX pass. Zero allocation, safe to call hundreds of times a frame;
  when the pool is full the oldest particle goes. Read it from `f` each time
  (do not cache it in `init`).

## Quality tiers

`rc.quality` / `setQuality(q)`: `low` keeps the composition and halves the
cost: about half the particles and instances, cheaper shaders (`uClock.w` is
1 on high, 0 on low), no secondary effects. The core already does its part
on low: DPR cap 1.5, 4 bloom levels with lighter filters (5 / 5 / 4 fetches
instead of 13 / 13 / 9) and no streak, coarser light buffer, 96 lights, no
grain / aberration / reflection.

Budgets (mid phone): about 60 draw calls and 1.5 ms of JS per frame in
total; texture memory about 48 MB on phones, 96 MB on desktop, targets
included. The ten layers together use about 49 draw calls on the heaviest
day (rain) on high and 40 on low; 13 and 8 of those are the bloom chain and
the composite, 2 the light buffer.

## Context loss

When the context is lost the core disposes every layer and drops the whole
RenderCtx; when it comes back it creates new layer objects and runs the
lifecycle again from `init`. So:

- create every GPU object in `init` or `setLevel`, never lazily at module
  scope or in a constructor;
- keep no GPU object in module-level variables;
- `dispose` must free what you created and must not throw (it also runs
  while the context is lost, when GL calls are no-ops);
- everything a layer needs must be rebuildable from `level` + `theme`.

## Do / don't

- No allocation in `update` / `light` / `draw`: no arrays, objects, closures,
  template strings, `for...of` over Maps, `subarray`. Preallocate typed arrays
  and scratch objects as fields; grow them in `setLevel`.
- Cull to the view (`view.overlaps`, `view.near`, or a sorted range).
- GL state: go through `st` (`useProgram` via `prog.use()`, `bindTexture`,
  `setBlend`, `bindFramebuffer`) and draw through `Mesh` / `st.draw*` /
  the batch. Raw `gl.bindTexture`, `gl.useProgram`, `gl.blendFunc`,
  `gl.viewport` desync the cache and break other layers. Never enable depth,
  stencil, scissor or culling. Raw `gl.uniform*` is fine after `prog.use()`
  (call `st.flush()` first if the batch may hold quads for that program).
- Never read back from the GPU (`readPixels`, `getError`, `finish`).
- Never throw from `draw`. A layer that cannot draw draws nothing.
- Deterministic looks: seed from `level.seed` / `solid.style` with `Rng`;
  `Math.random` only for transient effects.
- Collision truth: draw solids, drones, rings and the player exactly where
  the level and the `RenderFrame` put them.

## Looking at your layer

```sh
NODE_PATH=$(npm root -g) node scripts/render-harness/run.mjs \
  --renderer gl --days 2026-12-19,2026-12-21,2027-01-07 --sizes 1280x720,844x390 \
  --points 0.04,zip,ring+3,low,splash,checkpoint2,finish+30 --gldebug --out /tmp/shots
```

- `--layers sky,backdrop` draws only those layers; `--zoom 3 --at 200,-150`
  is a close-up around the player; `--quality low`; `--ldr` forces the RGBA8
  path; `--post bloomIntensity=0` tunes post parameters.
- Points beyond fractions and marks: `ready` (idle on the start roof), `title`
  (the attract camera behind the title screen), `storm` (the peak of a
  lightning strike on a rain day), `splash`, `zip`. `--warm 12` renders fewer
  warm-up frames per shot (faster on the software GPU; trails are colder).
- `--gldebug` checks `gl.getError()` after every pass and fails the run on
  any error; shader compile errors print the numbered source.
- `--bench` prints JS ms per frame, draw calls, quads, instances, lights and
  texture / target MB. `--alloc` heap-samples a steady loop and lists what
  allocated. `--context-loss 3` loses and restores the context three times.
  `--robust` runs everything else a session does to a renderer (quality
  switches, resizes, level changes, phases, a fall, a long run) and checks
  for errors, a lost picture and memory creep.
- `--probe` writes `<shot>.json` next to every screenshot: the screen
  positions of the runner, drones, rings, collision rects and the street.
  Measure with it when you touch anything a player has to read: a drone or a
  roof line should stand at 3:1 or more against what is behind it.
- `--renderer 2d` renders the same moments with the Canvas 2D renderer: use
  it to check that collidable things line up.
- WebGL runs on a software GPU in the headless browser: pictures are right,
  GPU timings mean nothing. Judge JS time, draw calls and overdraw.

Always open the screenshots.
