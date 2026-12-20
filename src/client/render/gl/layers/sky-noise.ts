/**
 * Tileable noise for the sky and the backdrop: one 256 x 256 RGBA8 image whose
 * four channels are independent fractal value noises that wrap seamlessly, so
 * shaders get clouds, mist and wobble from a texture fetch instead of fbm
 * loops (the sky is a full-screen pass on fill-rate bound phones).
 *
 *   R  fbm, base period 4   large soft cloud masses
 *   G  fbm, base period 4   a second, unrelated field (warp, colour variation)
 *   B  fbm, base period 8   wisps / rays
 *   A  fbm, base period 16  fine grain
 *
 * Every channel is stretched to the full 0..255 range with a mean near 0.5.
 * The pixels are built once per page (CPU side, about 15 ms) and kept: a
 * context restore only has to upload them again.
 */
export const NOISE_SIZE = 256;

let cached: Uint8Array | null = null;

function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** One channel: `octaves` of value noise, the first with `period` cells per tile, each next one twice as fine. */
function channel(out: Float32Array, size: number, period: number, octaves: number, seed: number): void {
  out.fill(0);
  let amp = 0.5;
  for (let o = 0; o < octaves; o++) {
    const p = period << o;
    const lattice = new Float32Array(p * p);
    for (let i = 0; i < p * p; i++) lattice[i] = hash(i % p, (i / p) | 0, seed + o * 101);
    const k = p / size;
    for (let y = 0; y < size; y++) {
      const fy = y * k;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
      const r0 = (y0 % p) * p;
      const r1 = ((y0 + 1) % p) * p;
      for (let x = 0; x < size; x++) {
        const fx = x * k;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
        const c0 = x0 % p;
        const c1 = (x0 + 1) % p;
        const a = lattice[r0 + c0] + (lattice[r0 + c1] - lattice[r0 + c0]) * sx;
        const b = lattice[r1 + c0] + (lattice[r1 + c1] - lattice[r1 + c0]) * sx;
        out[y * size + x] += amp * (a + (b - a) * sy);
      }
    }
    amp *= 0.5;
  }
}

/** RGBA8 pixels of the noise tile (shared, read-only). */
export function noisePixels(): Uint8Array {
  if (cached) return cached;
  const size = NOISE_SIZE;
  const n = size * size;
  const px = new Uint8Array(n * 4);
  const tmp = new Float32Array(n);
  const periods = [4, 4, 8, 16];
  const octaves = [5, 5, 4, 3];
  for (let c = 0; c < 4; c++) {
    channel(tmp, size, periods[c], octaves[c], 0x51f15e + c * 7919);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < n; i++) {
      if (tmp[i] < lo) lo = tmp[i];
      if (tmp[i] > hi) hi = tmp[i];
    }
    const k = 255 / Math.max(1e-6, hi - lo);
    for (let i = 0; i < n; i++) px[i * 4 + c] = Math.round((tmp[i] - lo) * k);
  }
  cached = px;
  return px;
}

/** Integer hash to 0..1 for seeded per-day choices and schedules (no allocation). */
export function hash01(a: number, b: number): number {
  return hash(a | 0, b | 0, 0x2c1b3c6d);
}
