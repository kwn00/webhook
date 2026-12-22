/**
 * The one opponent that matters right now: the slowest run that still beats the player. It moves up one step
 * with every improvement and works the same on an empty board (medal runs) and on a busy one (the player
 * just above). Pure logic.
 */
import type { Medal, Pace } from "@/game/pace";
import type { LeaderboardEntry } from "./api";
import type { Challenge } from "./challenge";

export type Target =
  | { kind: "pace"; id: string; medal: Medal; timeMs: number; inputs: string }
  | { kind: "player"; id: string; playerId: string; name: string; timeMs: number; rank: number }
  /** The sender of the challenge link the player followed. */
  | { kind: "challenge"; id: string; playerId: string; name: string; timeMs: number };

interface TargetInput {
  entries: readonly LeaderboardEntry[];
  /** Medal runs, easiest first; empty while they are being computed. */
  paces: readonly Pace[];
  /** The player's best on this city, null before the first finish. */
  bestMs: number | null;
  playerId: string;
  /** An open challenge stays the target until it is beaten. */
  challenge?: Challenge | null;
}

export function nextTarget({ entries, paces, bestMs, playerId, challenge }: TargetInput): Target | null {
  if (challenge && (bestMs === null || bestMs >= challenge.timeMs)) {
    return { kind: "challenge", id: `challenge:${challenge.playerId}`, playerId: challenge.playerId, name: challenge.name, timeMs: challenge.timeMs };
  }
  if (bestMs === null) {
    // Nobody to compare with yet: the easiest medal. (The leader would be out of sight after a second.)
    const p = paces[0];
    return p ? paceTarget(p) : null;
  }
  let best: Target | null = null;
  for (const p of paces) if (p.timeMs < bestMs && (!best || p.timeMs > best.timeMs)) best = paceTarget(p);
  for (const e of entries) {
    // An equal time was set earlier, so it still ranks above.
    if (e.playerId === playerId || e.timeMs > bestMs) continue;
    if (!best || e.timeMs >= best.timeMs) best = playerTarget(e);
  }
  return best;
}

/** A medal run as the opponent. */
export function paceTarget(p: Pace): Target {
  return { kind: "pace", id: `pace:${p.medal}`, medal: p.medal, timeMs: p.timeMs, inputs: p.inputs };
}

/** A leaderboard run as the opponent. */
export function playerTarget(e: LeaderboardEntry): Target {
  return { kind: "player", id: `player:${e.playerId}`, playerId: e.playerId, name: e.name, timeMs: e.timeMs, rank: e.rank };
}

/** How much faster (ms) a time has to be to beat the target: a medal is earned with an equal time, a player has to be beaten. */
export function gapTo(target: Target, timeMs: number): number {
  return target.kind === "pace" ? timeMs - target.timeMs : timeMs - target.timeMs + 1;
}

/** Rank a time would get on this list, or null when the list does not reach that far down. */
export function rankFor(timeMs: number, entries: readonly LeaderboardEntry[], total: number): number | null {
  const ahead = entries.filter((e) => e.timeMs <= timeMs).length;
  return ahead < entries.length || entries.length >= total ? ahead + 1 : null;
}
