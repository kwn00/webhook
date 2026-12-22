# Renderer harness

Drives the real renderers (`src/client/render`: WebGL2 and the Canvas 2D
fallback) outside Next.js so they can be eyeballed and timed in headless
Chromium.

`entry.ts` builds a day's level with `getLevel`, lets `planBot` play it, then
re-steps the recorded inputs with fx enabled and feeds every frame to the
renderer: the game's follow camera (`CameraRig`), two ghosts (a second bot
run and a delayed copy of the player, both rebuilt with
`simulateRun(..., { trajectory: true })`) and a manual aim reticle on the next
drone. `run.mjs` bundles it with esbuild, opens it in Playwright and writes
screenshots and timings. Quality changes resize the renderer the way
`Game.resize` does: device DPR capped at 1 on `low` and 2 on `high` (the
renderer then applies its own pixel budget). Every session gets a fresh
canvas, because a canvas is locked to its first context type.

## Run

The 3D assets are served from `public/gfx` under `http://harness.test/`; `--flat`
draws the 2D city instead (the renderer's `flat` option: no assets are loaded). Every shot prints its draw calls and triangles.

```sh
NODE_PATH=$(npm root -g) node scripts/render-harness/run.mjs \
  --renderer gl \
  --days 2026-12-19,2026-12-21 \
  --sizes 1280x720,844x390,390x844 \
  --bench
```

Options:

| flag | default | meaning |
|---|---|---|
| `--renderer gl\|2d` | `gl` | renderer under test: WebGL2 or the Canvas 2D fallback |
| `--days` | `2026-12-19,2026-12-21` | course days (each has its own palette + weather) |
| `--sizes` | `1280x720,844x390,390x844` | viewports; sizes under 900x500 use DPR 3 like a phone |
| `--points` | `0.04,zip,ring+3,low,splash,checkpoint2,0.62,finish+30` | moments to capture (see below) |
| `--warm <n>` | 90 | frames rendered before each shot so trails, particles and animation are live; fewer is faster on the software GPU |
| `--quality` | `high` | renderer quality for screenshots |
| `--dpr` | 3 under 900x500, else 1 | device pixel ratio of the page |
| `--zoom <f>` | 1 | camera zoom multiplier for close-ups; the camera centres on the player |
| `--at <dx,dy>` | `0,0` | with `--zoom`: look at the player position plus this world offset |
| `--bench` | off | time 300 frames at `high` and `low` (every day and size) |
| `--pace <s>` | off | play `s` seconds in real time at `high` and `low` and report frame pacing (every day and size) |
| `--governor` | off | pace with `ResolutionGovernor` driving `setResolutionScale`; stats cover the second half |
| `--throttle <rate>` | 1 | CPU slowdown for bench/profile/pace (CDP `Emulation.setCPUThrottlingRate`) |
| `--reps <n>` | 1 | repeat bench/profile, keep the best run |
| `--no-shots` | | skip screenshots |
| `--probe` | off | next to every screenshot write `<name>.json`: where the runner, ghosts, drones, rings, checkpoints, collision rects and the street are on screen (CSS px), for readability measurements |
| `--out` | `$TMPDIR/webhook-render-harness` | output directory for PNGs and the bundle |

WebGL only:

| flag | meaning |
|---|---|
| `--ldr` | force the RGBA8 fallback path (as on a GPU without float render targets) |
| `--gldebug` | check `gl.getError()` after every pass (slow); any error fails the run |
| `--layers a,b` | draw only these layers: `sky`, `backdrop`, `buildings`, `structures`, `street`, `props`, `actors`, `particles`, `weather`, `foreground` |
| `--post k=v,...` | override numeric `PostParams` (`src/client/render/gl/post.ts`), e.g. `bloomIntensity=0,vignette=0` |
| `--context-loss [n]` | lose the context (`WEBGL_lose_context`), call the renderer while it is gone, restore it, check the picture is back and nothing was logged, `n` times in a row (default 1); also writes `<day>_<w>x<h>_restored_gl.png` |
| `--alloc` | heap-sample 1200 steady-state frames (`--frames n` for more; CDP sampling heap profiler) and report the bytes per frame allocated under the render loop, by function |
| `--robust [day]` | on the full scene, in a row: quality high -> low -> high three times, the 2D city (`simplify`) and back by picking "low" and "high", a resize storm (degenerate, huge, portrait sizes) and resolution-scale changes, a level change to `day` (default: the next listed day) and back three times, the phases ready / running / finished, a real fall and respawn (the bot's inputs are cut mid-air), and `--frames n` frames of play (default 3000). After each step nothing may have been logged, the picture must be back and texture / target memory where it was. Use a small viewport (`--sizes 480x270 --dpr 1`): the software GPU is slow and none of this depends on resolution |

Canvas 2D only:

| flag | meaning |
|---|---|
| `--profile` | per-layer raster cost at `high` and `low` (every day and size) |
| `--skip <layer.method,...>` | turn renderer layer calls into no-ops, e.g. `post.draw,buildings.draw` |

Points are run fractions (`0.5`), event marks found by a pre-pass (`ring`,
`checkpoint1..3`, `finish`, `fast` = first time over 1700 u/s, `low` = lowest
point of the run), a mark plus ticks (`finish+30`), `splash` (a fake fall at the
lowest point; bots rarely fall), `zip` (a forced ledge zip after the first
ring; bots never hold one), `ready` (phase "ready": the runner idle on the
start roof before the first press), `title` (the same under the title screen's
drifting attract camera), `storm` (WebGL, rain days: the clock jumps to the
next lightning strike and the shot is taken at its peak, 30% into the run) or
`demo` (40% into the run with the phase "ready", as when a recorded run plays
behind the title).

Output files are named `<day>_<w>x<h>_<point>_<gl|gl-ldr|2d>.png`, so the two
renderers can be compared moment by moment: everything collidable must be in
the same place in both.

The run exits with status 1 when the page logged an error (a shader that did
not compile, a GL error under `--gldebug`, an exception caught inside the
renderer) or a check failed.

Phone-class check (what the perf QA used): `--sizes 844x390 --dpr 3 --pace 15
--throttle 4 --no-shots`; desktop: `--sizes 1920x1080 --dpr 2 --pace 15 --no-shots`.

## Bench numbers

WebGL (`--renderer gl`): headless Chromium runs WebGL on SwiftShader, a
software GPU. Pictures are correct, GPU time is not: judge the **JS ms per
frame** (time inside `render()`: all the draw-call recording a real device
also pays) and the counters printed next to it: draw calls, batch quads,
instances, lights, texture MB and render-target MB. "with software-GPU sync"
adds a 1-pixel `readPixels` and is only useful for spotting a layer that got
drastically more expensive to rasterize.

Canvas 2D (`--renderer 2d`): `render()` is the time spent inside `render()`:
recording draw calls, plus any raster Chrome does mid-frame (it flushes large
recordings early, so at big canvas sizes most of the raster lands here).
"with raster" adds a 1-pixel `getImageData` after each frame, which forces
the canvas to rasterize. "renderer CPU" is the CPU time the renderer process
used per frame (from CDP `SystemInfo.getProcessInfo`): it is not inflated by
other load on the machine, so it is the number to compare between code
versions on a shared box; use `--reps 3`. Headless Chromium rasterizes canvas
on the CPU (no GPU in CI-like sandboxes), so raster numbers are a pessimistic
stand-in for GPU-backed canvases, but close to CPU-rasterized ones (iOS
Safari's canvas, software fallbacks).

`--pace` runs a requestAnimationFrame loop with the game's fixed-step
accumulator and reports rAF deltas (avg/p50/p95/p99/max, frames over 25 ms and
34 ms): real frame pacing including raster and compositing. Combine with
`--throttle 4` or `6` for slow phones. (With WebGL the deltas are dominated by
the software GPU.)

`--profile` brackets every Canvas 2D layer call (`backdrop.draw`,
`buildings.draw`, ...) with a 1-pixel readback so each layer is rasterized on
its own and prints the mean ms per frame, most expensive first. The readbacks
add overhead, so use it to compare layers against each other, not against
`--bench`.

`--alloc` renders one frame object over and over with only the clock moving
(plus a recycled fx event every 20 frames), after a 600-frame warm-up, with
the sampling heap profiler on at a 128-byte interval. Anything it reports was
allocated by the renderer in steady state; the target is nothing.

Software canvas cost model (measured in this headless Chromium, 3840x2160):
an integer-aligned 1:1 blit at globalAlpha 1 is the cheapest per pixel
(~0.3 ns/px), as is a 1px-wide vertical strip stretched over a rectangle
(each row is a solid span). Gradient fills, filtered (scaled or sub-pixel)
image draws, globalAlpha < 1 on images and 'lighter' compositing each cost
5-20x more per pixel. The Canvas 2D renderer is written around that (see
`src/client/render/canvas.ts`).

Useful palette/weather mixes: `2026-12-19` ice/rain, `2026-12-20` synth/clear,
`2026-12-22` crimson/fog, `2026-12-23` toxic/rain, `2026-12-25` toxic/clear,
`2026-12-26` sunset/clear, `2026-12-28` violet/clear, `2026-12-29` ice/snow,
`2026-12-30` synth/fog, `2027-01-04` synth/snow.
