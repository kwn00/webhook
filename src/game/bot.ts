/**
 * Autopilots used by tests and tooling:
 *  - `playBot`: a novice one-button player (touch auto-aim only): holds to
 *    swing, lets go on the upswing, presses again once falling. Its timing is
 *    human-sloppy (seeded jitter on reaction time and release point) and when
 *    it makes no progress for a while it hits respawn, like a person would.
 *    Its finish rate is the proxy for "no soft-locks for one-button players".
 *  - `planBot`: receding-horizon planner that tries several actions every few
 *    ticks and keeps the one whose short rollout gets furthest. Used to prove
 *    every daily course is completable and to estimate a par time.
 */
import { HOOK_RANGE, MAX_RUN_TICKS, TICK_RATE } from "./constants";
import type { Level } from "./level";
import { Rng } from "./rng";
import {
  type InputEvent,
  INPUT_PRESS,
  INPUT_PRESS_AUTO,
  INPUT_RELEASE,
  INPUT_RESPAWN,
  type SimState,
  createSim,
  step,
} from "./sim";

interface Mem {
  hookedFor: number;
  sinceRelease: number;
  slowFor: number;
}

function cloneSim(s: SimState): SimState {
  return { ...s, splits: s.splits.slice(), ringsUsed: s.ringsUsed.slice(), fx: null };
}

/**
 * Heuristic one-button policy. Pushes events for the current tick into `out`.
 * `react`: ticks after a release before pressing again once falling.
 */
function policy(s: SimState, m: Mem, out: InputEvent[], lead: number, react = 8): void {
  const sp = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
  if (s.respawnTimer > 0) {
    if (s.held) out.push({ tick: s.tick, code: INPUT_RELEASE, dx: 0, dy: 0 });
    m.hookedFor = 0;
    return;
  }
  if (!s.held) {
    m.sinceRelease++;
    const falling = s.vy > 60;
    if (s.grounded || (falling && m.sinceRelease > react) || s.y > 1180) {
      out.push({ tick: s.tick, code: INPUT_PRESS_AUTO, dx: 0, dy: 0 });
      m.hookedFor = 0;
      m.slowFor = 0;
    }
    return;
  }
  m.hookedFor++;
  if (s.hooked) {
    m.slowFor = sp < 60 ? m.slowFor + 1 : 0;
    const past = s.x - s.hookX;
    const rising = s.vy < -80;
    const goodAngle = s.vx > 200 && -s.vy > s.vx * 0.45 && -s.vy < s.vx * 1.3;
    const goodRelease = past > s.ropeLen * lead && rising && goodAngle;
    const tooHigh = s.y < s.hookY + 10 && s.vx > 100;
    if (goodRelease || tooHigh || m.hookedFor > 360 || m.slowFor > 90) {
      out.push({ tick: s.tick, code: INPUT_RELEASE, dx: 0, dy: 0 });
      m.sinceRelease = 0;
    }
  } else if (m.hookedFor > 90) {
    out.push({ tick: s.tick, code: INPUT_RELEASE, dx: 0, dy: 0 });
    m.sinceRelease = 0;
  }
}

export interface BotResult {
  events: InputEvent[];
  finished: boolean;
  finishMs: number;
  falls: number;
  ticks: number;
  lastX: number;
}

/** Novice timing: reaction delay after a release (ticks) and spread of the release point. */
const NOVICE_REACT_MIN = 10;
const NOVICE_REACT_MAX = 24;
const NOVICE_LEAD_SPREAD = 0.12;
/** The novice hits respawn after this long without getting further. */
const NOVICE_STUCK_TICKS = 8 * TICK_RATE;
/** Progress (units past the best x so far) that resets the stuck timer. */
const NOVICE_PROGRESS = 40;

export interface PlayBotOptions {
  /** Release point along the upswing as a fraction of the rope (default 0.35). */
  releaseLead?: number;
  maxTicks?: number;
  /** Perfectly repeatable timing (react 8 ticks, exact lead) and no respawns. Default false. */
  precise?: boolean;
  /** Seed for the timing jitter (default: the course seed). */
  seed?: number;
}

export function playBot(level: Level, opts: PlayBotOptions = {}): BotResult {
  const baseLead = opts.releaseLead ?? 0.35;
  const maxTicks = Math.min(opts.maxTicks ?? MAX_RUN_TICKS, MAX_RUN_TICKS);
  const precise = opts.precise ?? false;
  const rng = new Rng(((opts.seed ?? level.seed) ^ 0x6e6f7669) >>> 0);
  let lead = baseLead;
  let react = 8;
  const reroll = (): void => {
    if (precise) return;
    lead = baseLead + rng.range(-NOVICE_LEAD_SPREAD, NOVICE_LEAD_SPREAD);
    react = rng.int(NOVICE_REACT_MIN, NOVICE_REACT_MAX);
  };
  reroll();
  const s = createSim(level, false);
  const m: Mem = { hookedFor: 0, sinceRelease: 999, slowFor: 0 };
  const events: InputEvent[] = [];
  const batch: InputEvent[] = [];
  let bestX = s.x;
  let bestTick = 0;
  while (!s.finished && !s.timedOut && s.tick < maxTicks) {
    batch.length = 0;
    if (s.x > bestX + NOVICE_PROGRESS) {
      bestX = s.x;
      bestTick = s.tick;
    }
    if (!precise && s.respawnTimer === 0 && s.tick - bestTick > NOVICE_STUCK_TICKS) {
      // Going nowhere: give up on this attempt and try again from the last roof.
      batch.push({ tick: s.tick, code: INPUT_RESPAWN, dx: 0, dy: 0 });
      bestTick = s.tick;
      m.hookedFor = 0;
      m.sinceRelease = 999;
      m.slowFor = 0;
    } else {
      policy(s, m, batch, lead, react);
    }
    if (batch.length) reroll();
    for (const e of batch) events.push({ ...e });
    step(level, s, batch.length ? batch : null);
  }
  return { events, finished: s.finished, finishMs: s.finishMs, falls: s.falls, ticks: s.tick, lastX: s.x };
}

type Action = { kind: "keep" } | { kind: "release" } | { kind: "auto" } | { kind: "aim"; dx: number; dy: number };

function candidateActions(level: Level, s: SimState): Action[] {
  const acts: Action[] = [{ kind: "keep" }];
  if (s.respawnTimer > 0) return acts;
  // A ledge zip finishes on its own; letting go mid-zip only to re-grab the
  // same edge looks good to a short rollout but can loop forever.
  if (s.held && s.ledge < 0) acts.push({ kind: "release" });
  acts.push({ kind: "auto" });
  // Aim directly at nearby anchors / floating solids ahead.
  const targets: { x: number; y: number; d: number }[] = [];
  for (const a of level.anchors) {
    if (a.x < s.x - 60) continue;
    if (a.x > s.x + HOOK_RANGE) break;
    const dx = a.x - s.x;
    const dy = a.y - s.y;
    if (dy > -20) continue;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > HOOK_RANGE) continue;
    targets.push({ x: a.x, y: a.y, d });
  }
  for (const so of level.solids) {
    if (so.kind === "building" || so.kind === "tower") continue;
    if (so.x + so.w < s.x - 60 || so.x > s.x + HOOK_RANGE) continue;
    for (const fx of [0.25, 0.75]) {
      const tx = so.x + so.w * fx;
      const ty = so.y + so.h - 2;
      const dx = tx - s.x;
      const dy = ty - s.y;
      if (dy > -20) continue;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > HOOK_RANGE) continue;
      targets.push({ x: tx, y: ty, d });
    }
  }
  // Ledge zips onto roofs ahead (can be below us).
  for (const so of level.solids) {
    if (so.kind !== "building" && so.kind !== "tower") continue;
    if (so.x + so.w < s.x + 40 || so.x > s.x + HOOK_RANGE) continue;
    const tx = Math.max(so.x + 20, Math.min(so.x + so.w - 20, s.x + 200));
    const ty = so.y + 1;
    const dx = tx - s.x;
    const dy = ty - s.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > HOOK_RANGE || d < 60) continue;
    targets.push({ x: tx, y: ty, d });
  }
  targets.sort((p, q) => q.x - p.x);
  for (const t of targets.slice(0, 8)) acts.push({ kind: "aim", dx: Math.round(t.x - s.x), dy: Math.round(t.y - s.y) });
  return acts;
}

function actionEvent(a: Action, tick: number): InputEvent | null {
  switch (a.kind) {
    case "keep":
      return null;
    case "release":
      return { tick, code: INPUT_RELEASE, dx: 0, dy: 0 };
    case "auto":
      return { tick, code: INPUT_PRESS_AUTO, dx: 0, dy: 0 };
    case "aim":
      if (a.dx === 0 && a.dy === 0) return null;
      return { tick, code: INPUT_PRESS, dx: a.dx, dy: a.dy };
  }
}

function rollout(level: Level, s0: SimState, m0: Mem, first: InputEvent | null, horizon: number, lead: number): number {
  const s = cloneSim(s0);
  const m = { ...m0 };
  const batch: InputEvent[] = [];
  const end = s.tick + horizon;
  let firstTick = true;
  const falls0 = s.falls;
  while (!s.finished && !s.timedOut && s.tick < end) {
    batch.length = 0;
    if (firstTick && first) batch.push(first);
    else policy(s, m, batch, lead);
    firstTick = false;
    step(level, s, batch.length ? batch : null);
  }
  if (s.finished) return 1e7 - s.finishMs;
  return s.x + Math.min(s.vx, 1500) * 0.25 - Math.max(0, s.y - 1150) * 0.5 - (s.falls - falls0) * 2500 - (s.respawnTimer > 0 ? 2500 : 0);
}

/** Rollout-score advantage an action needs over "keep" in planBot. */
const SWITCH_MARGIN = 20;

export function planBot(
  level: Level,
  opts: { horizon?: number; interval?: number; maxTicks?: number; releaseLead?: number } = {},
): BotResult {
  const horizon = opts.horizon ?? 150;
  const interval = opts.interval ?? 5;
  const lead = opts.releaseLead ?? 0.3;
  const maxTicks = Math.min(opts.maxTicks ?? MAX_RUN_TICKS, MAX_RUN_TICKS);
  const s = createSim(level, false);
  const m: Mem = { hookedFor: 0, sinceRelease: 999, slowFor: 0 };
  const events: InputEvent[] = [];
  const batch: InputEvent[] = [];
  while (!s.finished && !s.timedOut && s.tick < maxTicks) {
    batch.length = 0;
    if (s.tick % interval === 0 && s.respawnTimer === 0) {
      let best: InputEvent | null = null;
      let bestScore = -Infinity;
      let bestKeep = false;
      for (const a of candidateActions(level, s)) {
        const ev = actionEvent(a, s.tick);
        if (a.kind !== "keep" && !ev) continue;
        // Changing course must beat carrying on by a margin: rollouts assume the
        // policy carries on afterwards, so near-ties can flip-flop forever
        // (e.g. release / re-hook the same ledge zip every few ticks).
        const sc = rollout(level, s, m, ev, horizon, lead) - (a.kind === "keep" ? 0 : SWITCH_MARGIN);
        if (sc > bestScore + 1e-9) {
          bestScore = sc;
          best = ev;
          bestKeep = a.kind === "keep";
        }
      }
      if (bestKeep) policy(s, m, batch, lead);
      else if (best) {
        batch.push(best);
        if (best.code === INPUT_RELEASE) m.sinceRelease = 0;
        else {
          m.hookedFor = 0;
          m.slowFor = 0;
        }
      }
    } else {
      policy(s, m, batch, lead);
    }
    for (const e of batch) events.push({ ...e });
    step(level, s, batch.length ? batch : null);
  }
  return { events, finished: s.finished, finishMs: s.finishMs, falls: s.falls, ticks: s.tick, lastX: s.x };
}
