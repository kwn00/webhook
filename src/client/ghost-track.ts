/** A ghost's run, replayed once and kept per tick. */
import type { Level } from "@/game/level";
import { InputFeeder } from "@/game/replay";
import { type InputEvent, createSim, step } from "@/game/sim";

/** Floats per ghost tick: x, y, hookX, hookY (NaN when not hooked), fromX, fromY. */
export const GHOST_STRIDE = 6;

export interface GhostTrack {
  /**
   * Per tick k (the state after k steps): position, rope end, and the point the step into tick k
   * started from (`prevX/prevY`: the previous position, or the respawn spot after a respawn).
   * The player view interpolates from that same point, so a ghost is drawn exactly where a
   * player with the same inputs is, respawns included (a respawn can be a short hop).
   */
  data: Float32Array;
  /** Ticks to the finish. */
  ticks: number;
  finishMs: number;
  /** Checkpoint ticks (`SimState.splits`). */
  splits: number[];
}

/** Replays a ghost's inputs (the loop of `simulateRun`). Null unless the run finishes. */
export function buildGhostTrack(level: Level, events: readonly InputEvent[]): GhostTrack | null {
  const s = createSim(level, false);
  const feeder = new InputFeeder(events);
  let data = new Float32Array(GHOST_STRIDE * 4096);
  const push = (): void => {
    const i = s.tick * GHOST_STRIDE;
    if (i + GHOST_STRIDE > data.length) {
      const grown = new Float32Array(data.length * 2);
      grown.set(data);
      data = grown;
    }
    data[i] = s.x;
    data[i + 1] = s.y;
    data[i + 2] = s.hooked ? s.hookX : NaN;
    data[i + 3] = s.hooked ? s.hookY : NaN;
    data[i + 4] = s.prevX;
    data[i + 5] = s.prevY;
  };
  push();
  while (!s.finished && !s.timedOut) {
    step(level, s, feeder.at(s.tick));
    push();
  }
  if (!s.finished) return null;
  return { data: data.slice(0, (s.tick + 1) * GHOST_STRIDE), ticks: s.tick, finishMs: s.finishMs, splits: s.splits };
}
