/**
 * Daily course keys. A "day" is a calendar date in Korea Standard Time
 * (UTC+9, no DST), so the course resets at 00:00 KST (15:00 UTC).
 */

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** First playable day (launch day). */
export const FIRST_DAY = "2026-12-19";

function pad(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** Day key (YYYY-MM-DD, KST) for an absolute timestamp in ms. */
export function dayKeyAt(ms: number): string {
  const d = new Date(ms + KST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function todayKey(now: number = Date.now()): string {
  return dayKeyAt(now);
}

export function isValidDayKey(day: string): boolean {
  const m = DAY_RE.exec(day);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2000 || y > 2999 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** UTC ms at which the given KST day starts. */
export function dayStartMs(day: string): number {
  const m = DAY_RE.exec(day);
  if (!m) throw new Error(`invalid day ${day}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - KST_OFFSET_MS;
}

export function addDays(day: string, delta: number): string {
  return dayKeyAt(dayStartMs(day) + delta * DAY_MS);
}

/** Milliseconds until the next daily reset. */
export function msUntilReset(now: number = Date.now()): number {
  const today = todayKey(now);
  return dayStartMs(today) + DAY_MS - now;
}

/** Sequential course number since launch (#1 on FIRST_DAY). */
export function dayNumber(day: string): number {
  return Math.round((dayStartMs(day) - dayStartMs(FIRST_DAY)) / DAY_MS) + 1;
}

/**
 * Whether a run on `day` may still be submitted at time `now`.
 * Today's course is always open; yesterday's stays open for a short grace
 * window after the reset so a run started before midnight still counts.
 */
export const SUBMIT_GRACE_MS = 15 * 60 * 1000;
export function isSubmittableDay(day: string, now: number = Date.now()): boolean {
  if (!isValidDayKey(day)) return false;
  const today = todayKey(now);
  if (day === today) return true;
  if (day === addDays(today, -1)) return now - dayStartMs(today) <= SUBMIT_GRACE_MS;
  return false;
}
