/**
 * Medals. Every course has four pace runs, driven by the autopilots of bot.ts
 * at rising skill; beating one earns its medal, and each can be raced as a
 * ghost. So there is a goal and an opponent on every city, even when nobody
 * has set a time yet.
 *
 * A pure function of the level (about 0.1 s on a desktop, so the client runs
 * it in a worker). Nothing is stored: changing the bots or the table below
 * moves the medal times, but no physics, so SIM_VERSION stays.
 */
import { planBot, playBot } from "./bot";
import type { Level } from "./level";
import { decodeInputs, encodeInputs, simulateRun } from "./replay";

/** Easiest first. */
export const MEDALS = ["bronze", "silver", "gold", "neon"] as const;
export type Medal = (typeof MEDALS)[number];

export interface Pace {
  medal: Medal;
  /** Finish time of the pace run: a run at least this fast earns the medal. */
  timeMs: number;
  /** Encoded inputs of the pace run (replay wire format). */
  inputs: string;
  /** Checkpoint ticks. */
  splits: number[];
}

type Plan = { horizon?: number; interval: number };

/**
 * planBot settings per medal, first choice first; `interval` (ticks between
 * decisions) is the skill dial. The later ones step in on the rare course
 * where the first is not clearly faster than the medal before it.
 */
const PLANS: Record<Exclude<Medal, "bronze">, readonly Plan[]> = {
  silver: [{ interval: 120 }, { interval: 90 }, { interval: 60 }],
  gold: [{ interval: 45 }, { interval: 30 }, { interval: 20 }],
  neon: [{ interval: 10, horizon: 60 }, { interval: 5 }, { interval: 15, horizon: 90 }],
};

/** Each medal is at least this much faster than the one before it. */
const STEP = 0.93;

/** The medal runs of a course, easiest first. A bot that cannot finish is left out (none is known). */
export function computePaces(level: Level): Pace[] {
  const out: Pace[] = [];
  let limit = Infinity;
  const push = (medal: Medal, run: { finished: boolean; finishMs: number; events: Parameters<typeof encodeInputs>[0] } | null): void => {
    if (!run || !run.finished || run.finishMs >= limit) return;
    const inputs = encodeInputs(run.events);
    // Replayed from the encoded log, as the ghost will be.
    const { result } = simulateRun(level, decodeInputs(inputs) ?? []);
    if (!result.finished) return;
    out.push({ medal, timeMs: result.finishMs, inputs, splits: result.splits });
    limit = result.finishMs;
  };
  push("bronze", playBot(level));
  for (const medal of ["silver", "gold", "neon"] as const) {
    let best: ReturnType<typeof planBot> | null = null;
    for (const plan of PLANS[medal]) {
      const run = planBot(level, plan);
      if (run.finished && (!best || run.finishMs < best.finishMs)) best = run;
      if (best && best.finishMs <= limit * STEP) break;
    }
    push(medal, best);
  }
  return out;
}

/** The best medal a time earns, or null. */
export function medalFor(timeMs: number | null, paces: readonly Pace[]): Medal | null {
  if (timeMs === null) return null;
  let medal: Medal | null = null;
  for (const p of paces) if (timeMs <= p.timeMs) medal = p.medal;
  return medal;
}

/** The next medal to go for with this best time: the easiest one not earned yet, null when all are. */
export function nextPace(bestMs: number | null, paces: readonly Pace[]): Pace | null {
  for (const p of paces) if (bestMs === null || bestMs > p.timeMs) return p;
  return null;
}
