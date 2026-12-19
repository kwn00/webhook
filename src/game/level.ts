/** Level data model shared by the generator, the simulation and the renderer. */

export type SolidKind = "building" | "billboard" | "bridge" | "tower" | "crane" | "sign";

export interface Solid {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: SolidKind;
  /** Visual variant seed (window pattern, sign color...). Never used by physics. */
  style: number;
}

export interface Anchor {
  x: number;
  y: number;
}

export interface Ring {
  x: number;
  y: number;
}

export interface Checkpoint {
  /** Gate x position: passing x >= gate counts. */
  x: number;
  /** Respawn point (player center) after a fall. */
  spawnX: number;
  spawnY: number;
}

export interface Palette {
  id: string;
  skyTop: string;
  skyBottom: string;
  /** Main neon color (player, rope). */
  primary: string;
  /** Secondary neon (anchors, signs). */
  secondary: string;
  /** Accent (rings, checkpoints). */
  accent: string;
  /** Building body fill. */
  building: string;
  /** Building outline / far skyline tint. */
  buildingEdge: string;
  /** Window light colors. */
  windows: string[];
  /** Fog / haze color near the street. */
  haze: string;
}

export type Weather = "clear" | "rain" | "fog" | "snow";

export interface Level {
  day: string;
  seed: number;
  /** District name, e.g. "CHROME SPRAWL 07". */
  name: string;
  palette: Palette;
  weather: Weather;
  start: { x: number; y: number };
  finishX: number;
  solids: Solid[];
  anchors: Anchor[];
  rings: Ring[];
  checkpoints: Checkpoint[];
  /** x-bucket spatial index into `solids` (built by `indexLevel`). */
  bucketSize: number;
  bucketMinX: number;
  buckets: number[][];
}

/** Build the x-bucket index. Must be called after solids are final. */
export function indexLevel(level: Level, bucketSize = 256): void {
  let minX = Infinity;
  let maxX = -Infinity;
  for (const s of level.solids) {
    if (s.x < minX) minX = s.x;
    if (s.x + s.w > maxX) maxX = s.x + s.w;
  }
  if (!isFinite(minX)) {
    minX = 0;
    maxX = 0;
  }
  const count = Math.floor((maxX - minX) / bucketSize) + 1;
  const buckets: number[][] = [];
  for (let i = 0; i < count; i++) buckets.push([]);
  level.solids.forEach((s, idx) => {
    const b0 = Math.floor((s.x - minX) / bucketSize);
    const b1 = Math.floor((s.x + s.w - minX) / bucketSize);
    for (let b = b0; b <= b1; b++) buckets[b].push(idx);
  });
  level.bucketSize = bucketSize;
  level.bucketMinX = minX;
  level.buckets = buckets;
}

/**
 * Collect indices of solids overlapping [x0, x1] into `out` (cleared first).
 * May contain duplicates when a solid spans several buckets.
 */
export function solidsInRange(level: Level, x0: number, x1: number, out: number[]): number[] {
  out.length = 0;
  const n = level.buckets.length;
  if (n === 0) return out;
  let b0 = Math.floor((x0 - level.bucketMinX) / level.bucketSize);
  let b1 = Math.floor((x1 - level.bucketMinX) / level.bucketSize);
  if (b1 < 0 || b0 >= n) return out;
  if (b0 < 0) b0 = 0;
  if (b1 >= n) b1 = n - 1;
  for (let b = b0; b <= b1; b++) {
    const list = level.buckets[b];
    for (let i = 0; i < list.length; i++) out.push(list[i]);
  }
  return out;
}

/** First index in a list sorted by x whose x >= value. */
export function lowerBoundX(list: { x: number }[], value: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].x < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
