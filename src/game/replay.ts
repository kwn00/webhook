/**
 * Input recording format + headless replay. The same code validates runs on
 * the server and rebuilds ghost trajectories in the browser.
 *
 * Wire format: comma-separated integers, one group per event:
 *   deltaTick, code            (0 = release, 2 = auto-aim press, 3 = respawn)
 *   deltaTick, 1, dx, dy       (manual press with aim offset)
 * deltaTick is relative to the previous event (the first is absolute).
 */
import { AIM_CLAMP, MAX_EVENTS, MAX_RUN_TICKS } from "./constants";
import type { Level } from "./level";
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

export const MAX_INPUT_STRING = 120_000;

export function encodeInputs(events: readonly InputEvent[]): string {
  const out: number[] = [];
  let last = 0;
  for (const e of events) {
    out.push(e.tick - last, e.code);
    if (e.code === INPUT_PRESS) out.push(e.dx, e.dy);
    last = e.tick;
  }
  return out.join(",");
}

/** Parse + validate. Returns null for anything malformed. */
export function decodeInputs(str: string): InputEvent[] | null {
  if (typeof str !== "string" || str.length > MAX_INPUT_STRING) return null;
  if (str.length === 0) return [];
  // Canonical integers only (no leading zeros, no "-0"), so a run has exactly one encoding.
  if (!/^(0|-?[1-9]\d*)(,(0|-?[1-9]\d*))*$/.test(str)) return null;
  const nums = str.split(",").map(Number);
  const events: InputEvent[] = [];
  let i = 0;
  let tick = 0;
  while (i < nums.length) {
    if (events.length >= MAX_EVENTS) return null;
    const dt = nums[i++];
    const code = nums[i++];
    if (!Number.isSafeInteger(dt) || dt < 0 || code === undefined) return null;
    tick += dt;
    if (tick >= MAX_RUN_TICKS) return null;
    if (code === INPUT_PRESS) {
      if (i + 1 >= nums.length) return null;
      const dx = nums[i++];
      const dy = nums[i++];
      if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) return null;
      if (Math.abs(dx) > AIM_CLAMP || Math.abs(dy) > AIM_CLAMP) return null;
      events.push({ tick, code: INPUT_PRESS, dx, dy });
    } else if (code === INPUT_RELEASE || code === INPUT_PRESS_AUTO || code === INPUT_RESPAWN) {
      events.push({ tick, code, dx: 0, dy: 0 });
    } else {
      return null;
    }
  }
  return events;
}

export interface RunResult {
  finished: boolean;
  timedOut: boolean;
  /** Ticks simulated. */
  ticks: number;
  finishMs: number;
  falls: number;
  splits: number[];
  ringsUsed: number;
}

/** Group events by tick and feed them into the simulation. */
export class InputFeeder {
  private idx = 0;
  private batch: InputEvent[] = [];
  constructor(private readonly events: readonly InputEvent[]) {}
  /** Events for `tick` (call with strictly increasing ticks). */
  at(tick: number): InputEvent[] | null {
    const ev = this.events;
    while (this.idx < ev.length && ev[this.idx].tick < tick) this.idx++;
    if (this.idx >= ev.length || ev[this.idx].tick !== tick) return null;
    this.batch.length = 0;
    while (this.idx < ev.length && ev[this.idx].tick === tick) this.batch.push(ev[this.idx++]);
    return this.batch;
  }
  get done(): boolean {
    return this.idx >= this.events.length;
  }
}

export interface Trajectory {
  /** Per tick: x, y, hookX, hookY (hookX = NaN when not hooked). Index i = state after i steps. */
  data: Float32Array;
  ticks: number;
  finished: boolean;
  finishMs: number;
  splits: number[];
}

/**
 * Replay a full run. When `trajectory` is true also returns per-tick positions
 * for ghost rendering. Stops at finish or timeout (MAX_RUN_TICKS).
 */
export function simulateRun(
  level: Level,
  events: readonly InputEvent[],
  opts: { trajectory?: boolean; maxTicks?: number } = {},
): { result: RunResult; trajectory: Trajectory | null; state: SimState } {
  const maxTicks = Math.min(opts.maxTicks ?? MAX_RUN_TICKS, MAX_RUN_TICKS);
  const s = createSim(level, false);
  const feeder = new InputFeeder(events);
  let buf: Float32Array | null = opts.trajectory ? new Float32Array(4 * 4096) : null;
  const push = () => {
    if (!buf) return;
    const i = s.tick * 4;
    if (i + 4 > buf.length) {
      const nb = new Float32Array(buf.length * 2);
      nb.set(buf);
      buf = nb;
    }
    buf[i] = s.x;
    buf[i + 1] = s.y;
    buf[i + 2] = s.hooked ? s.hookX : NaN;
    buf[i + 3] = s.hooked ? s.hookY : NaN;
  };
  push();
  while (!s.finished && !s.timedOut && s.tick < maxTicks) {
    step(level, s, feeder.at(s.tick));
    push();
  }
  let used = 0;
  for (let i = 0; i < s.ringsUsed.length; i++) used += s.ringsUsed[i];
  const result: RunResult = {
    finished: s.finished,
    timedOut: s.timedOut || (!s.finished && s.tick >= maxTicks),
    ticks: s.tick,
    finishMs: s.finished ? s.finishMs : 0,
    falls: s.falls,
    splits: s.splits.slice(),
    ringsUsed: used,
  };
  const trajectory = buf
    ? { data: buf.subarray(0, (s.tick + 1) * 4), ticks: s.tick, finished: s.finished, finishMs: result.finishMs, splits: result.splits }
    : null;
  return { result, trajectory, state: s };
}

/** Format milliseconds as m:ss.mmm (or ss.mmm under a minute). */
export function formatTime(ms: number): string {
  if (!isFinite(ms) || ms < 0) ms = 0;
  const total = Math.floor(ms);
  const m = Math.floor(total / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const mmm = total % 1000;
  const ss = m > 0 && s < 10 ? `0${s}` : `${s}`;
  const frac = mmm < 10 ? `00${mmm}` : mmm < 100 ? `0${mmm}` : `${mmm}`;
  return m > 0 ? `${m}:${ss}.${frac}` : `${ss}.${frac}`;
}

/** Signed delta for splits: +1.234 / -0.456 */
export function formatDelta(ms: number): string {
  const sign = ms < 0 ? "-" : "+";
  const a = Math.abs(Math.round(ms));
  const s = Math.floor(a / 1000);
  const f = a % 1000;
  return `${sign}${s}.${f < 10 ? "00" + f : f < 100 ? "0" + f : f}`;
}
