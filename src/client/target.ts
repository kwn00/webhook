/**
 * The one opponent that matters right now: the slowest run that still beats the player. It moves up one step
 * with every improvement and works the same without friends (medal runs) as with a list of rivals. Pure logic.
 */
import type { Medal, Pace } from "@/game/pace";
import { type Rival, rivalId } from "./rivals";

export type Target =
  | { kind: "pace"; id: string; medal: Medal; timeMs: number; inputs: string }
  /** `challenge`: the run of the link that is open. The same run has the same id either way. */
  | { kind: "rival" | "challenge"; id: string; name: string | null; timeMs: number; rival: Rival };

interface TargetInput {
  rivals: readonly Rival[];
  /** Medal runs, easiest first; empty while they are being computed. */
  paces: readonly Pace[];
  /** The player's best on this city, null before the first finish. */
  bestMs: number | null;
  /** An open challenge stays the target until it is beaten. */
  challenge?: Rival | null;
}

export function nextTarget({ rivals, paces, bestMs, challenge }: TargetInput): Target | null {
  if (challenge && (bestMs === null || bestMs >= challenge.timeMs)) return rivalTarget(challenge, "challenge");
  if (bestMs === null) {
    // Nobody to compare with yet: the easiest medal. (The fastest would be out of sight after a second.)
    const p = paces[0];
    return p ? paceTarget(p) : null;
  }
  let best: Target | null = null;
  for (const p of paces) if (p.timeMs < bestMs && (!best || p.timeMs > best.timeMs)) best = paceTarget(p);
  // An equal time does not beat a friend.
  for (const r of rivals) if (r.timeMs <= bestMs && (!best || r.timeMs >= best.timeMs)) best = rivalTarget(r);
  return best;
}

/** A medal run as the opponent. */
export function paceTarget(p: Pace): Target {
  return { kind: "pace", id: `pace:${p.medal}`, medal: p.medal, timeMs: p.timeMs, inputs: p.inputs };
}

/** A friend's run as the opponent. */
export function rivalTarget(r: Rival, kind: "rival" | "challenge" = "rival"): Target {
  return { kind, id: rivalId(r), name: r.name, timeMs: r.timeMs, rival: r };
}

/** How much faster (ms) a time has to be to beat the target: a medal is earned with an equal time, a friend has to be beaten. */
export function gapTo(target: Target, timeMs: number): number {
  return target.kind === "pace" ? timeMs - target.timeMs : timeMs - target.timeMs + 1;
}

/**
 * Who races along besides the player's own best: the target, the run the player just watched and asked to race
 * (`invited`), whoever was switched on by hand, the open challenge and then the friends nearest in time, `max` in
 * all. With room for one only, the invited run takes the place of the target. `switched`: what the player chose in
 * the record book.
 */
export function pickGhosts(
  { rivals, paces, bestMs, challenge, target }: TargetInput & { target: Target | null },
  switched: Readonly<Record<string, boolean>>,
  max: number,
  invited: string | null = null,
): Target[] {
  const near = bestMs ?? challenge?.timeMs ?? 0;
  const friends = [...rivals].sort((a, b) => Math.abs(a.timeMs - near) - Math.abs(b.timeMs - near)).map((r) => rivalTarget(r));
  const everyone = [...paces.map(paceTarget), ...friends];
  const guest = everyone.filter((o) => o.id === invited && o.id !== target?.id);
  const first = target ? [target] : [];
  const wanted = [...(max === 1 ? [...guest, ...first] : [...first, ...guest]), ...everyone.filter((o) => switched[o.id]), ...(challenge ? [rivalTarget(challenge, "challenge")] : []), ...friends];
  const out: Target[] = [];
  for (const o of wanted) {
    if (out.length >= max) break;
    if (switched[o.id] !== false && !out.some((p) => p.id === o.id)) out.push(o);
  }
  return out;
}
