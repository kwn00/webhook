# Webhook — architecture

Neon grappling-swing speedrun. One procedurally generated city per day (KST),
global ghost leaderboard. Next.js 16 (App Router) on Vercel, Supabase Postgres.

```
src/game/      deterministic core, shared by browser + server (NO DOM, NO Date in sim)
  constants.ts   physics constants, SIM_VERSION
  rng.ts         sfc32 PRNG + string hash (integer-only)
  day.ts         KST day keys, reset countdown, submit window
  level.ts       Level / Solid / Anchor / Ring / Checkpoint types + spatial index
  generator.ts   generateLevel(day) / getLevel(day) — pure function of the day
  sim.ts         createSim / step / raycast / autoAimDirection — fixed 120 Hz
  replay.ts      input wire format, simulateRun (validation + ghost trajectories)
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
  storage.ts     localStorage: settings, local PB per day, remembered detail level, small flags
  history.ts     record book: best time and medal per city, streak
  pace.ts pace.worker.ts  medal runs, computed in a worker
  target.ts      the one opponent that matters: next medal or the player just above
  challenge.ts   challenge links /c/<day>/<playerId>
  clock.ts       server time (a device clock can be a day off)
  wordlist.ts    nickname filter, shared with the server
  render/        GameRenderer + createRenderer; gl/ = WebGL2 renderer (see docs/RENDERER.md),
                 canvas2d.ts + layer files = Canvas 2D fallback; governor.ts = dynamic resolution
  audio.ts       AudioEngine (WebAudio synth sfx + generative music)
  api.ts         fetch wrappers for /api/* (with time limits)
  identity.ts    anonymous player id + secret token + nickname (localStorage)
  i18n.ts        ko / en strings
src/components/  React UI (title, HUD, results, leaderboard, settings, how-to)
src/app/         Next.js routes: page.tsx (client app shell), c/ (challenge links with previews), api/*
src/server/      server-only: supabase RPC client, run validation, copy detection, rate limits
supabase/migrations/  SQL schema (applied via Supabase MCP)
```

## Determinism contract

The server never trusts a submitted time. A run is submitted as its **input
log**; the server rebuilds the day's level and re-simulates the inputs with the
exact same `src/game` code. Only `+ - * /`, `Math.sqrt`, `abs/min/max/floor/
round/ceil/imul` are used in the sim path; these are bit-identical across JS
engines. Any physics/generator change must bump `SIM_VERSION`: runs are stored per
version, and every page reads the current one only, so a bump empties the boards,
ghosts and local bests of ALL days. (Changing only the daily look or the medal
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
  races along as a labelled "pace" ghost. Bots never appear on the leaderboard.
- Target: the slowest run that still beats the player (next medal or the player just
  above; a challenge link or a watched run the player picked comes first). Its ghost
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
On finish -> `callbacks.onFinish(result)`; the UI submits `result.inputs`.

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
a.ui('click'|'hover'|'countdown'|'go'|'pb'|'submit'|'error')
a.startMusic(seed) / a.stopMusic()
a.destroy()
```

## HTTP API (src/app/api)

All JSON. Day = `YYYY-MM-DD` (KST). `version` = SIM_VERSION.

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/api/leaderboard?day=&limit=&after=` | `after`: ignored, a fresh cache key after the player's own submission | `{ day, version, total, entries: [{ rank, playerId, name, timeMs, finishes, updatedAt }] }` |
| GET | `/api/me?day=&player=` | | `{ rank, timeMs, finishes, total }` (nulls if no run) |
| GET | `/api/ghost?day=&player=&t=<timeMs>&v=<version>` | | `{ playerId, name, timeMs, inputs }` (immutable, cacheable; 404 `not_found` when `t`/`v` don't match the stored best) |
| POST | `/api/runs` | `{ day, version, playerId, token, name, inputs, timeMs }` | `{ ok: true, timeMs, improved, bestMs, rank, total }` or `{ ok: false, error }` |
| GET | `/api/days?limit=` | | `{ days: [{ day, players, best: { name, timeMs } \| null }] }` |
| POST | `/api/name` | `{ playerId, token, name }` | `{ ok: true, known }` (`known: false`: no run of this player yet) or `{ ok: false, error }` |
| GET | `/api/keepalive` | | `{ ok: true }`; daily cron, because Supabase pauses free projects after a quiet week |

Errors (HTTP status): `invalid_request` 400 (413 for bodies > 200 KB),
`invalid_run` 422 (inputs malformed / not finished / too many for the length of the
run), `mismatch` 422 (claimed time != replayed time), `duplicate` 422 (another
player's run), `bad_name` 422, `day_closed` 409, `version` 409, `bad_token` 403,
`rate_limited` 429 (2 s per player), `not_found` 404, `server` 5xx
(503 env missing, 504 upstream timeout, 502 upstream error).
Default limits: leaderboard 50 (1..100), days 14 (1..60).
Cache: leaderboard `s-maxage=5`, days `s-maxage=60`, ghost immutable,
me/runs/errors `no-store`. Days outside FIRST_DAY..tomorrow get 400. Per client and
instance (IPv6 by /64): 240 database reads and 20 submissions a minute.

Validation (`src/server/validate.ts`): rebuild `getLevel(day)`,
`decodeInputs` (canonical integers only), `simulateRun`; must finish and
`finishMs === timeMs`. Falls come from the replay. The stored inputs are the
canonical re-encoding of the events that ran (nothing after the finish).
Only today's course (plus a 15 min grace after reset for yesterday's) accepts
submissions. Nicknames: NFC, invisible/bidi/control chars stripped, combining
marks capped, 2..16 visible characters (`identity.sanitizeName`), and not on the
word list (`wordlist.ts`), both shared by client and server.

Copies (`src/server/copies.ts`): ghosts are public, so a run that would enter the top
20 is compared with the runs there. An identical log, or a path that stays within 8
units of a rival for more than 80% of its moving ticks, is refused as `duplicate`.

## Database (Supabase)

`players(id uuid pk, name, token_hash, created_at, updated_at)` and
`runs(day, version, player_id, time_ms, inputs, finishes, falls, created_at, updated_at; pk(day, version, player_id))`
keeping each player's best per day. RLS on, no table grants to anon;
access only through `security definer` RPC functions. The write RPC
(`webhook_submit_run`) requires a server secret (env `WEBHOOK_SERVER_KEY`,
sha256 stored in `private.server_keys`), so only the validating API route can
write. The server talks to PostgREST with the publishable key
(`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`; sent only as `apikey`).
Migrations: `0001_init.sql` (schema, RPCs, grants), `0002_hardening.sql`
(`runs(version, day)` index for `webhook_days`, default privileges in `public`
no longer auto-granted to anon/authenticated — new tables need explicit grants,
new functions need the explicit revoke/grant pattern from 0001),
`0003_names_and_copies.sql` (`webhook_rename`, `webhook_rivals`,
`webhook_ghost_run`, `players.last_rename_at`). `webhook_ghost` serves the
challenge previews. New functions return at least two columns from `RETURNS
TABLE`: a single one can arrive as plain values.

Banning a player (SQL editor). Keep the players row: without it the next visit creates
it again under the same name. With an impossible token hash every later submission and
rename gets `bad_token`.

```sql
begin;
delete from public.runs where player_id = '<uuid>';
update public.players set name = 'removed', token_hash = repeat('0', 64) where id = '<uuid>';
commit;
```

## Testing

- `npm test` — vitest: core sim/generator/replay/day/rng, golden replays
  (`tests/golden.json`), a static determinism scan of `src/game`, a 120-day
  `planBot` sweep proving every course is completable, and server tests.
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

## Client API modules

`src/client/api.ts`
```ts
export class ApiError extends Error { status: number; code: string }
export interface LeaderboardEntry { rank: number; playerId: string; name: string; timeMs: number; finishes: number; updatedAt: string }
export interface LeaderboardResponse { day: string; version: number; total: number; entries: LeaderboardEntry[] }
export function fetchLeaderboard(day: string, limit?: number, after?: string): Promise<LeaderboardResponse>
export interface MeResponse { rank: number | null; timeMs: number | null; finishes: number; total: number }
export function fetchMe(day: string, playerId: string): Promise<MeResponse>
export interface GhostResponse { playerId: string; name: string; timeMs: number; inputs: string }
export function fetchGhost(day: string, playerId: string, timeMs: number): Promise<GhostResponse>
export interface SubmitRequest { day: string; version: number; playerId: string; token: string; name: string; inputs: string; timeMs: number }
export type SubmitResponse =
  | { ok: true; timeMs: number; improved: boolean; bestMs: number; rank: number; total: number }
  | { ok: false; error: string }
export function submitRun(req: SubmitRequest): Promise<SubmitResponse>   // never throws for 4xx: returns ok:false
export function renamePlayer(req: { playerId: string; token: string; name: string }): Promise<{ ok: true; known: boolean } | { ok: false; error: string }>
export interface DayInfo { day: string; players: number; best: { name: string; timeMs: number } | null }
export function fetchDays(limit?: number): Promise<{ days: DayInfo[] }>
```

`src/client/identity.ts` (browser only, localStorage)
```ts
export interface Identity { playerId: string; token: string; name: string | null }
export function getIdentity(): Identity          // creates + persists uuid + 32-byte hex token on first call
export function setPlayerName(name: string): Identity
export function sanitizeName(raw: string): string // NFC, trim, collapse whitespace, strip control/zero-width chars, max 16 chars
export function isValidName(name: string): boolean // 2..16 chars after sanitize
```

`src/client/storage.ts` (browser only)
```ts
export function loadSettings(): Settings
export function saveSettings(s: Settings): void
export interface LocalBest { timeMs: number; inputs: string; splits: number[]; version: number }
export function getLocalBest(day: string): LocalBest | null
export function saveLocalBest(day: string, best: LocalBest): void
```
