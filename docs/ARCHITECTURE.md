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
  bot.ts         autopilots used by tests (planBot proves courses completable)
src/client/    browser-only
  types.ts       contracts (RenderFrame, Settings, GhostSpec, HudSnapshot, ...)
  game.ts        Game controller: loop, input, camera, recording, ghosts
  camera.ts      camera follow + screen<->world
  input.ts       pointer / keyboard / touch / gamepad -> sim InputEvents
  storage.ts     localStorage: settings, local PB per day
  render/        Renderer (canvas 2D neon visuals)
  audio.ts       AudioEngine (WebAudio synth sfx + generative music)
  api.ts         fetch wrappers for /api/*
  identity.ts    anonymous player id + secret token + nickname (localStorage)
  i18n.ts        ko / en strings
src/components/  React UI (title, HUD, results, leaderboard, settings, how-to)
src/app/         Next.js routes: page.tsx (client app shell), api/*
src/server/      server-only: supabase RPC client, run validation
supabase/migrations/  SQL schema (applied via Supabase MCP)
```

## Determinism contract

The server never trusts a submitted time. A run is submitted as its **input
log**; the server rebuilds the day's level and re-simulates the inputs with the
exact same `src/game` code. Only `+ - * /`, `Math.sqrt`, `abs/min/max/floor/
round/ceil/imul` are used in the sim path; these are bit-identical across JS
engines. Any physics/generator change must bump `SIM_VERSION`.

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
- Fall below the street (y > 1500) or press respawn (Q) -> respawn at last
  safe roof / checkpoint after 0.4 s. Timer keeps running.
- 3 checkpoint gates (split times) + finish gate. Max run 3 minutes.

## Game controller API (src/client/game.ts)

```ts
const game = new Game(canvas, callbacks: GameCallbacks, settings: Settings, audio?: AudioEngine)
game.load(level)               // phase -> 'ready' (player on start roof)
game.setGhosts(specs: GhostSpec[])
game.restart()                 // back to 'ready' (also R key)
game.setPaused(bool)
game.setSettings(settings)
game.setInputEnabled(bool)     // false while a modal overlay is open
game.getHud(): HudSnapshot     // read every animation frame by the HUD
game.phase / game.level
game.destroy()
```
Keyboard (handled by Game): Space/J hold = auto-aim grapple, R restart,
Q/Backspace respawn, Esc/P -> `callbacks.onPauseRequest()`.
On finish -> `callbacks.onFinish(result)`; the UI submits `result.inputs`.

## Renderer API (src/client/render/index.ts)

```ts
const r = new Renderer(canvas)
r.setLevel(level); r.setQuality('high'|'low'); r.resize(cssW, cssH, dpr)
r.fx(ev: FxEvent)              // particles/flash for sim events
r.render(frame: RenderFrame)   // draws everything incl. world-space HUD bits
r.destroy()
```
World: y grows downward, street at y=1500, buildings extend to y=2200.
`camera.x/y` is the world point at screen center, `camera.zoom` CSS px per unit.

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
| GET | `/api/leaderboard?day=&limit=` | | `{ day, version, total, entries: [{ rank, playerId, name, timeMs, finishes, updatedAt }] }` |
| GET | `/api/me?day=&player=` | | `{ rank, timeMs, finishes, total }` (nulls if no run) |
| GET | `/api/ghost?day=&player=&t=<timeMs>` | | `{ playerId, name, timeMs, inputs }` (immutable, cacheable) |
| POST | `/api/runs` | `{ day, version, playerId, token, name, inputs, timeMs }` | `{ ok: true, timeMs, improved, bestMs, rank, total }` or `{ ok: false, error }` |
| GET | `/api/days?limit=` | | `{ days: [{ day, players, best: { name, timeMs } \| null }] }` |

Errors: `invalid_request`, `invalid_run` (inputs malformed / not finished),
`mismatch` (claimed time != replayed time), `day_closed`, `version`,
`bad_token`, `rate_limited`, `server`.

Validation: rebuild `getLevel(day)`, `decodeInputs`, `simulateRun`; must
finish and `finishMs === timeMs`. Only today's course (plus a 15 min grace
after reset for yesterday's) accepts submissions.

## Database (Supabase)

`players(id uuid pk, name, token_hash, created_at, updated_at)` and
`runs(day, version, player_id, time_ms, inputs, finishes, falls, created_at, updated_at; pk(day, version, player_id))`
keeping each player's best per day. RLS on, no table grants to anon;
access only through `security definer` RPC functions. The write RPC
(`webhook_submit_run`) requires a server secret (env `WEBHOOK_SERVER_KEY`,
sha256 stored in `private.server_keys`), so only the validating API route can
write. The server talks to PostgREST with the publishable key
(`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`).
