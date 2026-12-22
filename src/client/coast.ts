/**
 * After the finish line: a cosmetic copy of the run that flies on, slows down and comes to rest on the finish
 * roof. Never recorded.
 */
import type { Level } from "@/game/level";
import { type SimState, step } from "@/game/sim";

/**
 * Speed kept per tick. The fastest finishes (over 2000 units/s) would otherwise run off the far end of the finish
 * roof, with the sounds and the shake of a crash behind the results.
 */
const DRAG = 0.98;

/** The level a coast runs on: no finish line left to cross. */
export function coastLevel(level: Level): Level {
  return { ...level, finishX: Infinity };
}

export function startCoast(s: SimState): SimState {
  return {
    ...s,
    // Own tick budget, so the coast does not hit the run time limit and freeze mid-air.
    tick: 0,
    finished: false,
    hooked: false,
    held: false,
    ledge: -1,
    splits: s.splits.slice(),
    ringsUsed: s.ringsUsed.slice(),
    fx: [],
  };
}

export function stepCoast(level: Level, c: SimState): void {
  // Should one fall after all, it ends there, without the effects of a failed run.
  if (c.respawnTimer > 0) return;
  step(level, c, null);
  c.vx *= DRAG;
  if (c.respawnTimer > 0) c.fx = [];
}
