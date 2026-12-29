/** How a run went from checkpoint to checkpoint, for the shared text and the picture. */
import { TICK_RATE } from "@/game/constants";
import type { Medal, Pace } from "@/game/pace";
import { MEDAL_EMOJI } from "./medals";
import type { RunTrace } from "./run-trace";

/** Length of each section in ms, start to finish. `splits` are checkpoint ticks. */
export function sectionTimes(splits: readonly number[], finishMs: number): number[] {
  const ends = [...splits.map((tick) => (tick * 1000) / TICK_RATE), finishMs];
  return ends.map((end, i) => end - (i > 0 ? ends[i - 1] : 0));
}

/**
 * The medal each section was flown at. A medal's time is split by the share the section takes of the pace runs on
 * average, so the limits add up to the medal's time. The pace runs' own section times would not do: a better one is
 * sometimes slower in a section.
 */
export function sectionMedals(splits: readonly number[], finishMs: number, paces: readonly Pace[]): (Medal | null)[] {
  const shares = paces.map((p) => sectionTimes(p.splits, p.timeMs).map((ms) => ms / p.timeMs));
  return sectionTimes(splits, finishMs).map((ms, i) => {
    const share = shares.reduce((sum, s) => sum + s[i], 0) / shares.length;
    return paces.findLast((p) => ms <= p.timeMs * share)?.medal ?? null;
  });
}

/** One sign per section: its medal, and 💥 where the player fell. */
export function sectionLine(medals: readonly (Medal | null)[], trace: Pick<RunTrace, "splits" | "falls">): string {
  const fell = new Set(trace.falls.map((f) => trace.splits.filter((tick) => tick <= f.tick).length));
  return medals.map((medal, i) => (medal ? MEDAL_EMOJI[medal] : "⬛") + (fell.has(i) ? "💥" : "")).join("");
}
