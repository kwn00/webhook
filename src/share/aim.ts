/**
 * The aim grid. The simulation only uses the direction of a manual shot, so the recorded offset is snapped to
 * one of 2046 directions: the larger axis becomes ±256, the other one -256..255. That is off by at most 0.112
 * degrees (1.25 units at full rope range) and takes 11 bits in a link instead of about 20 (docs/SHARE.md, 3.2).
 */

/** Length of the larger axis. */
export const AIM_UNIT = 256;

/** The nearest grid direction. `(0, 0)`, which means auto-aim, stays as it is. */
export function snapAim(dx: number, dy: number): [dx: number, dy: number] {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax === 0 && ay === 0) return [0, 0];
  // (`+ 0` turns -0 into 0, which the log cannot hold.)
  const minor = (v: number, major: number) => Math.min(AIM_UNIT - 1, Math.round((v * AIM_UNIT) / major)) + 0;
  return ax >= ay ? [dx > 0 ? AIM_UNIT : -AIM_UNIT, minor(dy, ax)] : [minor(dx, ay), dy > 0 ? AIM_UNIT : -AIM_UNIT];
}

const isMinor = (v: number) => Number.isInteger(v) && v >= -AIM_UNIT && v < AIM_UNIT;

/** A grid direction as an 11-bit number (2 bits side, 9 bits offset), or null when the aim is not on the grid. */
export function gridIndex(dx: number, dy: number): number | null {
  if (Math.abs(dx) === AIM_UNIT && isMinor(dy)) return ((dx > 0 ? 0 : 1) << 9) | (dy + AIM_UNIT);
  if (Math.abs(dy) === AIM_UNIT && isMinor(dx)) return ((dy > 0 ? 2 : 3) << 9) | (dx + AIM_UNIT);
  return null;
}

/** The inverse of `gridIndex`. */
export function gridAim(index: number): [dx: number, dy: number] {
  const side = index >> 9;
  const major = side & 1 ? -AIM_UNIT : AIM_UNIT;
  const minor = (index & 511) - AIM_UNIT;
  return side < 2 ? [major, minor] : [minor, major];
}
