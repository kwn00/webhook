/**
 * Tiling fbm noise as raw bytes, for the R8 "air" textures of the weather,
 * street and foreground layers (fog banks, haze wisps, wet asphalt). Pure data,
 * no GL: each layer uploads its own copy in `init` (64 KB + mips at 256).
 *
 *   const tex = Texture.fromData(st, 256, 256, tilingNoise(256, 7), { format: "r8", wrap: "repeat", mipmaps: true });
 *
 * Value noise summed over `octaves`, every octave periodic over the texture so
 * it repeats without a seam, stretched to the full 0..255 range.
 */

function lattice(period: number, seed: number): Float32Array {
  const out = new Float32Array(period * period);
  let s = (seed ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < out.length; i++) {
    // xorshift32: cheap, deterministic, good enough for a noise lattice.
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    out[i] = s / 4294967296;
  }
  return out;
}

export function tilingNoise(size: number, seed: number, octaves = 5, baseCells = 4): Uint8Array {
  const acc = new Float32Array(size * size);
  let amp = 0.5;
  let cells = baseCells;
  for (let o = 0; o < octaves && cells <= size; o++) {
    const lat = lattice(cells, seed + o * 7919);
    const k = cells / size;
    for (let y = 0; y < size; y++) {
      const fy = y * k;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      const r0 = (y0 % cells) * cells;
      const r1 = ((y0 + 1) % cells) * cells;
      for (let x = 0; x < size; x++) {
        const fx = x * k;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const c0 = x0 % cells;
        const c1 = (x0 + 1) % cells;
        const a = lat[r0 + c0] + (lat[r0 + c1] - lat[r0 + c0]) * sx;
        const b = lat[r1 + c0] + (lat[r1 + c1] - lat[r1 + c0]) * sx;
        acc[y * size + x] += (a + (b - a) * sy) * amp;
      }
    }
    amp *= 0.5;
    cells *= 2;
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < acc.length; i++) {
    if (acc[i] < lo) lo = acc[i];
    if (acc[i] > hi) hi = acc[i];
  }
  const out = new Uint8Array(size * size);
  const span = hi - lo > 1e-6 ? 255 / (hi - lo) : 0;
  for (let i = 0; i < acc.length; i++) out[i] = Math.round((acc[i] - lo) * span);
  return out;
}
