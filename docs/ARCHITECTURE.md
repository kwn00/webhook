# Webhook — architecture

Neon grappling-swing speedrun. One procedurally generated city per day (KST),
raced against the ghosts of friends, who send each other their runs as links.
Next.js 16 (App Router) on Vercel, no database.

```
src/game/      deterministic core, shared by browser + server (NO DOM, NO Date in sim)
  constants.ts   physics constants, SIM_VERSION
  rng.ts         sfc32 PRNG + string hash (integer-only)
  day.ts         KST day keys, reset countdown, grace period after midnight
  level.ts       Level / Solid / Anchor / Ring / Checkpoint types + spatial index
  generator.ts   generateLevel(day) / getLevel(day) — pure function of the day
  sim.ts         createSim / step / raycast / autoAimDirection — fixed 120 Hz
  replay.ts      input wire format, simulateRun (times of links + ghost trajectories)
  bot.ts         autopilots (planBot proves courses completable; both run the medal paces)
  pace.ts        medals: four bot runs per course, their times and ghosts
src/client/    browser-only
  types.ts       contracts (RenderFrame, Settings, GhostSpec, HudSnapshot, ...)
  game.ts        Game controller: loop, input, camera, recording, ghosts
  camera.ts      camera follow + screen<->world
  input.ts       pointer / keyboard / touch / gamepad -> sim InputEvents
  assist.ts      touch assist: a tap that would catch nothing becomes auto-aim
  coach.ts       first-run prompts ("let go now")
  demo.ts coast.ts ghost-track.ts  recorded run shown as the hero, flight after the finish, ghost replay
  storage.ts     localStorage: settings, PB per day, remembered detail level, small flags. The only
                 copy of the player's records: when space runs out, received runs go first
  history.ts     record book: best time and medal per city, streak
  pace.ts pace.worker.ts  medal runs, computed in a worker
  rivals.ts      runs received by link, per day; a union, so the order of opening does not matter
  target.ts      the one opponent that matters (next medal or the friend just above), and which ghosts race
  share.ts       system share sheet, clipboard and its fallback, download
  run-trace.ts sections.ts  a run replayed for its picture; its medal per section
  medals.ts      their colours and emoji
  card/          the result card, drawn on a 2D canvas in the browser: ring.ts bends the course
                 into a circle, scene.ts paints it, qr.ts decides what the code can carry.
                 Loaded when the share sheet opens
  clock.ts       server time (a device clock can be a day off)
  wordlist.ts    nickname filter, shared with the link previews
  render/        GameRenderer + createRenderer; gl/ = WebGL2 renderer (see docs/RENDERER.md),
                 canvas2d.ts + layer files = Canvas 2D fallback; governor.ts = dynamic resolution
  audio.ts       AudioEngine (WebAudio synth sfx + generative music)
  identity.ts    anonymous player id + nickname (localStorage)
  i18n.ts        ko / en strings
src/share/       challenge links, shared by browser + server (pure)
  link.ts        a run <-> the record in an address
  aim.ts         the grid of 2046 directions manual aim is snapped to
  address.ts     what an address asks for
  preview-name.ts  names that may stand in the title of a preview
src/components/  React UI (title, HUD, results, share sheet, record book, settings, how-to)
src/app/         Next.js routes: page.tsx (client app shell), c/ (links), og/ (preview pictures), api/time
src/server/      server-only: link previews, rate limit
```

## Determinism contract

Nobody trusts a claimed time. A run is stored and sent as its **input log**; whoever
opens it rebuilds the day's level and re-simulates the inputs with the exact same
`src/game` code. Only `+ - * /`, `Math.sqrt`, `abs/min/max/floor/
round/ceil/imul` are used in the sim path; these are bit-identical across JS
engines. Any physics/generator change must bump `SIM_VERSION`: runs carry their
version, and only the current one is read, so a bump voids the local bests and rivals of
ALL days and every link ever sent. Do it rarely, and collect changes for it. (Changing only the daily look or the medal
table needs no bump, just `npm run test:golden`.)

Input wire format (`replay.ts`): comma-separated ints, per event
`dt,code` or `dt,1,dx,dy` (manual aim offset in world units, |d| <= 4000).
Codes: 0 release, 1 manual press, 2 auto-aim press, 3 respawn-to-safe.
Inputs for tick `t` are applied before step `t`. Tick 0 is the first input
(the timer starts on the first press).

## Gameplay summary

- Hold to grapple (mouse: toward cursor; touch: toward finger, or auto-aim
  setting; Space/J: auto-aim). Release to let go. Rope slowly reels in while
  held (shorter rope = faster swing, angular momentum).
- Hooks that catch a roof edge (top face, or wall within 140 of the top)
  become **ledge zips**: fast reel, vault onto the roof.
- Drones (anchors) are magnetic (36 u hit radius). Billboards, monorails,
  crane jibs, signs are hookable and you can slide on top of them.
- Boost rings: x1.18 speed + 140, once each per run.
- A shot fired while touching a roof kicks the player 640 u/s along the rope, at
  any speed. This is a deliberate technique (touch and re-hook).
- Tops of floating structures are slick: a player at rest slides off the right end.
- A rope never pulls through a solid: it stops reeling in while something is in the way.
- Fall below the street (y > 1500) or press respawn (Q) -> respawn at the last roof
  PASSED (touched or flown over) or checkpoint after 0.4 s. Timer keeps running. A
  press during that time becomes auto-aim and fires as it ends.
- 3 checkpoint gates (split times) + finish gate. Max run 3 minutes.
- Touch: a tap aims at the finger; one that would catch nothing becomes auto-aim.
- Medals: bronze ~47 s, silver ~33 s, gold ~24 s, neon ~17.5 s (medians over 400
  days), at least 7% apart. A medal time is exactly the time of its bot run, which
  races along as a labelled "pace" ghost. The record book lists it next to the friends.
- Target: the slowest run that still beats the player (next medal or the friend just
  above; an open challenge or a watched run the player picked comes first). Its ghost
  runs along, checkpoints compare with it, the results show the gap.

### Course generator

Intro to x = 2000, then patterns from `PATTERNS` (first allowed share of the course,
weight, whether it needs speed, whether it may end the course), checkpoint roofs at
25 / 50 / 75%. Never the same pattern three times in a row; in the second half unused
ones are four times as likely; no cranes, towers or speed lanes right after a
standstill; speed lanes only after 20%, and with a rescue roof before 40%; the last
pattern is a crane, tower or speed lane; no stretch over 4500 u without a ring.
`chainPass` makes sure auto-aim finds a hook ahead from every roof (every 36 u) and
from a dead hang anywhere. Palette, first name and weather are dealt from shuffled
decks, so consecutive days never look alike.

## Game controller API (src/client/game.ts)

```ts
const game = new Game(host: HTMLElement, callbacks: GameCallbacks, settings: Settings, audio?: AudioEngine)
game.load(level)               // phase -> 'ready' (player on start roof)
game.setGhosts(specs: GhostSpec[])
game.restart()                 // back to 'ready' (also R key)
game.setPaused(bool)
game.setSettings(settings)
game.setInputEnabled(bool)     // false while a modal overlay is open; pad buttons then report onMenu
game.setCoaching(bool)         // hud.coach: first-run prompts
game.setDemo(inputs | null, { loop, sound, offsetX })  // a recorded run as the hero: title backdrop, watching runs
game.getHud(): HudSnapshot     // read every animation frame by the HUD
game.phase / game.level / game.rendererKind
game.destroy()
```
`host` is a positioned element the game fills. The Game mounts its own
`<canvas>` inside it (pointer input is taken on the host): a canvas is locked
to its first context type, so switching renderers means a fresh canvas. WebGL
init failure or a context lost for good falls back to Canvas 2D on the spot;
`settings.compatRenderer` forces the fallback. Quality: the frame-time governor
lowers the render resolution first, then the detail: "low", the 2D city in WebGL
("flat"), Canvas 2D ("canvas"). A step that proved itself is remembered on the
device (14 days, 3 for the 2D cities) while the player has not picked a quality.
With Data Saver on, a visitor starts with the 2D city and downloads no 3D assets.

A pause (Esc/P, hidden tab, lost focus, lost WebGL context) drops the rope; on
resume the run stays frozen until the first press or 1.2 s. The release and that
press land on the same tick, so the log stays an exact replay.
Keyboard (handled by Game): Space/J hold = auto-aim grapple, R restart,
Q/Backspace respawn, Esc/P -> `callbacks.onPauseRequest()`.
On finish -> `callbacks.onFinish(result)`; the UI stores `result.inputs` if it is a new best.
Manual aim is snapped to the grid of `share/aim.ts` before it is flown and recorded.

## Renderer API (src/client/render/index.ts)

```ts
const r = createRenderer(canvas, { prefer: 'auto' })   // GameRenderer: WebGL2, or Canvas 2D fallback
r.setLevel(level); r.setQuality('high'|'low'); r.resize(cssW, cssH, dpr)
r.fx(ev: FxEvent)              // particles/flash for sim events
r.render(frame: RenderFrame)   // draws everything incl. world-space HUD bits
r.setResolutionScale(0.5..1)   // dynamic resolution; r.resolutionScale / r.pixelSize
r.destroy()
```
The backing store is capped at 2560x1440 device pixels (bigger HiDPI screens
render at a lower DPR). `render/governor.ts` (`ResolutionGovernor`) watches
frame times while a run is active and steps the resolution scale down
(1 → 0.85 → 0.72 → 0.6) when frames are slow, backs off when that doesn't
help (e.g. a 30 fps cap) and probes back up when frames are fast. Game wires
it; the simulation never depends on it. Canvas raster (not JS) dominates frame
cost: prefer integer-aligned opaque blits and 1px strips over gradients,
scaled/alpha image draws and `'lighter'` compositing (see `render/canvas.ts`).
World: y grows downward, street at y=1500, buildings extend to y=2200.
`camera.x/y` is the world point at screen center, `camera.zoom` CSS px per unit.

### WebGL renderer

`createRenderer(canvas, { prefer, onFatal })` returns a `GameRenderer`: the
WebGL2 renderer (`render/gl`, `kind: "webgl"`) when a probe on a throwaway
canvas succeeds, else the Canvas 2D one (`kind: "canvas2d"`); `prefer` forces
either, and with `"auto"` the URL can too (`?renderer=gl|2d`). Both follow the
API and sizing rules above. It throws `RendererInitError` (`canvasTainted`
tells whether the canvas now holds a WebGL context and must be replaced before
falling back), and `onFatal` fires once if the WebGL context is lost and not
restored within 4 s; a context that does come back is rebuilt transparently.
The WebGL pipeline (light buffer, HDR scene passes, bloom + composite, overlay)
is described in `docs/RENDERER.md`; the core API for its layers is
`src/client/render/gl/README.md`.

## Audio API (src/client/audio.ts)

```ts
const a = new AudioEngine()
await a.unlock()               // on first user gesture
a.setSettings(settings)
a.fx(ev: FxEvent)              // sim events
a.update(speed, hooked, phase) // per frame (wind / rope hum)
a.ui('click'|'hover'|'countdown'|'go'|'pb')
a.startMusic(seed) / a.stopMusic()
a.destroy()
```

## Challenge links

There is no database and no leaderboard. A run leaves the device only inside a link,
`/c/<day>/<record>`; docs/SHARE.md has the format bit by bit and the reasons.

- `encodeRecord(day, run)` packs input log, nickname and player tag into at most 1,800
  characters and checks that the result opens again; null when a run does not fit (then
  only `/c/<day>` is sent). `decodeRecord(day, raw)` replays the run, so a link needs no
  claimed time; it returns `broken`, `outdated` (other `SIM_VERSION`) or `old` (a link
  from the time of the leaderboard) instead of throwing.
- `openLink(pathname, today)` turns any address into a city plus a run or a problem.
  Every address opens the game. A day that is not open yet is `early`: today's city is
  shown and the address is kept until the day comes.
- Records outlive deployments. Never change what an existing one means: a new layout gets
  a new first letter. `tests/share` pins two real ones, `tests/golden.json` the geometry
  of 400 cities.
- Opening somebody's link stores the run as a rival (`webhook:rivals:<day>`). A rival is
  known by the 16-bit tag from their player id, which proves nothing.

## Server (src/app, src/server)

| Path | |
|---|---|
| `/`, `/c/[[...link]]` | the app: a static shell, plus metadata per request for links. Never add `generateStaticParams`, which would store a page per link |
| `/og/<day>/<ms>` | preview picture with the time to beat (no names); immutable |
| `/api/time` | `{ now }`, never cached. Decides which city is today's, whatever the device clock says |
| `/api/*` | 410 `{ ok: false, error: "version" }` for pages from before the database went. Delete two weeks after that release |

Names in links come from strangers. `decodeRecord` applies the nickname rules
(`identity.sanitizeName`, `wordlist.ts`); titles of previews also drop names that look
like an address or pose as a service (`share/preview-name.ts`). Previews are limited to
240 a minute per client and instance (IPv6 by /64).

## Testing

- `npm test` — vitest: core sim/generator/replay/day/rng, golden replays
  (`tests/golden.json`), a static determinism scan of `src/game`, a 120-day
  `planBot` sweep proving every course is completable, links, storage and previews.
- `npm run test:golden` — regenerate golden fixtures. It refuses when physics
  or geometry changed without a `SIM_VERSION` bump (cosmetic changes pass).
- `npm run test:browser` — runs the same replays in Chromium and compares with
  Node bit-for-bit.
- `scripts/render-harness/` — renders real bot runs for visual checks.
- Headless Chromium has no GPU, and `auto` then picks Canvas 2D: add `?renderer=gl` to
  test the WebGL renderer in the real app.
- `tests/client/coach.test.ts` contains a player who does exactly what the prompts say;
  run it after changing prompts or physics.
- `scripts/bot-sweep.ts`, `scripts/viz.ts` — generator tuning tools.
