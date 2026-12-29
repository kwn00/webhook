/** A run replayed for its picture: where it went, how fast, and where it fell. */
import type { Level } from "@/game/level";
import { InputFeeder } from "@/game/replay";
import { type InputEvent, createSim, speedOf, step } from "@/game/sim";

export interface RunTrace {
  /** One entry per tick, the start included. */
  x: Float32Array;
  y: Float32Array;
  /** Where the rope holds; NaN without one. */
  hookX: Float32Array;
  hookY: Float32Array;
  /** 0 while waiting to respawn. */
  speed: Float32Array;
  /** 1 where the player was put back at a checkpoint: no line leads there. */
  cut: Uint8Array;
  falls: { x: number; y: number; tick: number }[];
  /** Per ring of the level: 1 if the run went through it. */
  rings: Uint8Array;
  finishMs: number;
  /** Checkpoint ticks. */
  splits: number[];
}

/** Null unless the run finishes (the loop of `simulateRun`). */
export function traceRun(level: Level, events: readonly InputEvent[]): RunTrace | null {
  const s = createSim(level, false);
  const feeder = new InputFeeder(events);
  const x: number[] = [];
  const y: number[] = [];
  const hookX: number[] = [];
  const hookY: number[] = [];
  const speed: number[] = [];
  const cut: number[] = [];
  const falls: RunTrace["falls"] = [];
  const push = (moved: boolean): void => {
    x.push(s.x);
    y.push(s.y);
    hookX.push(s.hooked ? s.hookX : NaN);
    hookY.push(s.hooked ? s.hookY : NaN);
    speed.push(s.respawnTimer > 0 ? 0 : speedOf(s));
    cut.push(moved ? 1 : 0);
  };
  push(false);
  while (!s.finished && !s.timedOut) {
    const before = s.falls;
    const waiting = s.respawnTimer > 0;
    step(level, s, feeder.at(s.tick));
    if (s.falls > before) falls.push({ x: s.x, y: s.y, tick: s.tick });
    push(waiting && s.respawnTimer === 0);
  }
  if (!s.finished) return null;
  return {
    x: Float32Array.from(x),
    y: Float32Array.from(y),
    hookX: Float32Array.from(hookX),
    hookY: Float32Array.from(hookY),
    speed: Float32Array.from(speed),
    cut: Uint8Array.from(cut),
    falls,
    rings: s.ringsUsed.slice(),
    finishMs: s.finishMs,
    splits: s.splits.slice(),
  };
}
