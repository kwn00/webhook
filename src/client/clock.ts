/**
 * Server time. Which city is today's, and whether a run still counts, is decided by the server's clock; a
 * device clock can be minutes or a whole day off. The offset is learned from the `Date` header of uncached
 * API answers. Until the first one arrives (or offline) the device clock has to do.
 */

/** `Date` has a resolution of one second and the request takes time: smaller differences are noise. */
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

/** Learn from an answer that no cache can have produced. `sentAt`: `Date.now()` before the request. */
export function noteServerDate(header: string | null, sentAt: number, receivedAt = Date.now()): void {
  const date = header ? Date.parse(header) : NaN;
  if (!Number.isFinite(date) || receivedAt < sentAt) return;
  const measured = date + 500 - (sentAt + receivedAt) / 2;
  const next = Math.abs(measured) <= TOLERANCE_MS + (receivedAt - sentAt) / 2 ? 0 : Math.round(measured);
  // Ignore jitter around an offset that is already known.
  if (next !== 0 && Math.abs(next - offset) <= TOLERANCE_MS) return;
  if (next === offset) return;
  offset = next;
  for (const l of [...listeners]) l();
}

/** Called whenever the offset changes. Returns the unsubscribe function. */
export function onClockChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
