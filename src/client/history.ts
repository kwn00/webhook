/**
 * The player's own record book (localStorage): best time and medal per city,
 * and on which days a city was finished while it was live. Feeds the streak
 * and the city list; unlike the local bests it never drops old days. SSR-safe.
 */
import { SIM_VERSION } from "@/game/constants";
import { addDays, isValidDayKey } from "@/game/day";
import { MEDALS, type Medal } from "@/game/pace";

export interface DayRecord {
  /** Best time (ms). */
  ms: number;
  medal: Medal | null;
  /** Finished on the day itself (archive practice does not count towards the streak). */
  live: boolean;
}
export type History = Record<string, DayRecord>;

/** localStorage key (a `storage` event names it when another tab writes the book). */
export const HISTORY_KEY = "webhook:history";
const PB_PREFIX = "webhook:pb:";
/** About three years; one record is ~55 bytes. */
const KEEP = 1100;

function store(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function parseRecord(v: unknown): DayRecord | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Partial<DayRecord>;
  if (!Number.isSafeInteger(r.ms) || (r.ms as number) <= 0) return null;
  const medal = MEDALS.includes(r.medal as Medal) ? (r.medal as Medal) : null;
  return { ms: r.ms as number, medal, live: r.live === true };
}

/** Local bests from before the record book existed (of today's courses only). Which were set live is unknown: give the benefit of the doubt. */
function fromLocalBests(s: Storage): History {
  const out: History = {};
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i);
    if (!k?.startsWith(PB_PREFIX)) continue;
    const day = k.slice(PB_PREFIX.length);
    try {
      const pb = JSON.parse(s.getItem(k) ?? "") as { timeMs?: unknown; version?: unknown };
      if (pb?.version !== SIM_VERSION) continue;
      const rec = parseRecord({ ms: pb?.timeMs, medal: null, live: true });
      if (rec && isValidDayKey(day)) out[day] = rec;
    } catch {
      // Not a local best.
    }
  }
  return out;
}

export function loadHistory(): History {
  const s = store();
  if (!s) return {};
  try {
    const raw = s.getItem(HISTORY_KEY);
    if (raw === null) return fromLocalBests(s);
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: History = {};
    for (const [day, r] of Object.entries(v)) {
      const rec = isValidDayKey(day) ? parseRecord(r) : null;
      if (rec) out[day] = rec;
    }
    return out;
  } catch {
    return {};
  }
}

function better(a: Medal | null, b: Medal | null): Medal | null {
  if (a === null) return b;
  if (b === null) return a;
  return MEDALS.indexOf(a) >= MEDALS.indexOf(b) ? a : b;
}

/** `history` with a finish merged in (same object when nothing changes). Pure. */
export function withRun(history: History, day: string, run: DayRecord): History {
  const old = history[day];
  const next: DayRecord = old
    ? { ms: Math.min(old.ms, run.ms), medal: better(old.medal, run.medal), live: old.live || run.live }
    : run;
  if (old && old.ms === next.ms && old.medal === next.medal && old.live === next.live) return history;
  return { ...history, [day]: next };
}

/** Both books in one (`history` itself when `other` adds nothing). Pure. */
export function mergeHistory(history: History, other: History): History {
  let out = history;
  for (const [day, r] of Object.entries(other)) out = withRun(out, day, r);
  return out;
}

/** Writes the book. Another tab may have written meanwhile, so what is stored is merged in, never replaced. */
export function saveHistory(book: History): void {
  const s = store();
  if (!s) return;
  const history = mergeHistory(book, loadHistory());
  const days = Object.keys(history).sort();
  const kept = days.length > KEEP ? Object.fromEntries(days.slice(-KEEP).map((d) => [d, history[d]])) : history;
  try {
    s.setItem(HISTORY_KEY, JSON.stringify(kept));
  } catch {
    // Quota / disabled storage: the record book still lives for this session.
  }
}

export interface Streak {
  /** Days in a row with a finish, up to today, or up to yesterday while today is still open. */
  days: number;
  /** Today's city has been finished. */
  today: boolean;
}

export function streakOf(history: History, today: string): Streak {
  const done = history[today]?.live === true;
  let days = done ? 1 : 0;
  for (let d = addDays(today, -1); history[d]?.live; d = addDays(d, -1)) days++;
  return { days, today: done };
}

/** How many of each medal the player holds. */
export function medalCounts(history: History): Record<Medal, number> {
  const n: Record<Medal, number> = { bronze: 0, silver: 0, gold: 0, neon: 0 };
  for (const r of Object.values(history)) if (r.medal) n[r.medal]++;
  return n;
}
