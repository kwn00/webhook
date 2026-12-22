/**
 * Copy detection. Every run is public (that is how its ghost is drawn), so
 * anybody can submit somebody else's inputs under a new player id. Pure (no
 * I/O): the caller fetches the rivals' logs from the database.
 */
import { getLevel } from "@/game/generator";
import type { Level } from "@/game/level";
import { computePaces } from "@/game/pace";
import { type Trajectory, decodeInputs, simulateRun } from "@/game/replay";

/** How many of the day's best runs a new one is compared with. */
export const RIVALS = 20;
/** Two honest players can send the same log when it is this short, e.g. by holding one button. */
const MIN_EVENTS = 12;
/** Everybody leaves the start roof in much the same way. */
const SKIP_TICKS = 240;
const SAME_PLACE = 8;
/**
 * Independent bots of every skill share at most 62 % of their path (tens of
 * thousands of pairs; the top is one-button players hanging from the same
 * hooks). An unchanged copy keeps all of it, and usually more than 80 % is left
 * after a search for a faster time with small nudges.
 */
const COPY_SHARE = 0.8;

let medals: { day: string; runs: { playerId: string; inputs: string }[] } | null = null;

/** The medal ghosts of a day. Every browser computes them, so they are as easy to send in as a player's run. */
export function medalRuns(day: string): { playerId: string; inputs: string }[] {
  if (medals?.day !== day) {
    medals = { day, runs: computePaces(getLevel(day)).map((p) => ({ playerId: `pace:${p.medal}`, inputs: p.inputs })) };
  }
  return medals.runs;
}

function trajectory(level: Level, inputs: string): Trajectory | null {
  const events = decodeInputs(inputs);
  if (!events || events.length < MIN_EVENTS) return null;
  return simulateRun(level, events, { trajectory: true }).trajectory;
}

/**
 * Share of the run spent where the rival was at the same moment. A copy that
 * starts a tick later is already several units behind, so the moments are
 * lined up at the start, at each gate and at the finish.
 */
function sharedPath(run: Trajectory, rival: Trajectory): number {
  const lags = new Set([0, rival.ticks - run.ticks]);
  for (let i = 0; i < Math.min(run.splits.length, rival.splits.length); i++) lags.add(rival.splits[i] - run.splits[i]);
  const a = run.data;
  const b = rival.data;
  let moving = 0;
  let shared = 0;
  for (let t = SKIP_TICKS; t <= run.ticks; t++) {
    const x = a[t * 4];
    const y = a[t * 4 + 1];
    // Players who stand on the same roof for a while are not copies.
    if (Math.abs(x - a[t * 4 - 4]) + Math.abs(y - a[t * 4 - 3]) < 1) continue;
    moving++;
    for (const lag of lags) {
      const u = t + lag;
      if (u < 0 || u > rival.ticks) continue;
      const dx = b[u * 4] - x;
      const dy = b[u * 4 + 1] - y;
      if (dx * dx + dy * dy < SAME_PLACE * SAME_PLACE) {
        shared++;
        break;
      }
    }
  }
  return moving > 0 ? shared / moving : 0;
}

/**
 * The rival whose run `inputs` is, unchanged or with a few inputs changed; null
 * when it is the player's own.
 */
export function copiedFrom<R extends { inputs: string }>(day: string, inputs: string, rivals: readonly R[]): R | null {
  const level = getLevel(day);
  const run = trajectory(level, inputs);
  if (!run) return null;
  const same = rivals.find((r) => r.inputs === inputs);
  if (same) return same;
  for (const r of rivals) {
    const rival = trajectory(level, r.inputs);
    if (rival && sharedPath(run, rival) > COPY_SHARE) return r;
  }
  return null;
}
