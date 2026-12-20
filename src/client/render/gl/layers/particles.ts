/**
 * Particles (stub): pooled bursts for every simulation event, expanding
 * rings, and the screen-level feedback that goes with them (shockwave
 * distortion, flash, a short-lived light at the impact).
 *
 * Shows: a struct-of-arrays pool with no per-frame allocation, hot additive
 * sprites in the FX pass, `post.shockwave` / `post.flash` / `post.kick`, and
 * transient lights. Purely visual, so Math.random is fine here. ("fire" and
 * "miss" have no burst: the rope in actors.ts animates them.)
 */
import { PLAYER_RADIUS, STREET_Y } from "@/game/constants";
import type { Level } from "@/game/level";
import type { FxEvent, Quality } from "../../../types";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import type { GLTheme, Rgb } from "../theme";

const CAP = 640;
const RINGS = 16;
const FLARES = 8;

const SPARK = 0; // velocity-aligned streak
const DOT = 1; // soft dot
const CONFETTI = 2; // tumbling flat piece

// Colour slots.
const PRIMARY = 0;
const PRIMARY_HOT = 1;
const SECONDARY = 2;
const ACCENT = 3;
const WHITE = 4;
const DANGER = 5;
const DANGER_HOT = 6;
const DUST = 7;

const TAU = Math.PI * 2;
const UP = -Math.PI / 2;

interface Burst {
  kind: number;
  count: number;
  speed: number;
  life: number;
  size: number;
  colors: readonly number[];
  /** Direction and spread of the launch angles (radians). */
  dir: number;
  spread: number;
  /** Spawn position jitter (x, and y as a fraction of it). */
  jitter: number;
  jitterY: number;
  drag: number;
  gravity: number;
}

function burst(kind: number, count: number, speed: number, life: number, size: number, colors: readonly number[], dir: number, spread: number, jitter: number, jitterY: number, drag: number, gravity: number): Burst {
  return { kind, count, speed, life, size, colors, dir, spread, jitter, jitterY, drag, gravity };
}

const HOT = [PRIMARY_HOT, WHITE, PRIMARY];
const COOL = [PRIMARY, PRIMARY_HOT];
const GOLD = [ACCENT, WHITE, ACCENT];
const RED = [DANGER, DANGER_HOT, DANGER, WHITE];
const B_ATTACH = burst(SPARK, 14, 520, 0.35, 2.2, HOT, 0, TAU, 4, 1, 4, 900);
const B_RELEASE = burst(SPARK, 4, 260, 0.25, 1.6, COOL, 0, TAU, 4, 1, 4, 700);
const B_RING = burst(SPARK, 26, 700, 0.5, 2.4, GOLD, 0, TAU, 60, 1, 3, 300);
const B_CHECKPOINT = burst(DOT, 40, 380, 1.0, 5, GOLD, UP, 0.9, 60, 6, 1.5, -120);
const B_FALL_SPARK = burst(SPARK, 60, 1300, 0.8, 4, RED, UP, 1.5, 50, 0.1, 2, 1600);
const B_FALL_DOT = burst(DOT, 24, 420, 1.0, 8, RED, UP, 2.6, 40, 0.1, 3, 300);
const B_GLITCH = burst(DOT, 22, 260, 0.5, 4, COOL, 0, TAU, 20, 1, 3, -200);
const B_RESPAWN = burst(DOT, 18, 220, 0.6, 3.5, COOL, 0, TAU, 20, 1, 3, -200);
const B_CONFETTI = burst(CONFETTI, 110, 1100, 2.6, 7, [PRIMARY, SECONDARY, ACCENT, WHITE, PRIMARY_HOT], UP, 2.2, 30, 1, 1.6, 700);
const B_FINISH = burst(SPARK, 30, 1300, 0.7, 3, GOLD, 0, TAU, 4, 1, 2.5, 400);
const B_LAND = burst(DOT, 6, 160, 0.45, 3.2, [DUST], UP, 3, 16, 0.1, 5, 200);
const B_VAULT_DUST = burst(DOT, 12, 240, 0.45, 3.4, [DUST], UP, 2.8, 20, 0.1, 5, 100);
const B_VAULT_SPARK = burst(SPARK, 8, 420, 0.3, 2, HOT, UP, 1.6, 8, 1, 4, 900);
const B_BUMP = burst(SPARK, 12, 480, 0.3, 2.2, [WHITE, SECONDARY, PRIMARY_HOT], 0, TAU, 4, 1, 5, 900);

export class Particles implements Layer {
  private rc: RenderCtx | null = null;
  private theme: GLTheme | null = null;
  private readonly x = new Float32Array(CAP);
  private readonly y = new Float32Array(CAP);
  private readonly vx = new Float32Array(CAP);
  private readonly vy = new Float32Array(CAP);
  private readonly life = new Float32Array(CAP);
  private readonly max = new Float32Array(CAP);
  private readonly size = new Float32Array(CAP);
  private readonly drag = new Float32Array(CAP);
  private readonly grav = new Float32Array(CAP);
  private readonly spin = new Float32Array(CAP);
  private readonly kind = new Uint8Array(CAP);
  private readonly color = new Uint8Array(CAP);
  private next = 0;

  // Expanding rings: x, y, start radius, end radius, life, max life, width, vertical squash, colour slot.
  private readonly ring = new Float32Array(RINGS * 9);
  private ringNext = 0;
  // Short-lived lights: x, y, radius, intensity, life, max life, colour slot.
  private readonly flare = new Float32Array(FLARES * 7);
  private flareNext = 0;

  private readonly colors: Rgb[] = [];
  private density = 1;

  init(rc: RenderCtx): void {
    this.rc = rc;
  }

  setLevel(_level: Level, theme: GLTheme): void {
    this.theme = theme;
    this.colors.length = 0;
    this.colors.push(theme.primary, theme.primaryHot, theme.secondary, theme.accent, theme.white, theme.danger, theme.dangerHot, theme.edge);
    this.life.fill(0);
    this.ring.fill(0);
    this.flare.fill(0);
  }

  setQuality(q: Quality): void {
    this.density = q === "high" ? 1 : 0.5;
  }

  private emit(b: Burst, x: number, y: number, scale = 1, extra = 0): void {
    const n = Math.max(1, Math.round((b.count + extra) * this.density));
    for (let k = 0; k < n; k++) {
      const i = this.next;
      this.next = (i + 1) % CAP;
      const a = b.dir + (Math.random() - 0.5) * b.spread;
      const s = b.speed * scale * (0.35 + Math.random() * 0.65);
      this.kind[i] = b.kind;
      this.x[i] = x + (Math.random() - 0.5) * b.jitter;
      this.y[i] = y + (Math.random() - 0.5) * b.jitter * b.jitterY;
      this.vx[i] = Math.cos(a) * s;
      this.vy[i] = Math.sin(a) * s;
      this.life[i] = this.max[i] = b.life * (0.6 + Math.random() * 0.4);
      this.size[i] = b.size * (0.6 + Math.random() * 0.6);
      this.color[i] = b.colors[(Math.random() * b.colors.length) | 0];
      this.drag[i] = b.drag;
      this.grav[i] = b.gravity;
      this.spin[i] = Math.random() * TAU;
    }
  }

  private wave(x: number, y: number, r0: number, r1: number, life: number, color: number, width: number, squash = 1): void {
    const o = this.ringNext * 9;
    this.ringNext = (this.ringNext + 1) % RINGS;
    const d = this.ring;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = r0;
    d[o + 3] = r1;
    d[o + 4] = d[o + 5] = life;
    d[o + 6] = width;
    d[o + 7] = squash;
    d[o + 8] = color;
  }

  private glint(x: number, y: number, radius: number, intensity: number, life: number, color: number): void {
    const o = this.flareNext * 7;
    this.flareNext = (this.flareNext + 1) % FLARES;
    const d = this.flare;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = radius;
    d[o + 3] = intensity;
    d[o + 4] = d[o + 5] = life;
    d[o + 6] = color;
  }

  fx(ev: FxEvent): void {
    const post = this.rc?.post;
    const th = this.theme;
    if (!post || !th) return;
    const p = Math.max(0, Math.min(1, ev.power));
    switch (ev.type) {
      case "attach":
        this.emit(B_ATTACH, ev.x2, ev.y2);
        this.wave(ev.x2, ev.y2, 6, 46, 0.28, PRIMARY_HOT, 3);
        this.glint(ev.x2, ev.y2, 200, 1.6, 0.25, PRIMARY);
        break;
      case "release":
        this.emit(B_RELEASE, ev.x2, ev.y2);
        break;
      case "ring":
        this.emit(B_RING, ev.x, ev.y);
        this.wave(ev.x, ev.y, 58, 150, 0.45, ACCENT, 5);
        this.wave(ev.x, ev.y, 40, 100, 0.3, WHITE, 2);
        this.glint(ev.x, ev.y, 380, 2.4, 0.4, ACCENT);
        post.shockwave(ev.x, ev.y, 260, 16, 0.5);
        post.flash(th.accent, 0.1);
        break;
      case "checkpoint":
        this.emit(B_CHECKPOINT, ev.x, ev.y);
        this.wave(ev.x, ev.y, 20, 260, 0.6, ACCENT, 6, 0.35);
        this.glint(ev.x, ev.y, 420, 2.2, 0.5, ACCENT);
        post.flash(th.accent, 0.22);
        break;
      case "fall":
        if (ev.y < STREET_Y - 1) {
          // Manual respawn: the runner glitches out where it is.
          this.emit(B_GLITCH, ev.x, ev.y);
          this.wave(ev.x, ev.y, 8, 70, 0.3, PRIMARY_HOT, 3);
          break;
        }
        this.emit(B_FALL_SPARK, ev.x, STREET_Y, 0.6 + p * 0.5);
        this.emit(B_FALL_DOT, ev.x, STREET_Y);
        this.wave(ev.x, STREET_Y, 10, 420, 0.7, DANGER, 8, 0.16);
        this.wave(ev.x, STREET_Y, 10, 240, 0.5, DANGER_HOT, 4, 0.16);
        this.glint(ev.x, STREET_Y, 520, 3, 0.6, DANGER);
        post.shockwave(ev.x, STREET_Y, 420, 22, 0.6);
        post.flash(th.danger, 0.3);
        post.kick(0.006);
        break;
      case "respawn":
        this.emit(B_RESPAWN, ev.x, ev.y);
        this.wave(ev.x, ev.y, 60, 8, 0.35, PRIMARY_HOT, 3);
        break;
      case "finish":
        this.emit(B_CONFETTI, ev.x, ev.y);
        this.emit(B_FINISH, ev.x, ev.y);
        this.wave(ev.x, ev.y, 20, 340, 0.8, ACCENT, 7);
        this.wave(ev.x, ev.y, 10, 200, 0.6, PRIMARY_HOT, 3);
        this.glint(ev.x, ev.y, 520, 3, 0.8, ACCENT);
        post.shockwave(ev.x, ev.y, 380, 20, 0.7);
        post.flash(th.accent, 0.22);
        break;
      case "land":
        this.emit(B_LAND, ev.x, ev.y + PLAYER_RADIUS, 1 + p * 3, Math.round(p * 20));
        break;
      case "vault":
        this.emit(B_VAULT_DUST, ev.x, ev.y + PLAYER_RADIUS);
        this.emit(B_VAULT_SPARK, ev.x, ev.y);
        break;
      case "bump":
        this.emit(B_BUMP, ev.x, ev.y);
        this.wave(ev.x, ev.y, 8, 50, 0.22, WHITE, 3);
        post.flash(th.white, 0.08 + p * 0.1);
        post.kick(0.002 + p * 0.003);
        break;
      default:
        break;
    }
  }

  update(f: FrameCtx): void {
    const d = f.dt;
    for (let i = 0; i < CAP; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= d;
      const k = Math.max(0, 1 - this.drag[i] * d);
      this.vx[i] *= k;
      this.vy[i] = this.vy[i] * k + this.grav[i] * d;
      this.x[i] += this.vx[i] * d;
      this.y[i] += this.vy[i] * d;
      this.spin[i] += d * 9;
    }
    for (let o = 4; o < RINGS * 9; o += 9) if (this.ring[o] > 0) this.ring[o] -= d;
    for (let o = 4; o < FLARES * 7; o += 7) if (this.flare[o] > 0) this.flare[o] -= d;
  }

  light(f: FrameCtx): void {
    const d = this.flare;
    for (let o = 0; o < FLARES * 7; o += 7) {
      if (d[o + 4] <= 0) continue;
      const u = d[o + 4] / d[o + 5];
      f.lights.point(d[o], d[o + 1], d[o + 2], this.colors[d[o + 6]], d[o + 3] * u * u);
    }
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass !== Pass.FX) return;
    const b = f.batch;
    const v = f.view;
    const colors = this.colors;

    b.mode(2.2, 1, 0);
    const rings = this.ring;
    for (let o = 0; o < RINGS * 9; o += 9) {
      if (rings[o + 4] <= 0) continue;
      const u = 1 - rings[o + 4] / rings[o + 5];
      const r = rings[o + 2] + (rings[o + 3] - rings[o + 2]) * (1 - (1 - u) * (1 - u));
      const c = colors[rings[o + 8]].hex;
      const width = rings[o + 6] * (1 - u * 0.6);
      if (rings[o + 7] === 1) {
        b.ring(rings[o], rings[o + 1], r, width, c, 1 - u);
      } else {
        // Squashed rings (ground splashes): a flat soft ellipse instead.
        b.glowEllipse(rings[o], rings[o + 1], r, r * rings[o + 7], c, (1 - u) * 0.6, 1.5);
      }
    }

    const minW = v.px(1);
    for (let n = 0; n < CAP; n++) {
      const i = (this.next + n) % CAP;
      const l = this.life[i];
      if (l <= 0 || !v.near(this.x[i], this.y[i], 60)) continue;
      const u = l / this.max[i];
      const c = colors[this.color[i]].hex;
      const s = this.size[i];
      const kind = this.kind[i];
      if (kind === SPARK) {
        b.mode(2.6, 1, 0);
        b.line(this.x[i], this.y[i], this.x[i] - this.vx[i] * 0.035, this.y[i] - this.vy[i] * 0.035, Math.max(minW, s), c, u);
      } else if (kind === DOT) {
        b.mode(1.6, 1, 0);
        b.glow(this.x[i], this.y[i], s * (1 + u), c, u);
      } else {
        b.mode(1.2, 0, 0);
        const w = s * Math.abs(Math.cos(this.spin[i]));
        b.rect(this.x[i] - w * 0.5, this.y[i] - s * 0.35, w + 0.5, s * 0.7, c, Math.min(1, u * 3));
      }
    }
  }

  dispose(): void {
    this.rc = null;
    this.theme = null;
  }
}
