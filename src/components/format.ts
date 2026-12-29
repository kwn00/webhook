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
