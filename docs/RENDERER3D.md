# Webhook — the 3D city (`src/client/render/gl/g3`)

The WebGL2 renderer draws the city, the course and the courier as real 3D
geometry with physically based materials, and everything that is light or
effect (sky, rope, reticle, particles, rain, holograms, bloom) with the 2D
layers described in [RENDERER.md](RENDERER.md) on top. The 2D city layers are
still there: they stand in when the 3D assets cannot be loaded, when the device
has no float render targets or refuses one of the shaders, or when it is too
slow even on "low".

## The trick: a shift lens

The simulation is 2D and its collision must be readable to the pixel. So the
camera is built the other way round: the plane z = 0 maps to *exactly* the
pixels the 2D view puts it on (`camera.ts`; tested in `tests/render3d.test.ts`),
and everything behind or in front of it converges towards an eye that sits above
the picture centre. Roofs show their top, streets recede to a horizon, verticals
stay vertical, and rope, particles and reticle need no conversion at all.

World space is the game's: x right, y **down**, z towards the viewer.

```
z  +20 .. -280    collidable buildings: roof surface exactly at `solid.y`
z    0            courier, rope, drones, rings, hook undersides
z -330 .. -482    the street behind the course: four lanes
z -544 .. -814    the block across the street (same storey modules, no collision)
z -1080 .. -6500  five rows of towers with procedural facades, into the haze
```

## Frame

```
world.update     lights, dynamic instances, skinned bodies   (after the 2D layers' update)
shadow map       2048, key light, play plane only ('high')
3D target        RGBA16F + depth, 4x MSAA ('high'): 2D sky, then the scene front to back
resolve          into the scene target of post.ts; the remaining 2D passes, bloom and composite follow
```

One uber-shader (`shaders.ts`) lights everything: GGX, tiling material arrays
box-mapped from object space, windows with rooms behind them, signs from an
atlas, animated LED screens, distant facades. Local lights (signs, lamps, neon,
drones, the courier: up to 96) are binned on the play plane into a 32 x 16 grid
of 128-unit cells; a fragment loops over the 12 strongest of its cell (5 on
low). Tubes are line lights with a representative-point highlight.

Geometry is instanced. Static sets are built once per level (`city.ts`,
`course.ts`), grouped by mesh, 340-unit height band and facing, sorted by x, so
a frame issues one binary-searched range per group. Two kinds of level of detail:
facade modules have a `<name>_far` twin (the same shape without chamfers) for the
block across the street, shadows and "low"; everything else has its triangles
ordered by importance, and a prefix of the index range (`lite`) is the model
without its small fittings. Walls hidden behind a neighbour are not built.
Typical load at 1280x720: 0.7 to 1.0 M triangles and 300 to 400 draws on high.

The courier (`hero.ts`) is a skinned mesh posed from the 2D rig
(`layers/actors-rig.ts`): each joint pair becomes a bone rotation in the body's
own plane, then the body turns 24 degrees out of profile, twists at the
shoulders and swings round through the front when it changes direction. A contour
pass (the body once more, slightly fatter, back faces only, in the primary
colour) keeps it readable in front of anything; its width never drops below
0.8 CSS px. Ghosts are the lighter `hero_lod` as holograms.

## Files

| | |
|---|---|
| `world.ts` | owns the scene, builds a level, poses what moves; the renderer's only entry point |
| `scene.ts` | GPU data, shadow map, target, draw loop |
| `camera.ts` `instances.ts` `lights.ts` `pack.ts` `materials.ts` `look.ts` | projection, instance sets, light grid, mesh pack reader, material table, light and fog per palette and weather |
| `city.ts` `course.ts` `traffic.ts` `hero.ts` | what stands where |
| `assets.ts` `assets.gen.ts` | loading; the generated file list |

## Assets

Everything is made by code in `tools/art` (Blender's Python module, numpy,
Pillow; see its README) and committed under `public/gfx` with content-hashed
names that are cached forever. `materials.ts` and `tools/art/lib/spec.py` mirror
each other. After changing a model or texture run `tools/art/build.py` and
commit `public/gfx` together with `assets.gen.ts`; the tests check that the two
agree and that every model the scene asks for exists.

The title screen stays dark behind a progress line until the assets are there
(at most 9 s); a run never waits. If they arrive after the 2D city was shown,
the switch happens between runs.

`assets.ts` keeps only the mesh pack and the compressed image files. Every
`loadGfx()` decodes fresh bitmaps, and whoever got them hands them back with
`releaseGfx()` as soon as they are on the GPU: decoded they take more than
100 MB. After a lost context the same files are decoded again; nothing is
downloaded twice.

## Quality

| | high | low |
|---|---|---|
| edges | 4x MSAA | 4x MSAA on phone-sized screens, else none |
| shadows, normal maps, room parallax, reflections, rain rings | on | off |
| lights per cell | 12 | 5 |
| chamfers and fittings, far roof clutter, half the traffic lanes | all | reduced |
| pixel budget | 1920 x 1100 | same, DPR 1.5 |

Two governors watch the frame time (`src/client/render/governor.ts`).
`ResolutionGovernor` lowers the internal resolution first. When that is spent
or does not help, `DetailGovernor` asks for "low", and after that for the 2D
city (`GameRenderer.simplify`). A step is taken between runs, or at once when
the game crawls (above 45 ms a frame). "low" is on trial: if it is not clearly
faster, the pace is set by something else, such as a 30 fps power saving mode,
and "high" comes back. The saved setting is never touched: a step lasts for the
visit, or until the player picks a quality.

## Rules that keep the picture honest

- What stands in the lane (z about -40 to 20) is what can be hit. Gates, the
  crane's mast and cables and other scenery stand behind it.
- Side walls next to the lane only carry shallow modules: nothing sticks out
  into a gap further than the wall the courier collides with.
- What glows can be hooked: hook strips end where the solid ends.
- Holograms and the haze over the laser line give way to the courier.
