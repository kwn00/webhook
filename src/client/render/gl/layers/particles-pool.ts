/**
 * Particle pool: struct-of-arrays storage, per-kind physics and the
 * per-instance records the particle shader draws. Pure data and maths (no
 * GL), so it runs anywhere and allocates nothing after construction.
 *
 * Every kind owns a fixed slice of the arrays, used as a ring buffer: a full
 * slice recycles its oldest particle, so a rain of droplets can never evict a
 * firework. Slices are laid out in draw order (alpha-blended kinds first,
 * additive ones after), which lets one instanced draw paint everything in the
 * right order.
 *
 * `step` advances every live particle and writes the visible ones into
 * `inst` (INST_FLOATS floats each):
 *
 *   0..3  centre x, y; half-extent vector of the quad's long axis (direction * half length)
 *   4..7  half width, HDR gain, shape parameter 0, shape parameter 1
 *   8     colour as bytes b, g, r, a (same packing as the sprite batch)
 *   9     mode bytes: shape id, additive (0/255), lit (0..255), unused
 */
import { ParticleKind } from "../frame";

/** Kinds used only inside the Particles layer, after the public `ParticleKind` values. */
export const RING = 10; // round or squashed expanding ring (air ring, hook pulse, shock ring)
export const FLASH = 11; // soft glow that pops and fades; may be stretched into a flare
export const SHELL = 12; // firework shell: climbs, then asks for a burst
export const STAR = 13; // firework star: bright dot with a short tail, twinkles out
export const KINDS = 14;

export const SHAPE_GLOW = 0;
export const SHAPE_STREAK = 1;
export const SHAPE_PUFF = 2;
export const SHAPE_BOX = 3;
export const SHAPE_RING = 4;

export const INST_FLOATS = 10;
export const INST_BYTES = INST_FLOATS * 4;

const { SPARK, EMBER, SMOKE, DUST, SHARD, CONFETTI, PIXEL, DROPLET, RIPPLE, STREAK } = ParticleKind;

/** Slice order = draw order: soft alpha-blended puffs, solid pieces, then everything additive. */
const ORDER = [SMOKE, DUST, SHARD, CONFETTI, RIPPLE, DROPLET, STREAK, EMBER, PIXEL, SPARK, STAR, RING, FLASH, SHELL];
/** Slice sizes by kind id: 4624 live particles on 'high', 2352 on 'low'. */
const CAP_HIGH = [768, 640, 256, 192, 128, 448, 256, 640, 192, 192, 32, 32, 16, 832];
const CAP_LOW = [384, 320, 128, 96, 64, 224, 128, 320, 96, 96, 32, 32, 16, 416];

export const POOL_SIZE = CAP_HIGH.reduce((a, b) => a + b, 0);
export const MAX_DEAD_SHELLS = 16;

const TAU = Math.PI * 2;
const ADD = 255 << 8;
const LIT = 255 << 16;

function alphaByte(a: number): number {
  return a >= 1 ? 255 : a > 0 ? (a * 255 + 0.5) | 0 : 0;
}

/** Cheap repeatable 0..1 noise for glitch jitter (transient visuals only). */
function hash(n: number): number {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
}

export class ParticlePool {
  readonly x = new Float32Array(POOL_SIZE);
  readonly y = new Float32Array(POOL_SIZE);
  readonly vx = new Float32Array(POOL_SIZE);
  readonly vy = new Float32Array(POOL_SIZE);
  readonly age = new Float32Array(POOL_SIZE);
  /** Lifetime in seconds; 0 = free slot. */
  readonly max = new Float32Array(POOL_SIZE);
  readonly size = new Float32Array(POOL_SIZE);
  readonly gain = new Float32Array(POOL_SIZE);
  /** 0..1, fixed at spawn: phase, variant, spin direction. */
  readonly seed = new Float32Array(POOL_SIZE);
  /** Kind-specific extras (ring start radius / squash / angle / thickness, flash stretch, shell colour). */
  readonly a0 = new Float32Array(POOL_SIZE);
  readonly a1 = new Float32Array(POOL_SIZE);
  readonly a2 = new Float32Array(POOL_SIZE);
  readonly color = new Uint32Array(POOL_SIZE);

  /** Instance records of the last `step`. */
  readonly inst: Float32Array;
  private readonly instU: Uint32Array;
  /** Instances written by the last `step`. */
  count = 0;
  /** Live particles after the last `step`. */
  live = 0;

  /** Shells that ended during the last `step`: where, and the colour slot they carried. */
  readonly deadX = new Float32Array(MAX_DEAD_SHELLS);
  readonly deadY = new Float32Array(MAX_DEAD_SHELLS);
  readonly deadTag = new Float32Array(MAX_DEAD_SHELLS);
  dead = 0;

  private readonly start = new Int32Array(KINDS);
  private readonly cap = new Int32Array(KINDS);
  private readonly next = new Int32Array(KINDS);
  /** Slots of the slice that may hold a live particle (high-water mark, reset when the slice empties). */
  private readonly used = new Int32Array(KINDS);

  /** `extra` instance records are reserved after the particles (speed lines). */
  constructor(extra = 0) {
    const buffer = new ArrayBuffer((POOL_SIZE + extra) * INST_BYTES);
    this.inst = new Float32Array(buffer);
    this.instU = new Uint32Array(buffer);
    let at = 0;
    for (let k = 0; k < ORDER.length; k++) {
      this.start[ORDER[k]] = at;
      at += CAP_HIGH[ORDER[k]];
    }
    this.setCapacity(true);
  }

  /** Particles each kind may hold: full slices on 'high', half on 'low'. Drops everything alive. */
  setCapacity(high: boolean): void {
    for (let k = 0; k < KINDS; k++) this.cap[k] = high ? CAP_HIGH[k] : CAP_LOW[k];
    this.clear();
  }

  clear(): void {
    this.max.fill(0);
    this.next.fill(0);
    this.used.fill(0);
    this.count = 0;
    this.live = 0;
    this.dead = 0;
  }

  /** Total particles the pool can hold at the current capacity. */
  get capacity(): number {
    let n = 0;
    for (let k = 0; k < KINDS; k++) n += this.cap[k];
    return n;
  }

  /** Claim a slot (the oldest one when the slice is full) and fill the common fields. Returns its index, -1 when refused. */
  spawn(kind: number, x: number, y: number, vx: number, vy: number, life: number, size: number, color: number, gain: number): number {
    if (!(kind >= 0 && kind < KINDS) || !(life > 0) || !(size > 0)) return -1;
    const n = this.next[kind];
    const i = this.start[kind] + n;
    this.next[kind] = n + 1 >= this.cap[kind] ? 0 : n + 1;
    if (n >= this.used[kind]) this.used[kind] = n + 1;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.age[i] = 0;
    this.max[i] = life;
    this.size[i] = size;
    this.gain[i] = gain;
    this.color[i] = color & 0xffffff;
    this.seed[i] = Math.random();
    this.a0[i] = 0;
    this.a1[i] = 0;
    this.a2[i] = 0;
    return i;
  }

  private put(x: number, y: number, ax: number, ay: number, hw: number, gain: number, p0: number, p1: number, rgb: number, alpha: number, mode: number): void {
    const o = this.count * INST_FLOATS;
    const f = this.inst;
    f[o] = x;
    f[o + 1] = y;
    f[o + 2] = ax;
    f[o + 3] = ay;
    f[o + 4] = hw;
    f[o + 5] = gain;
    f[o + 6] = p0;
    f[o + 7] = p1;
    this.instU[o + 8] = (alphaByte(alpha) << 24) | rgb;
    this.instU[o + 9] = mode;
    this.count++;
  }

  /** Write a record after the particles (speed lines): slot `at` counts from 0 = first record. */
  putAt(at: number, x: number, y: number, ax: number, ay: number, hw: number, gain: number, p0: number, p1: number, rgb: number, alpha: number, shape: number): void {
    const o = at * INST_FLOATS;
    const f = this.inst;
    f[o] = x;
    f[o + 1] = y;
    f[o + 2] = ax;
    f[o + 3] = ay;
    f[o + 4] = hw;
    f[o + 5] = gain;
    f[o + 6] = p0;
    f[o + 7] = p1;
    this.instU[o + 8] = (alphaByte(alpha) << 24) | rgb;
    this.instU[o + 9] = shape | ADD;
  }

  /**
   * Advance every particle by `dt` and rebuild the instance records of those
   * inside the rectangle x0..x1, y0..y1 (world units; a margin for the
   * particle's own reach is added here).
   *
   * @param t     seconds, any monotonic clock (flicker and jitter phases)
   * @param wind  horizontal wind in world units/s
   * @param px    world units covered by one device pixel (thin things never go below it)
   */
  step(dt: number, t: number, wind: number, x0: number, y0: number, x1: number, y1: number, px: number): void {
    const X = this.x;
    const Y = this.y;
    const VX = this.vx;
    const VY = this.vy;
    const AGE = this.age;
    const MAX = this.max;
    const SIZE = this.size;
    const GAIN = this.gain;
    const SEED = this.seed;
    const COLOR = this.color;
    const A0 = this.a0;
    const A1 = this.a1;
    const A2 = this.a2;
    /** Thinnest half width that still covers a pixel. */
    const thin = px * 0.75;
    this.count = 0;
    this.dead = 0;
    let live = 0;

    for (let o = 0; o < ORDER.length; o++) {
      const kind = ORDER[o];
      const used = this.used[kind];
      if (used === 0) continue;
      const a = this.start[kind];
      const b = a + used;
      let alive = 0;

      switch (kind) {
        case SMOKE: {
          // Rises to a slow buoyant drift, leans into the wind, swells and thins out. Lit by the scene.
          const kv = 1 - Math.exp(-1.6 * dt);
          const kw = 1 - Math.exp(-0.9 * dt);
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const sd = SEED[i];
            VX[i] += (wind * 0.4 - VX[i]) * kw;
            VY[i] += (-34 - 30 * sd - VY[i]) * kv;
            const x = (X[i] += VX[i] * dt);
            const y = (Y[i] += VY[i] * dt);
            const u = age / m;
            const r = SIZE[i] * (1 + 1.9 * Math.sqrt(u));
            if (!(x >= x0 - r && x <= x1 + r && y >= y0 - r && y <= y1 + r)) continue;
            const fadeIn = u < 0.14 ? u / 0.14 : 1;
            const out = 1 - u;
            const rot = sd * TAU + (sd - 0.5) * 1.3 * age;
            this.put(x, y, Math.cos(rot) * r, Math.sin(rot) * r, r, GAIN[i], (sd * 4) | 0, 0, COLOR[i], 0.5 * fadeIn * out * Math.sqrt(out), SHAPE_PUFF | LIT);
          }
          break;
        }

        case DUST: {
          // Kicked along the ground: brakes hard, spreads, fades fast. Unlit.
          const kx = Math.exp(-4.2 * dt);
          const ky = Math.exp(-6 * dt);
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const sd = SEED[i];
            VX[i] = VX[i] * kx + wind * 0.12 * dt;
            VY[i] = VY[i] * ky - 14 * dt;
            const x = (X[i] += VX[i] * dt);
            const y = (Y[i] += VY[i] * dt);
            const u = age / m;
            const grow = 1 - (1 - u) * (1 - u);
            const r = SIZE[i] * (0.55 + 1.7 * grow);
            if (!(x >= x0 - r && x <= x1 + r && y >= y0 - r && y <= y1 + r)) continue;
            const out = 1 - u;
            const rot = sd * TAU + (sd - 0.5) * 2 * age;
            // A little wider than tall: it hugs the surface.
            this.put(x, y, Math.cos(rot) * r * 1.25, Math.sin(rot) * r * 1.25, r * 0.8, GAIN[i], (sd * 4) | 0, 0, COLOR[i], 0.55 * out * out * (u < 0.08 ? u / 0.08 : 1), SHAPE_PUFF);
          }
          break;
        }

        case SHARD: {
          // Tumbling triangular chip under full gravity; glints as it turns.
          const k = Math.exp(-0.5 * dt);
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const sd = SEED[i];
            VX[i] *= k;
            VY[i] = VY[i] * k + 1700 * dt;
            const x = (X[i] += VX[i] * dt);
            const y = (Y[i] += VY[i] * dt);
            const s = SIZE[i];
            if (!(x >= x0 - s && x <= x1 + s && y >= y0 - s && y <= y1 + s)) continue;
            const u = age / m;
            const rot = sd * TAU + (sd - 0.5) * 26 * age;
            const glint = 0.55 + 0.45 * Math.abs(Math.sin(rot * 1.7 + sd * 9));
            const h = s * 0.5;
            this.put(x, y, Math.cos(rot) * h, Math.sin(rot) * h, h * (0.45 + 0.4 * sd), GAIN[i] * glint, 1, 0, COLOR[i], u > 0.7 ? (1 - u) / 0.3 : 1, SHAPE_BOX);
          }
          break;
        }

        case CONFETTI: {
          // Paper: soon at terminal velocity, sways, flips (bright face / dark face), rides the wind.
          const k = Math.exp(-2.3 * dt);
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const sd = SEED[i];
            const ph = sd * TAU;
            VX[i] = VX[i] * k + (Math.cos(age * (4 + sd * 3) + ph) * 150 + wind * 0.6) * dt;
            VY[i] = VY[i] * k + 500 * dt;
            const x = (X[i] += VX[i] * dt);
            const y = (Y[i] += VY[i] * dt);
            const s = SIZE[i];
            if (!(x >= x0 - s && x <= x1 + s && y >= y0 - s && y <= y1 + s)) continue;
            const u = age / m;
            const flip = Math.cos(age * (7 + sd * 9) + ph);
            const face = flip < 0 ? -flip : flip;
            const rot = ph + (sd - 0.5) * 7 * age;
            const h = s * 0.5;
            this.put(
              x,
              y,
              Math.cos(rot) * h,
              Math.sin(rot) * h,
              Math.max(h * 0.62 * face, thin),
              GAIN[i] * (flip > 0 ? 0.75 + 0.25 * face : 0.4 + 0.15 * face),
              0,
              0,
              COLOR[i],
              u > 0.82 ? (1 - u) / 0.18 : 1,
              SHAPE_BOX,
            );
          }
          break;
        }

        case RIPPLE: {
          // A flat ring lying on a surface: eases out to its final radius while it thins and fades.
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const x = X[i];
            const y = Y[i];
            const s = SIZE[i];
            if (!(x >= x0 - s && x <= x1 + s && y >= y0 - s && y <= y1 + s)) continue;
            const u = age / m;
            const out = 1 - u;
            const r = s * (0.12 + 0.88 * (1 - out * out));
            const thick = Math.max(px * 1.2, s * 0.09 * out + px * 0.6);
            const inner = Math.max(0, 1 - thick / (r * 0.3));
            this.put(x, y, r, 0, r * 0.3, GAIN[i], inner, 0, COLOR[i], out * Math.sqrt(out), SHAPE_RING | ADD);
          }
          break;
        }

        case DROPLET: {
          // Water: full gravity, hardly any drag, drawn as a short streak along its path.
          const k = Math.exp(-0.35 * dt);
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const vx = (VX[i] = VX[i] * k + wind * 0.08 * dt);
            const vy = (VY[i] = VY[i] * k + 1900 * dt);
            const x = (X[i] += vx * dt);
            const y = (Y[i] += vy * dt);
            if (!(x >= x0 - 30 && x <= x1 + 30 && y >= y0 - 30 && y <= y1 + 30)) continue;
            const u = age / m;
            const s = SIZE[i];
            const sp = Math.sqrt(vx * vx + vy * vy);
            const half = Math.min(Math.max(sp * 0.008, s * 0.3), s * 3);
            const inv = sp > 1e-3 ? half / sp : 0;
            let hw = s * 0.5;
            let alpha = 1 - u * u;
            if (hw < thin) {
              alpha *= hw / thin;
              hw = thin;
            }
            const ax = sp > 1e-3 ? vx * inv : half;
            const ay = vy * inv;
            this.put(x - ax, y - ay, ax, ay, hw, GAIN[i], 0, 0.35, COLOR[i], alpha, SHAPE_STREAK | ADD);
          }
          break;
        }

        case STREAK: {
          // A long thin line that keeps its heading: swells to full length, then shortens and fades.
          const k = Math.exp(-0.9 * dt);
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const vx = (VX[i] *= k);
            const vy = (VY[i] *= k);
            const x = (X[i] += vx * dt);
            const y = (Y[i] += vy * dt);
            const s = SIZE[i];
            if (!(x >= x0 - s && x <= x1 + s && y >= y0 - s && y <= y1 + s)) continue;
            const u = age / m;
            const env = Math.sin(Math.PI * Math.sqrt(u));
            const half = s * 0.5 * (0.35 + 0.65 * env);
            const sp = Math.sqrt(vx * vx + vy * vy);
            const inv = sp > 1e-3 ? half / sp : 0;
            let hw = s * 0.011 + px * 0.5;
            let alpha = env;
            if (hw < thin) {
              alpha *= hw / thin;
              hw = thin;
            }
            this.put(x, y, sp > 1e-3 ? vx * inv : half, vy * inv, hw, GAIN[i], 1, 0, COLOR[i], alpha, SHAPE_STREAK | ADD);
          }
          break;
        }

        case EMBER: {
          // A glowing mote: drifts with the air, wobbles, flickers, sinks very slowly.
          const k = Math.exp(-1.5 * dt);
          const kw = 1 - Math.exp(-0.7 * dt);
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const sd = SEED[i];
            VX[i] = VX[i] * k + (wind * 0.5 - VX[i]) * kw * 0.5;
            VY[i] = VY[i] * k + 36 * dt;
            X[i] += VX[i] * dt;
            const y = (Y[i] += VY[i] * dt);
            const s = SIZE[i];
            const x = X[i] + Math.sin(age * (5 + sd * 4) + sd * TAU) * s * 0.35;
            if (!(x >= x0 - s && x <= x1 + s && y >= y0 - s && y <= y1 + s)) continue;
            const u = age / m;
            const flicker = 0.78 + 0.22 * Math.sin(t * (26 + sd * 20) + sd * 40);
            const r = s * (1 - 0.35 * u);
            this.put(x, y, r, 0, r, GAIN[i] * flicker, 2.6, 0, COLOR[i], (u < 0.1 ? u / 0.1 : 1) * (1 - u), SHAPE_GLOW | ADD);
          }
          break;
        }

        case PIXEL: {
          // Glitch square: snaps to a grid, jumps around it, blinks, never rotates.
          const k = Math.exp(-4.5 * dt);
          const beat = Math.floor(t * 22);
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const sd = SEED[i];
            VX[i] *= k;
            VY[i] = VY[i] * k - 30 * dt;
            X[i] += VX[i] * dt;
            Y[i] += VY[i] * dt;
            const s = SIZE[i];
            const n = beat + sd * 977;
            const jx = (hash(n) - 0.5) * s * 1.6;
            const jy = (hash(n + 31.7) - 0.5) * s * 1.6;
            const x = Math.round((X[i] + jx) / s) * s;
            const y = Math.round((Y[i] + jy) / s) * s;
            if (!(x >= x0 - s && x <= x1 + s && y >= y0 - s && y <= y1 + s)) continue;
            const u = age / m;
            const blink = hash(n + 7.3) > 0.22 ? 1 : 0.25;
            const h = s * 0.5 * (1 - 0.45 * u);
            this.put(x, y, h, 0, h, GAIN[i], 0, 0, COLOR[i], (1 - u) * blink, SHAPE_BOX | ADD);
          }
          break;
        }

        case SPARK: {
          // Hot metal: a streak along its velocity, falls, cools from white to its colour, thins out.
          const k = Math.exp(-3 * dt);
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const vx = (VX[i] *= k);
            const vy = (VY[i] = VY[i] * k + 1100 * dt);
            const x = (X[i] += vx * dt);
            const y = (Y[i] += vy * dt);
            if (!(x >= x0 - 60 && x <= x1 + 60 && y >= y0 - 60 && y <= y1 + 60)) continue;
            const u = age / m;
            const out = 1 - u;
            const s = SIZE[i];
            const sp = Math.sqrt(vx * vx + vy * vy);
            const half = Math.min(sp * 0.013, s * 9) + s * 0.25;
            const inv = sp > 1e-3 ? half / sp : 0;
            let hw = s * 0.5 * (0.5 + 0.5 * out);
            let alpha = u > 0.65 ? out / 0.35 : 1;
            if (hw < thin) {
              alpha *= hw / thin;
              hw = thin;
            }
            const ax = sp > 1e-3 ? vx * inv : half;
            const ay = vy * inv;
            this.put(x - ax, y - ay, ax, ay, hw, GAIN[i] * (0.25 + 0.75 * out * out), 0, 0.08, COLOR[i], alpha, SHAPE_STREAK | ADD);
          }
          break;
        }

        case STAR: {
          // Firework star: flung out, slows quickly, hangs and sinks, twinkles before it dies.
          const k = Math.exp(-2.2 * dt);
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const sd = SEED[i];
            const vx = (VX[i] = VX[i] * k + wind * 0.05 * dt);
            const vy = (VY[i] = VY[i] * k + 230 * dt);
            const x = (X[i] += vx * dt);
            const y = (Y[i] += vy * dt);
            if (!(x >= x0 - 60 && x <= x1 + 60 && y >= y0 - 60 && y <= y1 + 60)) continue;
            const u = age / m;
            const out = 1 - u;
            const s = SIZE[i];
            const sp = Math.sqrt(vx * vx + vy * vy);
            const half = Math.min(sp * 0.03, s * 11) + s * 0.4;
            const inv = sp > 1e-3 ? half / sp : 0;
            const twinkle = u > 0.55 ? 0.45 + 0.55 * Math.abs(Math.sin(t * (30 + sd * 25) + sd * 50)) : 1;
            let hw = s * 0.5 * (0.6 + 0.4 * out);
            let alpha = (u > 0.7 ? out / 0.3 : 1) * twinkle;
            if (hw < thin) {
              alpha *= hw / thin;
              hw = thin;
            }
            const ax = sp > 1e-3 ? vx * inv : half;
            const ay = vy * inv;
            this.put(x - ax, y - ay, ax, ay, hw, GAIN[i] * (0.3 + 0.7 * out), 0, 0.02, COLOR[i], alpha, SHAPE_STREAK | ADD);
          }
          break;
        }

        case RING: {
          // a0 = start radius, a1 = squash across its axis (1 = round), a2 = axis angle; vx = thickness, size = end radius.
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const x = X[i];
            const y = Y[i];
            const u = age / m;
            const out = 1 - u;
            const r = A0[i] + (SIZE[i] - A0[i]) * (1 - out * out);
            if (!(x >= x0 - r && x <= x1 + r && y >= y0 - r && y <= y1 + r) || !(r > 0.5)) continue;
            const squash = A1[i];
            const thick = Math.max(px * 1.2, VX[i] * (0.35 + 0.65 * out));
            const inner = Math.max(0, 1 - thick / (r * squash));
            const ang = A2[i];
            this.put(x, y, Math.cos(ang) * r, Math.sin(ang) * r, r * squash, GAIN[i] * (0.4 + 0.6 * out), inner, 0, COLOR[i], out, SHAPE_RING | ADD);
          }
          break;
        }

        case FLASH: {
          // a0 = stretch across its axis (1 = round, small = a thin flare), a1 = axis angle.
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            if (age >= m) {
              MAX[i] = 0;
              continue;
            }
            alive++;
            const x = (X[i] += VX[i] * dt);
            const y = (Y[i] += VY[i] * dt);
            const u = age / m;
            const out = 1 - u;
            const r = SIZE[i] * (0.55 + 0.45 * Math.sqrt(u));
            if (!(x >= x0 - r && x <= x1 + r && y >= y0 - r && y <= y1 + r)) continue;
            const ang = A1[i];
            this.put(x, y, Math.cos(ang) * r, Math.sin(ang) * r, r * A0[i], GAIN[i], 2.2, 0, COLOR[i], out * out, SHAPE_GLOW | ADD);
          }
          break;
        }

        case SHELL: {
          // Climbs against its own gravity; the layer reads `dead*` to burst it where it ends. a0 = colour tag.
          for (let i = a; i < b; i++) {
            const m = MAX[i];
            if (m <= 0) continue;
            const age = (AGE[i] += dt);
            const vy = (VY[i] += 1200 * dt);
            const vx = VX[i];
            const x = (X[i] += vx * dt);
            const y = (Y[i] += vy * dt);
            if (age >= m) {
              MAX[i] = 0;
              if (this.dead < MAX_DEAD_SHELLS) {
                this.deadX[this.dead] = x;
                this.deadY[this.dead] = y;
                this.deadTag[this.dead] = A0[i];
                this.dead++;
              }
              continue;
            }
            alive++;
            if (!(x >= x0 - 60 && x <= x1 + 60 && y >= y0 - 60 && y <= y1 + 60)) continue;
            const s = SIZE[i];
            const sp = Math.sqrt(vx * vx + vy * vy);
            const half = Math.min(sp * 0.035, 34) + s;
            const inv = sp > 1e-3 ? half / sp : 0;
            const ax = vx * inv;
            const ay = vy * inv;
            this.put(x - ax, y - ay, ax, ay, Math.max(s * 0.5, thin), GAIN[i], 0, 0.02, COLOR[i], 1, SHAPE_STREAK | ADD);
          }
          break;
        }

        default:
          break;
      }

      if (alive === 0) {
        // Empty slice: restart it so the next scan is short.
        this.used[kind] = 0;
        this.next[kind] = 0;
      }
      live += alive;
    }
    this.live = live;
  }
}
