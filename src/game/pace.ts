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
import { type BotResult, planBot, playBot } from "./bot";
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

/** Each medal is at least this much faster than the one before it. */
const STEP = 0.93;

/**
 * Bronze is for a first evening: a one-button novice who lets go late and
 * unevenly. The fourth fastest of five attempts, so one lucky run does not set it.
 */
const BRONZE_SEEDS = [7919, 15838, 23757, 31676, 39595];
const BRONZE_RANK = 3;
/** Release points tried in turn, sloppier each time, until the run leaves this much room above silver. */
const BRONZE_LEADS = [0.48, 0.6, 0.72];
const BRONZE_MIN_RATIO = 1.2;

type Plan = { horizon?: number; interval: number };

/**
 * planBot settings of the other medals, first choice first; `interval` (ticks
 * between decisions) is the skill dial. The later ones step in on the rare
 * course where the first is not clearly faster than the medal before it.
 */
const PLANS: Record<Exclude<Medal, "bronze">, readonly Plan[]> = {
  silver: [{ interval: 240 }, { interval: 180 }],
  gold: [{ interval: 45 }, { interval: 30 }, { interval: 20 }],
  neon: [
    { interval: 10, horizon: 60 },
    { interval: 8, horizon: 60 },
    { interval: 5, horizon: 60 },
  ],
};

/** The first of the medal's plans that finishes within `limitMs`, or the fastest one if none does. */
function planned(level: Level, medal: Exclude<Medal, "bronze">, limitMs: number): BotResult | null {
  let best: BotResult | null = null;
  for (const plan of PLANS[medal]) {
    const run = planBot(level, plan);
    if (run.finished && (!best || run.finishMs < best.finishMs)) best = run;
    if (best && best.finishMs <= limitMs) break;
  }
  return best;
}

function novice(level: Level, minMs: number): BotResult | null {
  for (const releaseLead of BRONZE_LEADS) {
    const runs = BRONZE_SEEDS.map((seed) => playBot(level, { releaseLead, seed })).filter((run) => run.finished);
    runs.sort((a, b) => a.finishMs - b.finishMs);
    const run = runs.slice(BRONZE_RANK).find((r) => r.finishMs >= minMs);
    if (run) return run;
  }
  return null;
}

/** The medal runs of a course, easiest first. A bot that cannot finish is left out (none is known). */
export function computePaces(level: Level): Pace[] {
  const silver = planned(level, "silver", Infinity);
  const gold = planned(level, "gold", (silver?.finishMs ?? Infinity) * STEP);
  const neon = planned(level, "neon", (gold?.finishMs ?? Infinity) * STEP);
  const bronze = novice(level, (silver?.finishMs ?? 0) * BRONZE_MIN_RATIO);
  const out: Pace[] = [];
  let limit = Infinity;
  for (const [medal, run] of [["bronze", bronze], ["silver", silver], ["gold", gold], ["neon", neon]] as const) {
    if (!run || run.finishMs >= limit) continue;
    const inputs = encodeInputs(run.events);
    // Replayed from the encoded log, as the ghost will be.
    const { result } = simulateRun(level, decodeInputs(inputs) ?? []);
    if (!result.finished) continue;
    out.push({ medal, timeMs: result.finishMs, inputs, splits: result.splits });
    limit = result.finishMs;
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
