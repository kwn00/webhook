# Webhook — WebGL2 renderer

The in-game picture is drawn by `src/client/render/gl` (WebGL2). City, course and
courier are 3D geometry: see [RENDERER3D.md](RENDERER3D.md). This document is
about everything around it (sky, light effects, particles, weather, post) and
about the 2D city that stands in when 3D is not available. The older
Canvas 2D renderer (`src/client/render/canvas2d.ts` + its layer files) stays as
the compatibility fallback. Both implement `GameRenderer`
(`src/client/render/index.ts`); `createRenderer(canvas, opts)` picks one:
Canvas 2D also where WebGL runs on the CPU (the browser refuses
`failIfMajorPerformanceCaveat`, or the renderer's name is SwiftShader, llvmpipe,
Basic Render Driver...), because there even the 2D city takes 100 ms a frame in
WebGL and 17 ms in Canvas 2D. `?renderer=gl` forces WebGL all the same, which any
test of the game in headless Chromium needs.

Rendering is purely cosmetic: nothing here may touch `src/game` or influence the
simulation. Transient visual randomness may use `Math.random`; anything that
should look the same every time a day is loaded (building looks, sign text,
skyline) must be seeded from `level.seed` / `solid.style` with `Rng`.

## Goals

1. **Look**: a rain-slick neon megacity at night with real depth and light —
   HDR bloom, coloured light spilling onto surfaces, volumetric haze, deep
   parallax, an animated character, weather that feels wet and alive. It must
   read as a finished commercial game, not a vector prototype.
2. **Readability first**: the collision truth is always obvious (see "Art
   direction → Readability contract").
3. **60 fps on phones**: everything on the GPU, few draw calls, no per-frame
   allocation, bounded texture memory, graceful `low` quality tier, dynamic
   resolution via `setResolutionScale`.
4. **Robust**: survives WebGL context loss/restore (`onContextLost` tells the
   game at once, so that it can pause; `onFatal` when 4 s of a visible page did
   not bring the context back), never throws from `render()`, falls back to
   Canvas 2D when WebGL2 is not usable.

## Frame pipeline

```
lights      layers register lights for this frame  -> light buffer (1/4 res)
scene       HDR colour target (RGBA16F; RGBA8 fallback), internal resolution
            passes in order: SKY, FAR, BACK, WORLD, ACTORS, FX, FRONT
post        bloom (downsample/upsample chain) -> composite: tone map, palette
            colour grade, street reflection, shockwave distortion, chromatic
            aberration, vignette, grain, dither -> default framebuffer
overlay     crisp LDR pass after post: text labels, aim reticle
```

- Colours are authored in display (gamma) space. Values above 1.0 are "hot":
  they feed bloom and roll off to white in the tone mapper. A sprite drawn with
  plain palette colours (<= 1) must come out on screen as that colour.
- Blending is premultiplied alpha everywhere (`ONE, ONE_MINUS_SRC_ALPHA`).
  Additive drawing is the same blend with alpha 0, so normal and additive
  sprites share one batch.
- Lighting: lit surfaces (building bodies, structures, rooftop props, the
  character's dark parts) multiply their albedo by `ambient + lightBuffer`.
  Emissive things (windows, neon, drones, rope, particles) are unlit and hot.
  Every emissive object should also register a light so it tints what is near.
- World space: y grows downward; street (death line) at `STREET_Y = 1500`;
  buildings extend to y = 2200; courses are ~27,000 units long.
  `screenCss = (world - camera) * zoom + center + shake`.

## Module map (`src/client/render/gl`)

```
renderer.ts     GLRenderer implements GameRenderer: canvas sizing (DPR caps,
                pixel budget, resolution scale), context loss/restore, layer
                list, pass loop
frame.ts        Layer interface, Pass enum, RenderCtx (long-lived), FrameCtx
view.ts         camera -> clip matrices (with parallax), visible world rect,
                culling helpers, world<->screen
theme.ts        GLTheme: palette colours as linear-free float RGB + derived tints
lights.ts       per-frame light list + light buffer
post.ts         bloom + composite + screen effects (shockwaves, flash, chroma)
g3/             the 3D scene (docs/RENDERER3D.md)
core/           context/state cache, programs + GLSL chunks, textures, render
                targets, meshes (static + instanced), SpriteBatch, atlas, text
layers/         one file (plus helpers) per layer, drawn in this order per pass:
                sky, backdrop, buildings, structures, street, props, actors,
                particles, weather, foreground
README.md       the core API reference (written with the core; keep it current)
```

`backdrop`, `buildings`, `structures` and `foreground` draw the 2D city. While
the 3D city is on screen or on its way they do not exist: `renderer.ts` runs
their `init` and `setLevel` when the 2D city is about to be drawn (`raise2d`) and
disposes them when the 3D one takes over (`drop2d`). That saves 24 MB, and about
200 ms at every page load and every change of the day.

Layer contract (see `frame.ts` for the exact types):

```ts
interface Layer {
  init(rc: RenderCtx): void;                 // create GPU resources; also runs after context restore
  setLevel?(level: Level, theme: GLTheme): void;  // build per-level static geometry/textures
  resize?(rc: RenderCtx): void;
  setQuality?(q: Quality): void;
  fx?(ev: FxEvent, t: number): void;         // sim events
  update?(f: FrameCtx): void;                // animation state, particles (once per frame)
  light?(f: FrameCtx): void;                 // f.lights.add(...) before the light buffer renders
  draw(f: FrameCtx, pass: Pass): void;       // called for every pass; ignore the ones you do not use
  dispose(): void;
}
```

Rules for layers:
- No per-frame allocations (no array/object/closure/string creation in
  `update/light/draw`); reuse typed arrays and scratch objects.
- Cull to the view. Static geometry lives in static or instanced buffers
  uploaded at `setLevel`, not rebuilt per frame.
- Use the shared batch/atlas/shaders from `core/`; a layer may add its own
  programs and textures but must create them in `init` (context restore) and
  free them in `dispose`.
- Respect `quality`: `low` keeps the composition but drops cost (fewer
  particles/instances, cheaper shaders, no secondary effects).
- Never throw from `draw`; never read back from the GPU.
- Pose and effects follow the `PlayerView`, whatever the phase: on the title a
  recorded run plays while no run is on. A step no velocity explains
  (`teleported` in `render/motion.ts`: respawn, restart, the loop of that run)
  makes everything that trails behind the runner start afresh.

## Art direction

**Setting**: a vertical neon megacity (Seoul-flavoured: Korean signage such as
노래방, PC방, 편의점, 치킨, 24시, 호텔, 오락실, 네온, 웹훅) at night. The daily
`level.palette` drives every colour (`primary` = player/rope/roof edges,
`secondary` = drones/signs, `accent` = rings/checkpoints, `haze`, sky top and
bottom, window colours); `level.weather` is clear, rain, fog or snow.

**The palette is tuned before it is drawn** (`gl/theme.ts`), so that a frame
is never one colour and never the colour of the street:
- `dangerSafe(palette)` (applied by the renderer) moves neon colours that sit
  within 18 degrees of hue of the danger red just clear of it: crimson's
  primary becomes hot pink, sunset's secondary magenta. Saturation and
  brightness are kept.
- `theme.haze` (and everything derived from it: `skyHaze`, `fog`, the sky's
  horizon glow, the fog between skylines, the back row) is *air*, not neon:
  the palette's haze at about 60% of its saturation and 76% of its value,
  turned out of the red and away from the primary (and, where there is room,
  the secondary) hue. The six days end up with six different airs: synth
  purple, toxic teal, sunset orchid, ice steel blue, crimson ember brown,
  violet indigo. Fog days drain a third more colour ("milky"); snow keeps it.

**Readability contract** (never break):
- Collision solids are the darkest, crispest shapes on the play plane. Roof
  edges (the top face of buildings/towers, plus the top 140 units of their
  walls = ledge-zip zone) carry a bright `primary` neon line. The underside of
  billboards, signs, monorail tracks and crane jibs (the main hook surfaces) is
  the brightest part of those objects.
- Drones (anchors) are `secondary` and unmistakable; in hook range they pulse.
  A palette's secondary can sit on the hue of its own air (ice, synth, sunset),
  so a drone does not rely on colour: it is drawn like the runner, light on
  dark on anything, with a soft dark pocket behind it, a continuous status hoop
  never thinner than ~1.4 CSS px under the spinning segments and an eye never
  smaller than ~2 CSS px. (Measured over 54 phone frames per day, hoop against
  the sky around it: at least 2.9:1 at the 10th percentile on the palest day,
  ice in snow, 3.5:1 or more on the others.)
- Boost rings and checkpoints are `accent`.
- The street is deadly: one fixed danger red (`#ff2448`) every day; nothing
  else on screen uses that red (see `dangerSafe` above). Fog thins out over
  the street and the ground haze takes the beam's colour, so the red stays red
  on pale days too.
- The player is the hottest moving thing on screen and the first thing the eye
  finds, on a phone too (see "The courier"). Roof lines and hook strips are
  bright but cooler (gain about 2.5) than the runner's visor, core and rope.
- Hook undersides are thin bright strips. A long span (monorail, crane jib)
  has a dark girder, a narrow halo and a cooler core: a line of light, never a
  slab that floods the bloom.
- Value hierarchy: play-plane walls are the darkest, crispest shapes (a wall
  lit by neon is soft-capped at about half brightness); the back row behind
  them sinks 74% into the air colour (lighter, flatter); the skylines behind
  that are lighter still.
- Background layers have lower contrast and saturation with distance
  (atmospheric perspective) and never out-shine play-plane highlights. Decor
  that does not collide (rooftop clutter, back buildings, foreground) must be
  impossible to mistake for a platform.
- Everything collidable is drawn exactly where the simulation has it.

**Depth stack** (back to front; parallax factor relative to the play plane):
sky dome (stars, nebula/cloud, striped sun or moon, aurora on some palettes,
lightning on rain days) → megastructures (0.06) → far/mid/near skylines
(0.14/0.28/0.5) with fog between them, flying traffic, sweeping searchlights,
distant holo-ads → back buildings right behind the play plane (0.8–0.9, dim) →
play plane (1.0) → sparse blurred foreground (1.3+: cables, antennas, rain
close to the lens).

**Light and atmosphere**: emissive HDR cores with wide soft bloom; neon tints
nearby walls and roofs through the light buffer; height haze thickening
towards the street; wet surfaces; subtle film grain and vignette; chromatic
aberration and speed lines that grow with speed.

**Life**: windows flicker and switch, signs buzz, billboards animate, drones
bob and scan, steam rises from roofs, traffic flows far below and far away,
rain splashes on rooftops, snow drifts, fog banks roll.

**The courier** (player): a small stylised runner — dark body with `primary`
neon trim, glowing visor, a long luminous scarf that streams behind — fully
procedurally animated: idle, run and slide on roofs, swing (arm on the rope,
legs trailing by angular velocity), ledge zip, airborne tuck/flip, land squash,
fall dissolve, respawn beam-in. The rig is designed 46 world units tall and
drawn at 1.32x (about 61 units: ~55 CSS px on a 720p desktop, ~30 on a phone),
scaled about the soles on a roof and about the collision centre in the air, so
feet stay on the surface and the rope hand on the rope; collision is untouched.
It is built to separate from any background: a soft dark pocket behind it, a
two-lobe primary halo, a white-leaning hot outline never thinner than ~1.5 CSS
px, then visor, chest core and scarf (primary to secondary) as the hottest
accents. Ghosts are holographic copies at 1.1x in their own colour; their name
tags and bodies fade out where they would cover the runner.

**Feedback**: hook attach = sparks + pulse + rope snap wave; ring = shockwave
distortion + radial streaks; checkpoint = gate flash; fall = red glitch;
finish = fireworks/confetti; landing = dust + light ripple; high speed =
afterimages. All driven by `FxEvent`s and player state. Bursts are hollow
(rings, streaks) with moderate gains: the runner flies through their centre
and must stay visible there. A ring burst keeps a lane clear along the
runner's flight line (no streak is thrown down it, the flare lies across it),
and on fog and snow days, where additive light over a pale sky reaches white
much sooner, ring and checkpoint bursts run at 60% gain. Lightning is told by the sky (lit cloud deck,
bolt) with lit surfaces, skyline and rain answering quietly: exposure +10%,
scene light about x2, no full-screen flash.

## Quality tiers and budgets

| | high | low |
|---|---|---|
| DPR cap | 2 | 1.5 |
| pixel budget | 2560x1440 | same |
| scene target | RGBA16F | RGBA8 if needed |
| bloom | full chain, 13/13/9-tap filters, streak | 4 levels, 5/5/4-tap filters, no streak |
| light buffer | on | on (cheaper) or ambient only |
| particles/instances | 100% | ~50% |
| secondary effects (reflection, foreground, aberration, grain) | on | off |

The table is about the passes around the city; the 3D city has its own in
[RENDERER3D.md](RENDERER3D.md#quality), with the memory of the whole picture.
With the 2D city in its place: <= ~60 draw calls and <= ~1.5 ms of JS per frame
on a mid phone, textures under 40 MB. Measured on the rain day (the heaviest),
844x390 @ DPR 2: 49 draw calls and about 0.4 ms JS on high (textures 36.5 MB +
targets 14.8 MB), 40 and 0.3 ms on low (28.4 MB + 3.5 MB at DPR 1).

Where a phone GPU's time goes, in texture samples per output pixel (it cannot
be timed in the harness, see Testing): the post chain is the largest part,
about 11 on high (prefilter 3.3, downsamples 1.1, streak 0.5, upsamples 3,
composite 2 to 4 plus the mirror below the street) and about 5 on low; then
the air (sky, three skyline planes with their mist, weather fog and mist,
street haze: 8 to 10, each one to three fetches over most of the screen);
then the facades (one fetch, about half the screen). `low` renders a quarter
of the pixels on a phone and spends about half as much on each.

The bloom halo is sized against the world, not the glass: its two lobes are
nominal on a 720p desktop (camera zoom 0.9) and shrink with the zoom down to
60% on phones, where the camera is zoomed out to about half that scale.

## Testing

`scripts/render-harness/run.mjs --renderer gl|2d` renders real bot runs in
headless Chromium (WebGL runs on SwiftShader there: correct pictures, but its
timing says nothing about real GPUs — judge JS time and draw-call counts).
Besides run fractions and event marks it has points for the moments that are
easy to forget: `ready` (idle on the start roof), `title` (the attract
camera), `demo` (a run shown while the phase is "ready"), `storm` (the peak of a
lightning strike), `splash`, `zip`.
`--probe` writes where the runner, drones, rings, collision rects and the
street are in every shot, so readability can be measured instead of argued
(contrast of a roof line or a drone against what is behind it); `--robust`
runs quality switches, the step to the 2D city and back, a resize storm, level
changes, the phases, a real fall and respawn and a long run, checking for errors,
a lost picture and GPU memory creep. See `scripts/render-harness/README.md`.
