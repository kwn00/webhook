import type { MessageKey } from "@/client/i18n";
import { TICK_RATE } from "@/game/constants";
import { formatTime } from "@/game/replay";

/** Sim split ticks -> milliseconds. */
export function ticksToMs(ticks: number): number {
  return (ticks * 1000) / TICK_RATE;
}

/**
 * A time to beat, shortened to `digits` decimals. Rounded down, so whoever reaches the time shown has done it.
 */
export function formatGoal(ms: number, digits: 1 | 2 = 2): string {
  return formatTime(ms).slice(0, digits - 3);
}

/** Seconds with thousandths, for gaps. */
export function formatGap(ms: number): string {
  return (Math.abs(ms) / 1000).toFixed(3);
}

/** HH:MM:SS countdown. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const p = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `${p(h)}:${p(m)}:${p(s)}`;
}

const KNOWN_ERRORS = new Set([
  "invalid_request",
  "invalid_run",
  "mismatch",
  "day_closed",
  "version",
  "bad_token",
  "rate_limited",
  "not_open",
  "duplicate",
  "bad_name",
  "server",
  "network",
]);

/** Friendly message key for an API error code. */
export function errorKey(code: string): MessageKey {
  return KNOWN_ERRORS.has(code) ? (`err.${code}` as MessageKey) : "err.unknown";
}

/** Submit errors that may pass on a later attempt (worth a retry). */
const TRANSIENT_ERRORS = new Set(["network", "server", "rate_limited", "unknown"]);

export function isTransientError(code: string): boolean {
  return TRANSIENT_ERRORS.has(code);
}
