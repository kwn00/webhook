/**
 * Particles: every transient effect of the game, and the particle service
 * other layers spawn through (`f.particles.emit`, see `ParticleSink`).
 *
 *   FX     all world particles: one instanced draw (alpha-blended puffs and
 *          pieces first, additive sparks and light after)
 *   FRONT  speed lines streaking past the lens at high speed: one more
 *          instanced draw from the same buffer, only while they show
 *
 * The pool, the physics of each kind and the instance records live in
 * particles-pool.ts; the program and the puff texture in particles-shader.ts.
 * This file owns the GPU objects and the choreography: what every `FxEvent`
 * of the simulation looks like (bursts, rings, flashes, short-lived lights,
 * `post` shockwaves / flashes / kicks) and the finish fireworks.
 *
 * Nothing here allocates after construction. Looks are transient, so
 * `Math.random` is fine.
 */
import { PLAYER_RADIUS, STREET_Y } from "@/game/constants";
import type { Level } from "@/game/level";
import type { FxEvent, Quality } from "../../../types";
import { Mesh } from "../core/mesh";
import type { Program } from "../core/shader";
import type { Texture } from "../core/texture";
import { type FrameCtx, type Layer, ParticleKind, type ParticleSink, Pass, type RenderCtx } from "../frame";
import { type GLTheme, mixHex } from "../theme";
import { FLASH, INST_BYTES, POOL_SIZE, ParticlePool, RING, SHAPE_STREAK, SHELL, STAR } from "./particles-pool";
import { PARTICLE_FS, PARTICLE_VS, createPuffTexture } from "./particles-shader";

const { SPARK, EMBER, DUST, SHARD, CONFETTI, PIXEL, DROPLET, RIPPLE, STREAK } = ParticleKind;

const TAU = Math.PI * 2;
const UP = -Math.PI / 2;
const R = PLAYER_RADIUS;
/** Ring burst: half width of the lane kept clear around the runner's flight line, and the cosine of the cone of radial streaks left out around it. */
const LANE_HALF = 34;
const LANE_COS = Math.cos(0.6);

/** Short-lived lights: x, y, radius, intensity, life, max life, r, g, b. */
const FLARES = 16;
const FLARE_STRIDE = 9;

const MAX_LINES = 56;
/** Smoothed speed (0..1) where speed lines start, and where they are at full strength. */
const LINES_FROM = 0.46;
const LINES_FULL = 0.9;

const MAX_SHELLS = 12;
const SHELL_GRAVITY = 1200;
const CONFETTI_TIME = 2.8;
/** Texture unit of the puff texture (unit 0 is the sprite batch's). */
const PUFF_UNIT = 1;

function clamp01(v: number): number {
  return v > 0 ? (v < 1 ? v : 1) : 0;
}

/** Highest roof (building/tower) under world x, or the start roof height. */
function roofAt(level: Level, x: number): number {
  let best = Infinity;
  for (const s of level.solids) {
    if (s.kind !== "building" && s.kind !== "tower") continue;
    if (x < s.x || x > s.x + s.w) continue;
    if (s.y < best) best = s.y;
  }
  return Number.isFinite(best) ? best : level.start.y + PLAYER_RADIUS + 1;
}

export class Particles implements Layer, ParticleSink {
  private rc: RenderCtx | null = null;
  private level: Level | null = null;
  private readonly pool = new ParticlePool(MAX_LINES);
  private prog: Program | null = null;
  private mesh: Mesh | null = null;
  private puff: Texture | null = null;
  private high = true;
  /** Burst size multiplier: 1 on 'high', 0.5 on 'low'. */
  private density = 1;
  /** The instance buffer still has to be uploaded this frame. */
  private dirty = false;
  /**
   * Gain of the big bursts the runner flies through (ring, checkpoint). Additive light on a pale sky (fog, snow)
   * reaches white much sooner than on a dark one: at full gain a ring pass there was a white-out some 100 CSS px
   * wide for a tenth of a second, with the runner inside it.
   */
  private burst = 1;

  private readonly flares = new Float32Array(FLARES * FLARE_STRIDE);
  private flareNext = 0;

  // Palette colours of the day (0xRRGGBB).
  private cPrimary = 0xffffff;
  private cPrimaryHot = 0xffffff;
  private cSecondary = 0xffffff;
  private cAccent = 0xffffff;
  private cAccentHot = 0xffffff;
  private cDanger = 0xff2448;
  private cDangerHot = 0xff91a3;
  private cDust = 0x808080;
  private cLine = 0xffffff;

  /** Player velocity of the last frame (events carry none). */
  private pvx = 0;
  private pvy = 0;

  // Speed lines, in CSS px.
  private readonly lineX = new Float32Array(MAX_LINES);
  private readonly lineY = new Float32Array(MAX_LINES);
  private readonly lineSeed = new Float32Array(MAX_LINES);
  private lineCount = MAX_LINES;
  private lineK = 0;
  private lineDrawn = 0;
  private headX = 1;
  private headY = 0;
  private linesPlaced = false;

  // Finish celebration.
  private readonly shellAt = new Float64Array(MAX_SHELLS);
  private readonly shellX = new Float32Array(MAX_SHELLS);
  private readonly shellH = new Float32Array(MAX_SHELLS);
  private shells = 0;
  private shellRoof = 0;
  private confettiUntil = -1;
  private confettiX = 0;
  private confettiY = 0;
  private confettiDebt = 0;
  private finishAt = -100;

  init(rc: RenderCtx): void {
    this.rc = rc;
    this.prog = rc.programs.create("particles", PARTICLE_VS, PARTICLE_FS);
    this.prog.sampler("uPuff", PUFF_UNIT);
    this.puff = createPuffTexture(rc.st);
    this.mesh = new Mesh(rc.st, {
      instances: {
        stride: INST_BYTES,
        capacity: POOL_SIZE + MAX_LINES,
        dynamic: true,
        attribs: [
          { loc: 1, size: 4, offset: 0 },
          { loc: 2, size: 4, offset: 16 },
          { loc: 3, size: 4, offset: 32, type: rc.gl.UNSIGNED_BYTE, normalized: true },
          { loc: 4, size: 4, offset: 36, type: rc.gl.UNSIGNED_BYTE, normalized: true },
        ],
      },
    });
    rc.particles = this;
  }

  setLevel(level: Level, theme: GLTheme): void {
    this.level = level;
    this.cPrimary = theme.primary.hex;
    this.cPrimaryHot = theme.primaryHot.hex;
    this.cSecondary = theme.secondary.hex;
    this.cAccent = theme.accent.hex;
    this.cAccentHot = theme.accentHot.hex;
    this.cDanger = theme.danger.hex;
    this.cDangerHot = theme.dangerHot.hex;
    this.cDust = mixHex(mixHex(theme.edge.hex, theme.haze.hex, 0.35), 0xffffff, 0.3);
    this.cLine = mixHex(theme.primary.hex, 0xffffff, 0.6);
    this.burst = theme.weather === "fog" || theme.weather === "snow" ? 0.6 : 1;
    this.pool.clear();
    this.flares.fill(0);
    this.shells = 0;
    this.confettiUntil = -1;
    this.finishAt = -100;
    this.lineK = 0;
    this.linesPlaced = false;
  }

  setQuality(q: Quality): void {
    const high = q === "high";
    if (high === this.high) return;
    this.high = high;
    this.density = high ? 1 : 0.5;
    this.lineCount = high ? MAX_LINES : MAX_LINES >> 1;
    this.pool.setCapacity(high);
  }

  // ------------------------------------------------------------------ the sink

  /** `ParticleSink`: spawn one particle of a public kind. */
  emit(kind: ParticleKind, x: number, y: number, vx: number, vy: number, life: number, size: number, color: number, gain: number): void {
    if (kind > STREAK) return;
    this.pool.spawn(kind, x, y, vx, vy, life, size, color, gain);
  }

  // ------------------------------------------------------------------ building blocks

  /** `n` particles from (x, y) within `spread` radians around `dir`, speeds v0..v1, colours picked from c0 / c1. */
  private fan(kind: number, n: number, x: number, y: number, dir: number, spread: number, v0: number, v1: number, life: number, size: number, c0: number, c1: number, gain: number, jitter = 0): void {
    const count = Math.max(1, Math.round(n * this.density));
    const pool = this.pool;
    for (let k = 0; k < count; k++) {
      const a = dir + (Math.random() - 0.5) * spread;
      const s = v0 + (v1 - v0) * Math.random();
      const jx = jitter > 0 ? (Math.random() - 0.5) * jitter : 0;
      const jy = jitter > 0 ? (Math.random() - 0.5) * jitter : 0;
      pool.spawn(kind, x + jx, y + jy, Math.cos(a) * s, Math.sin(a) * s, life * (0.6 + 0.4 * Math.random()), size * (0.7 + 0.6 * Math.random()), Math.random() < 0.5 ? c0 : c1, gain);
    }
  }

  /** Expanding (or, with r0 > r1, contracting) ring. `squash` < 1 flattens it across the axis at `angle`. */
  private ring(x: number, y: number, r0: number, r1: number, life: number, color: number, gain: number, thickness: number, squash = 1, angle = 0): void {
    const pool = this.pool;
    const i = pool.spawn(RING, x, y, thickness, 0, life, r1, color, gain);
    if (i < 0) return;
    pool.a0[i] = r0;
    pool.a1[i] = squash;
    pool.a2[i] = angle;
  }

  /** Soft glow that pops and fades. `stretch` < 1 squeezes it into a flare along `angle`. */
  private flash(x: number, y: number, radius: number, life: number, color: number, gain: number, stretch = 1, angle = 0): void {
    const pool = this.pool;
    const i = pool.spawn(FLASH, x, y, 0, 0, life, radius, color, gain);
    if (i < 0) return;
    pool.a0[i] = stretch;
    pool.a1[i] = angle;
  }

  /** A light that fades out over `life` seconds. */
  private flare(x: number, y: number, radius: number, intensity: number, life: number, color: number): void {
    const o = this.flareNext * FLARE_STRIDE;
    this.flareNext = (this.flareNext + 1) % FLARES;
    const d = this.flares;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = radius;
    d[o + 3] = intensity;
    d[o + 4] = d[o + 5] = life;
    d[o + 6] = ((color >> 16) & 255) / 255;
    d[o + 7] = ((color >> 8) & 255) / 255;
    d[o + 8] = (color & 255) / 255;
  }

  // ------------------------------------------------------------------ choreography

  fx(ev: FxEvent, t: number): void {
    const rc = this.rc;
    if (!rc) return;
    const post = rc.post;
    const th = rc.theme;
    const p = clamp01(ev.power);
    const x = ev.x;
    const y = ev.y;
    const prim = this.cPrimary;
    const hot = this.cPrimaryHot;
    const acc = this.cAccent;
    const white = 0xffffff;

    switch (ev.type) {
      case "fire": {
        // Muzzle flick: a flare along the shot and a few sparks leaving with it.
        const dir = Math.atan2(ev.y2 - y, ev.x2 - x);
        const mx = x + Math.cos(dir) * 16;
        const my = y + Math.sin(dir) * 16;
        this.flash(mx, my, 34, 0.1, prim, 2.4, 0.3, dir);
        this.flash(x, y, 22, 0.08, white, 1.6);
        this.fan(SPARK, 4, mx, my, dir, 0.4, 500, 1000, 0.16, 1.7, hot, white, 3.6);
        this.flare(x, y, 150, 0.9, 0.1, prim);
        break;
      }

      case "attach": {
        const hx = ev.x2;
        const hy = ev.y2;
        // Back along the rope: sparks spray off the surface towards the player.
        const back = Math.atan2(y - hy, x - hx);
        if (p > 0.9) {
          // A drone: its field snaps shut around the claw.
          const sec = this.cSecondary;
          this.fan(SPARK, 18, hx, hy, 0, TAU, 220, 680, 0.42, 2.2, sec, white, 4.5);
          this.fan(EMBER, 6, hx, hy, 0, TAU, 30, 140, 0.8, 5, sec, sec, 2.2, 10);
          this.ring(hx, hy, 10, 78, 0.34, sec, 3.4, 3.2);
          this.ring(hx, hy, 6, 44, 0.2, white, 2.6, 2);
          this.flash(hx, hy, 64, 0.16, sec, 1.5);
          this.flash(hx, hy, 120, 0.2, sec, 1, 0.1, 0);
          this.flare(hx, hy, 300, 2.4, 0.28, sec);
        } else {
          const ledge = p > 0.7;
          const c = ledge ? acc : prim;
          this.fan(SPARK, ledge ? 16 : 12, hx, hy, back, 2.3, 260, 760, 0.36, 2.1, c, white, 4.2);
          this.fan(EMBER, 3, hx, hy, back, 2.6, 30, 120, 0.6, 4, c, c, 2);
          this.fan(DUST, 3, hx, hy, back, 2.4, 40, 140, 0.4, 7, this.cDust, this.cDust, 1);
          this.ring(hx, hy, 6, ledge ? 58 : 46, 0.26, c, 2.8, 2.6);
          this.flash(hx, hy, 44, 0.13, c, 1.5);
          this.flare(hx, hy, 220, 1.7, 0.22, c);
        }
        break;
      }

      case "miss":
        // The claw closes on nothing: a small fizzle at the end of the rope.
        this.fan(PIXEL, 5, ev.x2, ev.y2, 0, TAU, 20, 110, 0.3, 3, prim, hot, 1.8, 6);
        this.fan(EMBER, 3, ev.x2, ev.y2, 0, TAU, 20, 80, 0.45, 3.5, prim, prim, 1.4);
        this.ring(ev.x2, ev.y2, 4, 24, 0.22, prim, 1.5, 1.6);
        break;

      case "release": {
        // An air ring left where the runner let go, facing the way they fly, and embers shed by the claw.
        const sp = Math.sqrt(this.pvx * this.pvx + this.pvy * this.pvy);
        const heading = sp > 1 ? Math.atan2(this.pvy, this.pvx) : 0;
        this.ring(x, y, 10, 30 + 34 * p, 0.3, prim, 1.5 + 1.5 * p, 2.2, 0.42, heading + Math.PI / 2);
        this.fan(EMBER, 4, x, y, heading + Math.PI, 1.2, 40, 160 + 200 * p, 0.6, 4, prim, hot, 2);
        this.fan(SPARK, 3, ev.x2, ev.y2, Math.PI / 2, 1.6, 60, 240, 0.3, 1.6, prim, white, 2.6);
        break;
      }

      case "ring": {
        const sp = Math.sqrt(this.pvx * this.pvx + this.pvy * this.pvy);
        const heading = sp > 1 ? Math.atan2(this.pvy, this.pvx) : 0;
        const hx = Math.cos(heading);
        const hy = Math.sin(heading);
        const g = this.burst;
        // Gains are kept moderate on purpose: thirty-odd hot things inside one hoop add up in the bloom, and over a
        // bright sky their sum filled the hoop in to a white ball that hid the runner.
        this.fan(SPARK, 20, x, y, 0, TAU, 320, 900, 0.5, 2.4, acc, white, 3.2 * g, 50);
        this.fan(EMBER, 12, x, y, 0, TAU, 40, 220, 0.9, 5, acc, this.cAccentHot, 2.2 * g, 70);
        // Radial streaks start on the hoop and fly outward. None go the runner's way: they travel at the runner's
        // own speed and would cover it for their whole life.
        const n = Math.max(6, Math.round(22 * this.density));
        for (let k = 0; k < n; k++) {
          const a = (k / n) * TAU + Math.random() * 0.25;
          const cs = Math.cos(a);
          const sn = Math.sin(a);
          if (cs * hx + sn * hy > LANE_COS) continue;
          const v = 520 + Math.random() * 700;
          this.pool.spawn(STREAK, x + cs * 66, y + sn * 66, cs * v, sn * v, 0.26 + Math.random() * 0.16, 60 + Math.random() * 80, k % 3 === 0 ? white : acc, 1.7 * g);
        }
        // The boost itself: streaks thrown ahead of the runner, on both sides of the flight line and fanning out a
        // little. The lane between them stays empty, so the runner is never behind its own speed lines.
        const fwd = Math.max(4, Math.round(8 * this.density));
        for (let k = 0; k < fwd; k++) {
          const side = k % 2 === 0 ? 1 : -1;
          const off = side * (LANE_HALF + Math.random() * 36);
          const a = heading + side * (0.05 + Math.random() * 0.2);
          const v = 900 + Math.random() * 800;
          this.pool.spawn(STREAK, x - hy * off, y + hx * off, Math.cos(a) * v, Math.sin(a) * v, 0.18 + Math.random() * 0.12, 80 + Math.random() * 60, k % 4 < 2 ? acc : white, 1.6 * g);
        }
        this.ring(x, y, 58, 180, 0.46, acc, 2.3 * g, 4);
        this.ring(x, y, 40, 116, 0.3, white, 1.5 * g, 2);
        // The burst is rings and streaks, hollow in the middle: the runner flies through its centre and must stay
        // visible there. Only a small, short pop of light on the spot, and the flare lies across the flight line
        // (in the hoop's plane), not along it.
        this.flash(x, y, 92, 0.15, acc, 0.55 * g);
        this.flash(x, y, 300, 0.26, acc, 0.6 * g, 0.07, heading + Math.PI / 2);
        this.flare(x, y, 440, 2.2, 0.42, acc);
        post.shockwave(x, y, 290, 18, 0.5);
        post.flash(th.accent, (0.05 + 0.04 * p) * g);
        post.kick(0.002 + 0.003 * p);
        break;
      }

      case "checkpoint": {
        const cp = this.level && ev.index >= 0 && ev.index < this.level.checkpoints.length ? this.level.checkpoints[ev.index] : null;
        const roof = cp ? cp.spawnY + R + 1 : y + 200;
        // Motes and streaks climb the beam; a sheet of light crosses the roof.
        // (Moderate gains: everything here stacks inside a beam 60 units wide, and the gate's tag must stay readable.)
        const g = this.burst;
        const n = Math.round(36 * this.density);
        for (let k = 0; k < n; k++) {
          const py = roof - Math.random() * 520;
          this.pool.spawn(EMBER, x + (Math.random() - 0.5) * 90, py, (Math.random() - 0.5) * 90, -120 - Math.random() * 380, 0.8 + Math.random() * 0.9, 4 + Math.random() * 3, k % 3 === 0 ? prim : acc, 1.9 * g);
        }
        const s = Math.round(12 * this.density);
        for (let k = 0; k < s; k++) {
          this.pool.spawn(STREAK, x + (Math.random() - 0.5) * 70, roof - Math.random() * 300, 0, -700 - Math.random() * 800, 0.3 + Math.random() * 0.2, 70 + Math.random() * 90, k % 2 === 0 ? acc : white, 1.5 * g);
        }
        this.ring(x, roof, 20, 320, 0.6, acc, 1.5 * g, 5, 0.22);
        this.ring(x, y, 12, 90, 0.34, white, 2 * g, 2.4);
        this.flash(x, y, 480, 0.34, acc, 0.5 * g, 0.07, UP);
        this.flash(x, roof, 110, 0.3, acc, 0.6 * g, 0.35, 0);
        this.flare(x, y, 480, 1.2, 0.5, acc);
        post.flash(th.accent, 0.12 * g);
        break;
      }

      case "fall": {
        if (y < STREET_Y - 1) {
          // Manual respawn: the runner glitches out where they are.
          this.fan(PIXEL, 30, x, y, 0, TAU, 60, 340, 0.5, 5, prim, hot, 2.4, 18);
          this.ring(x, y, 8, 74, 0.3, prim, 2.4, 2.6);
          this.flash(x, y, 60, 0.16, hot, 2.2);
          this.flare(x, y, 240, 1.6, 0.25, prim);
          post.kick(0.003);
          break;
        }
        const red = this.cDanger;
        const redHot = this.cDangerHot;
        const k = 0.6 + 0.5 * p;
        // The street takes the runner: a red eruption, shrapnel, a glitching column where they fell.
        this.fan(SPARK, 56, x, STREET_Y - 4, UP, 2.4, 450 * k, 1500 * k, 0.8, 3.2, red, red, 3.2, 40);
        this.fan(SHARD, 16, x, STREET_Y - 6, UP, 2, 320, 980, 1.1, 11, red, redHot, 2.2, 30);
        this.fan(EMBER, 22, x, STREET_Y - 10, UP, 2.6, 60, 320, 1.4, 6, red, redHot, 2.4, 60);
        this.fan(PIXEL, 26, x, STREET_Y - 90, UP, 0.5, 40, 520, 0.6, 8, red, white, 2.4, 60);
        this.fan(DUST, 10, x, STREET_Y - 8, UP, 3, 120, 420, 0.8, 22, mixHex(red, 0x000000, 0.55), mixHex(red, 0x000000, 0.7), 1, 30);
        this.ring(x, STREET_Y, 12, 460, 0.7, red, 3.4, 9, 0.17);
        this.ring(x, STREET_Y, 10, 260, 0.5, redHot, 2.6, 4, 0.17);
        this.flash(x, STREET_Y - 10, 300, 0.32, red, 1.5);
        this.flash(x, STREET_Y - 4, 640, 0.36, red, 1.5, 0.06, 0);
        this.flare(x, STREET_Y - 20, 580, 3, 0.6, red);
        post.shockwave(x, STREET_Y, 440, 24, 0.6);
        post.flash(th.danger, 0.3);
        post.kick(0.007);
        break;
      }

      case "respawn": {
        // Beam-in: a column of light, pixels raining into place, a ring closing on the runner.
        this.flash(x, y - 110, 260, 0.34, prim, 1.6, 0.06, UP);
        this.flash(x, y, 56, 0.3, hot, 1.3);
        const n = Math.round(30 * this.density);
        for (let k = 0; k < n; k++) {
          this.pool.spawn(PIXEL, x + (Math.random() - 0.5) * 30, y - 20 - Math.random() * 240, 0, 500 + Math.random() * 600, 0.3 + Math.random() * 0.35, 4 + Math.random() * 3, k % 3 === 0 ? 0xffffff : prim, 2.2);
        }
        this.ring(x, y, 78, 8, 0.36, prim, 2.6, 2.6);
        this.ring(x, y + R, 6, 60, 0.4, hot, 1.6, 2, 0.22);
        this.flare(x, y, 320, 1.9, 0.42, prim);
        break;
      }

      case "finish":
        this.celebrate(x, y, t);
        post.shockwave(x, y, 420, 20, 0.7);
        post.flash(th.accent, 0.26);
        post.kick(0.004);
        break;

      case "land": {
        const fy = y + R;
        const dust = this.cDust;
        // Dust kicked out both ways along the roof, sparks for hard landings, a ring on the surface.
        this.fan(DUST, 3 + 7 * p, x, fy - 2, Math.PI, 0.5, 60 + 200 * p, 200 + 520 * p, 0.55, 8 + 6 * p, dust, dust, 1, 8);
        this.fan(DUST, 3 + 7 * p, x, fy - 2, 0, 0.5, 60 + 200 * p, 200 + 520 * p, 0.55, 8 + 6 * p, dust, dust, 1, 8);
        if (p > 0.28) this.fan(SPARK, 4 + 16 * p, x, fy - 2, UP, 2.7, 160 + 200 * p, 380 + 620 * p, 0.34, 2, prim, white, 3.8, 10);
        if (rc.env.wetness > 0.4) {
          this.pool.spawn(RIPPLE, x, fy, 0, 0, 0.5, 34 + 60 * p, mixHex(prim, white, 0.4), 1.5);
          this.pool.spawn(RIPPLE, x, fy, 0, 0, 0.32, 18 + 30 * p, white, 1.2);
          this.fan(DROPLET, 6 + 10 * p, x, fy - 2, UP, 2.2, 140, 380 + 300 * p, 0.5, 2.2, mixHex(prim, white, 0.6), white, 1.6, 14);
        } else {
          this.ring(x, fy, 6, 28 + 56 * p, 0.3, prim, 1.6, 2, 0.2);
        }
        this.flare(x, fy, 170, 0.5 + 1.1 * p, 0.2, prim);
        break;
      }

      case "vault": {
        // Over the ledge: a quick puff behind the feet and a scrape of sparks off the edge.
        const back = this.pvx >= 0 ? Math.PI : 0;
        const fy = y + R;
        this.fan(DUST, 7, x, fy - 2, back - (this.pvx >= 0 ? 0.3 : -0.3), 0.9, 80, 300 + 200 * p, 0.42, 8, this.cDust, this.cDust, 1, 10);
        this.fan(SPARK, 6, x, fy, back, 1.4, 180, 520, 0.28, 1.8, acc, white, 3.4, 6);
        this.ring(x, fy, 5, 34, 0.24, acc, 1.6, 2, 0.22);
        break;
      }

      case "bump": {
        // Into a wall: sparks fly back off it and skitter down the face.
        const side = this.pvx >= 0 ? 1 : -1;
        const wx = x + side * R;
        const away = side > 0 ? Math.PI : 0;
        this.fan(SPARK, 10 + 16 * p, wx, y, away, 2.3, 240, 620 + 500 * p, 0.34, 2.2, white, hot, 4.2, 6);
        this.fan(SPARK, 5, wx, y, Math.PI / 2, 0.7, 200, 520, 0.3, 1.8, prim, white, 3.2, 6);
        this.fan(DUST, 4, wx, y, away, 1.6, 60, 220, 0.4, 8, this.cDust, this.cDust, 1, 8);
        this.flash(wx, y, 54, 0.14, white, 2.2, 0.32, Math.PI / 2);
        this.flare(wx, y, 210, 1.2 + p, 0.2, hot);
        post.flash(th.white, 0.03 + 0.07 * p);
        post.kick(0.002 + 0.003 * p);
        break;
      }

      default:
        break;
    }
  }

  /** The finish: an instant burst through the gate, then shells and confetti over the next seconds. */
  private celebrate(x: number, y: number, t: number): void {
    const acc = this.cAccent;
    const roof = this.level ? roofAt(this.level, x) : y + 200;
    this.finishAt = t;
    this.fan(SPARK, 44, x, y, 0, TAU, 360, 1300, 0.7, 2.8, acc, 0xffffff, 4.6, 12);
    this.fan(CONFETTI, 70, x, y, UP, 2.4, 420, 1250, 3.2, 9, this.cPrimary, acc, 1.3, 40);
    this.fan(CONFETTI, 40, x, y, UP, 2.4, 420, 1250, 3.2, 9, this.cSecondary, 0xffffff, 1.3, 40);
    this.ring(x, y, 20, 400, 0.8, acc, 3.2, 7);
    this.ring(x, y, 10, 230, 0.6, this.cPrimaryHot, 2.4, 3);
    this.flash(x, y, 300, 0.4, acc, 1.1);
    this.flash(x, y, 760, 0.45, acc, 1.2, 0.05, 0);
    this.flare(x, y, 600, 3, 0.8, acc);

    // Shells go up from the roofs around the gate, the first ones right away.
    const n = this.high ? 9 : 5;
    this.shells = n;
    this.shellRoof = roof;
    for (let k = 0; k < n; k++) {
      this.shellAt[k] = t + 0.05 + k * 0.3 + Math.random() * 0.16;
      const side = k % 2 === 0 ? -1 : 1;
      this.shellX[k] = x + side * (90 + Math.random() * 420);
      this.shellH[k] = 330 + Math.random() * 260;
    }
    this.confettiUntil = t + CONFETTI_TIME;
    this.confettiX = x;
    this.confettiY = roof - 560;
    this.confettiDebt = 0;
  }

  /** Colour of firework number `tag`: the palette's three neons in turn, then white gold. */
  private shellColor(tag: number): number {
    const k = ((tag | 0) % 4 + 4) % 4;
    return k === 0 ? this.cAccent : k === 1 ? this.cPrimary : k === 2 ? this.cSecondary : mixHex(this.cAccent, 0xffffff, 0.7);
  }

  private launchShell(k: number): void {
    const h = this.shellH[k];
    const v = Math.sqrt(2 * SHELL_GRAVITY * h);
    const pool = this.pool;
    const i = pool.spawn(SHELL, this.shellX[k], this.shellRoof - 4, (Math.random() - 0.5) * 90, -v, v / SHELL_GRAVITY, 3.2, 0xffffff, 3.4);
    if (i >= 0) pool.a0[i] = k;
    this.fan(SPARK, 6, this.shellX[k], this.shellRoof - 4, UP, 1.2, 120, 420, 0.3, 1.8, this.shellColor(k), 0xffffff, 3);
  }

  private burstShell(x: number, y: number, tag: number): void {
    const rc = this.rc;
    const pool = this.pool;
    const c = this.shellColor(tag);
    const pale = mixHex(c, 0xffffff, 0.75);
    const n = Math.round(72 * this.density);
    const v = 380 + Math.random() * 200;
    const phase = Math.random() * TAU;
    for (let k = 0; k < n; k++) {
      // Two shells of stars: a full outer one and a slower inner one.
      const inner = k % 4 === 3;
      const a = phase + (k / n) * TAU + (Math.random() - 0.5) * 0.12;
      const s = v * (inner ? 0.5 : 1) * (0.9 + Math.random() * 0.2);
      pool.spawn(STAR, x, y, Math.cos(a) * s, Math.sin(a) * s, 0.95 + Math.random() * 0.6, 2.6 + Math.random() * 1.2, inner ? pale : c, 4.2);
    }
    this.fan(EMBER, 14, x, y, 0, TAU, 30, 200, 1.9, 4.5, pale, c, 2.2, 30);
    this.flash(x, y, 220, 0.26, c, 1.2);
    this.flash(x, y, 54, 0.14, 0xffffff, 2);
    this.ring(x, y, 20, 190, 0.42, c, 1.5, 2.4);
    this.flare(x, y, 560, 1.9, 0.55, c);
    if (rc) {
      const th = rc.theme;
      const k = ((tag | 0) % 4 + 4) % 4;
      rc.post.flash(k === 1 ? th.primary : k === 2 ? th.secondary : th.accent, 0.07);
    }
  }

  // ------------------------------------------------------------------ frame

  update(f: FrameCtx): void {
    const pool = this.pool;
    const v = f.view;
    const dt = f.dt;
    const t = f.t;
    const p = f.frame.player;
    this.pvx = p.vx;
    this.pvy = p.vy;

    // The celebration belongs to a finished run: a restart cancels what is still queued.
    if (this.shells > 0 || this.confettiUntil > 0) {
      if (f.frame.phase !== "finished" && t - this.finishAt > 0.3) {
        this.shells = 0;
        this.confettiUntil = -1;
      }
    }
    for (let k = 0; k < this.shells; k++) {
      if (this.shellAt[k] > 0 && t >= this.shellAt[k]) {
        this.shellAt[k] = -1;
        this.launchShell(k);
      }
    }
    if (this.confettiUntil > 0) {
      if (t > this.confettiUntil) {
        this.confettiUntil = -1;
      } else {
        this.confettiDebt += dt * 64 * this.density;
        while (this.confettiDebt >= 1) {
          this.confettiDebt -= 1;
          const pick = (Math.random() * 4) | 0;
          const c = pick === 0 ? this.cPrimary : pick === 1 ? this.cSecondary : pick === 2 ? this.cAccent : 0xffffff;
          pool.spawn(CONFETTI, this.confettiX + (Math.random() - 0.5) * 1000, this.confettiY - Math.random() * 140, (Math.random() - 0.5) * 120, 40 + Math.random() * 160, 3 + Math.random() * 1.2, 7 + Math.random() * 5, c, 1.3);
        }
      }
    }

    pool.step(dt, t, f.env.wind, v.x0, v.y0, v.x1, v.y1, 1 / v.density);

    // Shells that reached the top of their climb during this step burst now (their stars move from the next frame on).
    for (let k = 0; k < pool.dead; k++) this.burstShell(pool.deadX[k], pool.deadY[k], pool.deadTag[k]);

    this.updateLines(f);
    this.dirty = true;

    const d = this.flares;
    for (let o = 4; o < FLARES * FLARE_STRIDE; o += FLARE_STRIDE) if (d[o] > 0) d[o] -= dt;
  }

  /**
   * Speed lines: specks of light between the lens and the city, smeared into
   * lines by the camera's own motion. They live in screen space, move against
   * the runner's heading, wrap around the screen, and stay away from its
   * centre so they never sit on the action.
   */
  private updateLines(f: FrameCtx): void {
    const v = f.view;
    const dt = f.dt;
    const p = f.frame.player;
    const want = f.alive ? clamp01((f.speedSmooth - LINES_FROM) / (LINES_FULL - LINES_FROM)) : 0;
    this.lineK += (want - this.lineK) * (1 - Math.exp(-dt * 5));
    this.lineDrawn = 0;
    const sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
    if (sp > 200) {
      const kh = 1 - Math.exp(-dt * 7);
      this.headX += (p.vx / sp - this.headX) * kh;
      this.headY += (p.vy / sp - this.headY) * kh;
    }
    const k = this.lineK;
    if (k < 0.02) return;
    const hl = Math.sqrt(this.headX * this.headX + this.headY * this.headY) || 1;
    const ux = this.headX / hl;
    const uy = this.headY / hl;
    const w = v.cssW;
    const h = v.cssH;
    const margin = 140;
    const lx = this.lineX;
    const ly = this.lineY;
    const seeds = this.lineSeed;
    const n = this.lineCount;
    if (!this.linesPlaced) {
      this.linesPlaced = true;
      for (let i = 0; i < MAX_LINES; i++) {
        lx[i] = Math.random() * (w + margin * 2) - margin;
        ly[i] = Math.random() * (h + margin * 2) - margin;
        seeds[i] = Math.random();
      }
    }
    const px = v.sx(p.x);
    const py = v.sy(p.y);
    const clear = Math.min(w, h) * 0.5;
    const pool = this.pool;
    const base = pool.count;
    const speed = f.speedSmooth * 2600 * v.zoom;
    let drawn = 0;
    for (let i = 0; i < n; i++) {
      const sd = seeds[i];
      const depth = 1.1 + 1.7 * sd;
      const sv = speed * depth * 0.5;
      let x = lx[i] - ux * sv * dt;
      let y = ly[i] - uy * sv * dt;
      // Leaving on one side: come back on the other, somewhere new along it.
      if (x < -margin) {
        x += w + margin * 2;
        y = Math.random() * (h + margin * 2) - margin;
      } else if (x > w + margin) {
        x -= w + margin * 2;
        y = Math.random() * (h + margin * 2) - margin;
      }
      if (y < -margin) {
        y += h + margin * 2;
        x = Math.random() * (w + margin * 2) - margin;
      } else if (y > h + margin) {
        y -= h + margin * 2;
        x = Math.random() * (w + margin * 2) - margin;
      }
      lx[i] = x;
      ly[i] = y;
      const dx = x - px;
      const dy = y - py;
      const away = clamp01((Math.sqrt(dx * dx + dy * dy) / clear - 0.45) / 0.75);
      const alpha = k * (0.1 + 0.2 * sd) * away;
      if (alpha < 0.012) continue;
      const half = Math.min(150, 14 + sv * 0.028) * (0.6 + 0.4 * k);
      pool.putAt(base + drawn, x, y, ux * half, uy * half, 0.55 + 0.5 * sd, 1.1, 1, 0, this.cLine, alpha, SHAPE_STREAK);
      drawn++;
    }
    this.lineDrawn = drawn;
  }

  light(f: FrameCtx): void {
    const d = this.flares;
    const lights = f.lights;
    for (let o = 0; o < FLARES * FLARE_STRIDE; o += FLARE_STRIDE) {
      const life = d[o + 4];
      if (life <= 0) continue;
      const u = life / d[o + 5];
      lights.add(d[o], d[o + 1], d[o + 2], d[o + 6], d[o + 7], d[o + 8], d[o + 3] * u * u);
    }
    // Climbing shells light the roofs they pass.
    if (this.shells > 0 && f.t - this.finishAt < 6) lights.add(this.confettiX, this.shellRoof - 180, 700, 1, 1, 1, 0.25 * clamp01(1 - (f.t - this.finishAt) / 6));
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass !== Pass.FX && pass !== Pass.FRONT) return;
    const prog = this.prog;
    const mesh = this.mesh;
    const puff = this.puff;
    if (!prog || !mesh || !puff) return;
    const pool = this.pool;
    const count = pass === Pass.FX ? pool.count : this.lineDrawn;
    if (count <= 0) return;
    if (this.dirty) {
      this.dirty = false;
      mesh.setInstances(pool.inst, pool.count + this.lineDrawn);
    }
    f.st.bindTexture(PUFF_UNIT, puff.handle);
    if (pass === Pass.FX) {
      prog.u4fv("uView", f.view.world);
      mesh.drawInstanced(count, 0);
    } else {
      prog.u4fv("uView", f.view.screen);
      mesh.drawInstanced(count, pool.count);
    }
  }

  dispose(): void {
    this.prog?.dispose();
    this.mesh?.dispose();
    this.puff?.dispose();
    this.prog = null;
    this.mesh = null;
    this.puff = null;
    this.rc = null;
    this.level = null;
  }
}
