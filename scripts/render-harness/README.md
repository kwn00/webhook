# Renderer harness

Drives the real canvas renderer (`src/client/render`) outside Next.js so it can
be eyeballed and timed in headless Chromium.

`entry.ts` builds a day's level with `getLevel`, lets `planBot` play it, then
re-steps the recorded inputs with fx enabled and feeds every frame to
`Renderer`: a follow camera like the game's, two ghosts (a second bot run and a
delayed copy of the player, both rebuilt with
`simulateRun(..., { trajectory: true })`) and a manual aim reticle on the next
drone. `run.mjs` bundles it with esbuild, opens it in Playwright and writes
screenshots and timings.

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
| `--bench` | off | time 300 frames at `high` and `low` (first day, every size) |
| `--profile` | off | per-layer raster cost at `high` and `low` (first day, every size) |
| `--out` | `$TMPDIR/webhook-render-harness` | output directory for PNGs and the bundle |

Points are run fractions (`0.5`), event marks found by a pre-pass (`ring`,
`checkpoint1..3`, `finish`, `fast` = first time over 1700 u/s, `low` = lowest
point of the run), a mark plus ticks (`finish+30`), `splash` (a fake fall at the
lowest point; bots rarely fall) or `zip` (a forced ledge zip after the first
ring; bots never hold one).

Output files are named `<day>_<w>x<h>_<point>.png`.

## Bench numbers

`render()` is the CPU time spent recording draw calls. "with raster" adds a
1-pixel `getImageData` after each frame, which forces the canvas to rasterize.
Headless Chromium rasterizes canvas on the CPU, so that column is a pessimistic
upper bound; GPU-backed canvases on real devices are much faster at fills and
scaled blits.

`--profile` brackets every layer call (`backdrop.draw`, `buildings.draw`, ...)
with a 1-pixel readback so each layer is rasterized on its own and prints the
mean ms per frame, most expensive first. The readbacks add overhead, so use it
to compare layers against each other, not against `--bench`.

The harness passes DPR 3 for phone sizes, which the renderer caps at 2 (high)
or 1.5 (low). The game itself hands the renderer DPR <= 1 on `low`, so in-game
low quality is cheaper than the harness `low` numbers.

Useful palette/weather mixes: `2026-12-19` ice/clear, `2026-12-21` toxic/rain,
`2026-12-22` sunset/clear, `2026-12-26` crimson/rain, `2027-01-03` synth/clear,
`2027-01-04` toxic/fog, `2027-01-07` sunset/snow, `2026-12-20` violet/clear.
