/**
 * Server time. Which city is today's, and so whether a friend's link opens, must not depend on a device clock that
 * can be minutes or a whole day off. The offset is learned from /api/time. Until it answers (or offline) the device
 * clock has to do.
 */

/** The request takes time: smaller differences are noise. */
const TOLERANCE_MS = 2500;

let offset = 0;
const listeners = new Set<() => void>();

/** Current time (ms) as the server sees it. */
export function serverNow(): number {
  return Date.now() + offset;
}

/** How far the device clock is off (ms, positive = the device is behind). */
export function clockOffset(): number {
  return offset;
}

/** Learn from the server's time (ms), somewhere between `sentAt` and `receivedAt` by the device clock. */
export function noteServerTime(time: number, sentAt: number, receivedAt = Date.now()): void {
  if (!Number.isFinite(time) || receivedAt < sentAt) return;
  const measured = time - (sentAt + receivedAt) / 2;
  const next = Math.abs(measured) <= TOLERANCE_MS + (receivedAt - sentAt) / 2 ? 0 : Math.round(measured);
  // Ignore jitter around an offset that is already known.
  if (next !== 0 && Math.abs(next - offset) <= TOLERANCE_MS) return;
  if (next === offset) return;
  offset = next;
  for (const l of [...listeners]) l();
}

/** Asked again after this long: a device clock can be set while the page is open. */
const RECHECK_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 12_000;
let checkedAt = -Infinity;

/** Compare the device clock with the server's, at most once an hour. A failure changes nothing; the next call tries again. */
export async function syncClock(): Promise<void> {
  if (performance.now() - checkedAt < RECHECK_MS) return;
  const before = checkedAt;
  checkedAt = performance.now();
  const sentAt = Date.now();
  try {
    const res = await fetch("/api/time", { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const { now } = (await res.json()) as { now?: unknown };
    if (!res.ok || typeof now !== "number") throw new Error("no time");
    noteServerTime(now, sentAt);
  } catch {
    checkedAt = before;
  }
}

/** Called whenever the offset changes. Returns the unsubscribe function. */
export function onClockChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
