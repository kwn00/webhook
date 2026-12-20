# Renderer harness

Drives the real canvas renderer (`src/client/render`) outside Next.js so it can
be eyeballed and timed in headless Chromium.

`entry.ts` builds a day's level with `getLevel`, lets `planBot` play it, then
re-steps the recorded inputs with fx enabled and feeds every frame to
`Renderer`: the game's follow camera (`CameraRig`), two ghosts (a second bot
run and a delayed copy of the player, both rebuilt with
`simulateRun(..., { trajectory: true })`) and a manual aim reticle on the next
drone. `run.mjs` bundles it with esbuild, opens it in Playwright and writes
screenshots and timings. Quality changes resize the renderer the way
`Game.resize` does: device DPR capped at 1 on `low` and 2 on `high` (the
renderer then applies its own pixel budget).

## Run

```sh
NODE_PATH=$(npm root -g) node scripts/render-harness/run.mjs \
  --days 2026-12-19,2026-12-21 \
  --sizes 1280x720,844x390,390x844 \
  --bench
```

Options:

| flag | default | meaning |
|---|---|---|
| `--days` | `2026-12-19,2026-12-21` | course days (each has its own palette + weather) |
| `--sizes` | `1280x720,844x390,390x844` | viewports; sizes under 900x500 use DPR 3 like a phone |
| `--points` | `0.04,zip,ring+3,low,splash,checkpoint2,0.62,finish+30` | moments to capture (see below) |
| `--quality` | `high` | renderer quality for screenshots |
| `--dpr` | 3 under 900x500, else 1 | device pixel ratio of the page |
| `--bench` | off | time 300 frames at `high` and `low` (every day and size) |
| `--profile` | off | per-layer raster cost at `high` and `low` (every day and size) |
| `--pace <s>` | off | play `s` seconds in real time at `high` and `low` and report frame pacing (every day and size) |
| `--governor` | off | pace with `ResolutionGovernor` driving `setResolutionScale`; stats cover the second half |
| `--throttle <rate>` | 1 | CPU slowdown for bench/profile/pace (CDP `Emulation.setCPUThrottlingRate`) |
| `--reps <n>` | 1 | repeat bench/profile, keep the best run |
| `--skip <layer.method,...>` | | turn renderer layer calls into no-ops, e.g. `post.draw,buildings.draw` |
| `--no-shots` | | skip screenshots |
| `--out` | `$TMPDIR/webhook-render-harness` | output directory for PNGs and the bundle |

Points are run fractions (`0.5`), event marks found by a pre-pass (`ring`,
`checkpoint1..3`, `finish`, `fast` = first time over 1700 u/s, `low` = lowest
point of the run), a mark plus ticks (`finish+30`), `splash` (a fake fall at the
lowest point; bots rarely fall) or `zip` (a forced ledge zip after the first
ring; bots never hold one).

Output files are named `<day>_<w>x<h>_<point>.png`.

Phone-class check (what the perf QA used): `--sizes 844x390 --dpr 3 --pace 15
--throttle 4 --no-shots`; desktop: `--sizes 1920x1080 --dpr 2 --pace 15 --no-shots`.

## Bench numbers

`render()` is the time spent inside `render()`: recording draw calls, plus any
raster Chrome does mid-frame (it flushes large recordings early, so at big
canvas sizes most of the raster lands here). "with raster" adds a 1-pixel
`getImageData` after each frame, which forces the canvas to rasterize.
"renderer CPU" is the CPU time the renderer process used per frame (from CDP
`SystemInfo.getProcessInfo`): it is not inflated by other load on the machine,
so it is the number to compare between code versions on a shared box; use
`--reps 3`. Headless Chromium rasterizes canvas on the CPU (no GPU in CI-like
sandboxes), so raster numbers are a pessimistic stand-in for GPU-backed canvases,
but close to CPU-rasterized ones (iOS Safari's canvas, software fallbacks).

`--pace` runs a requestAnimationFrame loop with the game's fixed-step
accumulator and reports rAF deltas (avg/p50/p95/p99/max, frames over 25 ms and
34 ms): real frame pacing including raster and compositing. Combine with
`--throttle 4` or `6` for slow phones.

`--profile` brackets every layer call (`backdrop.draw`, `buildings.draw`, ...)
with a 1-pixel readback so each layer is rasterized on its own and prints the
mean ms per frame, most expensive first. The readbacks add overhead, so use it
to compare layers against each other, not against `--bench`.

Software canvas cost model (measured in this headless Chromium, 3840x2160):
an integer-aligned 1:1 blit at globalAlpha 1 is the cheapest per pixel
(~0.3 ns/px), as is a 1px-wide vertical strip stretched over a rectangle
(each row is a solid span). Gradient fills, filtered (scaled or sub-pixel)
image draws, globalAlpha < 1 on images and 'lighter' compositing each cost
5-20x more per pixel. The renderer is written around that (see
`src/client/render/canvas.ts`).

Useful palette/weather mixes: `2026-12-19` ice/clear, `2026-12-21` toxic/rain,
`2026-12-22` sunset/clear, `2026-12-26` crimson/rain, `2027-01-03` synth/clear,
`2027-01-04` toxic/fog, `2027-01-07` sunset/snow, `2026-12-20` violet/clear.
