/**
 * Runs received by challenge link, kept on this device per day. The list is a union: in whatever order the links
 * of a chat are opened, everybody ends up with the same runs. SSR-safe.
 */
import { SIM_VERSION } from "@/game/constants";
import { isValidDayKey } from "@/game/day";
import { type SharedRun, decodeRecord } from "@/share/link";
import { RIVALS_PREFIX, forget, keysOf, read, write } from "./storage";

export interface Rival {
  /** Who sent it (see `tagOf`); 0 when the sender's browser keeps nothing, so nobody knows. */
  tag: number;
  name: string | null;
  timeMs: number;
  /** The run as it was in the link. Unpacked it can be ten times as long. */
  record: string;
  /** When the link was opened (ms since 1970). */
  at: number;
}

export const RIVALS_PER_DAY = 30;
const DAYS_KEPT = 60;

/** Identifies a rival in lists and among the ghosts. */
export function rivalId(r: Pick<Rival, "tag" | "record">): string {
  return r.tag === 0 ? `rival:${r.record}` : `rival:${r.tag}`;
}

export function rivalOf(run: SharedRun, at = Date.now()): Rival {
  return { tag: run.tag, name: run.name, timeMs: run.timeMs, record: run.record, at };
}

/** (Among equal times any rule will do, as long as it does not depend on the order in which links are opened.) */
function faster(a: Rival, b: Rival): Rival {
  return a.timeMs !== b.timeMs ? (a.timeMs < b.timeMs ? a : b) : a.record <= b.record ? a : b;
}

/** One entry per rival, fastest first: their fastest run under their latest name. Pure. */
export function mergeRivals(list: readonly Rival[], more: readonly Rival[]): Rival[] {
  const byId = new Map<string, Rival>();
  for (const r of [...list, ...more]) {
    const id = rivalId(r);
    const old = byId.get(id);
    if (!old) {
      byId.set(id, r);
      continue;
    }
    const [first, last] = r.at < old.at ? [r, old] : [old, r];
    byId.set(id, { ...faster(old, r), name: last.name ?? first.name, at: last.at });
  }
  return [...byId.values()].sort((a, b) => a.timeMs - b.timeMs || a.tag - b.tag || (a.record < b.record ? -1 : 1)).slice(0, RIVALS_PER_DAY);
}

function isRival(v: unknown): v is Rival {
  if (!v || typeof v !== "object") return false;
  const r = v as Rival;
  return (
    Number.isInteger(r.tag) && (r.name === null || typeof r.name === "string") && Number.isSafeInteger(r.timeMs) && r.timeMs > 0 && typeof r.record === "string" && typeof r.at === "number"
  );
}

export function rivalsKey(day: string): string {
  return RIVALS_PREFIX + day;
}

/** Runs of another SIM_VERSION took place in another city: they are gone. */
export function loadRivals(day: string): Rival[] {
  try {
    const v = JSON.parse(read(rivalsKey(day)) ?? "null") as { v?: unknown; runs?: unknown } | null;
    return v?.v === SIM_VERSION && Array.isArray(v.runs) ? mergeRivals(v.runs.filter(isRival), []) : [];
  } catch {
    return [];
  }
}

function save(day: string, runs: readonly Rival[]): void {
  if (runs.length === 0) {
    forget(rivalsKey(day));
    return;
  }
  write(rivalsKey(day), JSON.stringify({ v: SIM_VERSION, runs }));
  const days = keysOf(RIVALS_PREFIX).filter((k) => isValidDayKey(k.slice(RIVALS_PREFIX.length))).sort();
  for (const key of days.slice(0, -DAYS_KEPT)) if (key !== rivalsKey(day)) forget(key);
}

/** Adds a run to what is stored now (other tabs add too) and returns the day's list. */
export function addRival(day: string, rival: Rival): Rival[] {
  const list = mergeRivals(loadRivals(day), [rival]);
  save(day, list);
  return list;
}

export function removeRival(day: string, id: string): Rival[] {
  const list = loadRivals(day).filter((r) => rivalId(r) !== id);
  save(day, list);
  return list;
}

const unpacked = new Map<string, string | null>();

/** The input log of a rival's run, or null when it cannot be read any more. Remembered: unpacking means replaying. */
export function rivalInputs(day: string, rival: Pick<Rival, "record">): string | null {
  const key = `${day}/${rival.record}`;
  let inputs = unpacked.get(key);
  if (inputs === undefined) {
    const run = decodeRecord(day, rival.record);
    inputs = typeof run === "string" ? null : run.inputs;
    unpacked.set(key, inputs);
  }
  return inputs;
}

/** Ids of the rivals whose names do not tell them apart: no name, or one that reads like another's or like the player's own row. */
export function lookalikes(rivals: readonly Rival[], own: string): Set<string> {
  const plain = (name: string | null) => (name ?? "").normalize("NFKD").toLowerCase().replace(/[\p{M}\p{Default_Ignorable_Code_Point}\s]/gu, "");
  const count = new Map([[plain(own), 1]]);
  for (const r of rivals) count.set(plain(r.name), (count.get(plain(r.name)) ?? 0) + 1);
  return new Set(rivals.filter((r) => count.get(plain(r.name))! > 1).map(rivalId));
}

/** Four characters that tell lookalikes apart. */
export function shortTag(r: Pick<Rival, "tag">): string {
  return r.tag.toString(16).padStart(4, "0");
}
