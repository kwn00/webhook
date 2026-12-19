/**
 * Pooled cosmetic particles + expanding shockwaves. Particles live in a
 * struct-of-arrays ring buffer so bursts stay contiguous and can be drawn in a
 * few batched paths. Purely visual: Math.random is fine here.
 */
import { PLAYER_RADIUS, STREET_Y } from "@/game/constants";
import type { FxEvent, Quality } from "../types";
import {
  C_ACCENT,
  C_DANGER,
  C_DANGER_HOT,
  C_DUST,
  C_PRIMARY,
  C_PRIMARY_HOT,
  C_SECONDARY,
  C_WHITE,
  C_WINDOW,
  type Theme,
} from "./theme";
import type { View } from "./view";

const CAP = 640;
const WAVE_CAP = 24;

/** Particle kinds. */
const SPARK = 0; // velocity-aligned streak
const DOT = 1; // square glow dot
const CONFETTI = 2; // tumbling flat piece

const TAU = Math.PI * 2;

export class Particles {
  private x = new Float32Array(CAP);
  private y = new Float32Array(CAP);
  private vx = new Float32Array(CAP);
  private vy = new Float32Array(CAP);
  private life = new Float32Array(CAP);
  private max = new Float32Array(CAP);
  private size = new Float32Array(CAP);
  private drag = new Float32Array(CAP);
  private grav = new Float32Array(CAP);
  private spin = new Float32Array(CAP);
  private kind = new Uint8Array(CAP);
  private color = new Uint8Array(CAP);
  private next = 0;

  private wx = new Float32Array(WAVE_CAP);
  private wy = new Float32Array(WAVE_CAP);
  private wr0 = new Float32Array(WAVE_CAP);
  private wr1 = new Float32Array(WAVE_CAP);
  private wlife = new Float32Array(WAVE_CAP);
  private wmax = new Float32Array(WAVE_CAP);
  private wflat = new Float32Array(WAVE_CAP);
  private wwidth = new Float32Array(WAVE_CAP);
  private wcolor = new Uint8Array(WAVE_CAP);
  private wnext = 0;

  /** Full-screen flash. */
  flash = 0;
  flashColor = C_WHITE;
  private density = 1;

  constructor(private readonly ctx: CanvasRenderingContext2D) {}

  setQuality(q: Quality): void {
    this.density = q === "high" ? 1 : 0.5;
  }

  clear(): void {
    this.life.fill(0);
    this.wlife.fill(0);
    this.flash = 0;
  }

  private spawn(kind: number, x: number, y: number, vx: number, vy: number, life: number, size: number, color: number, drag: number, grav: number): void {
    const i = this.next;
    this.next = (i + 1) % CAP;
    this.kind[i] = kind;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.life[i] = life;
    this.max[i] = life;
    this.size[i] = size;
    this.color[i] = color;
    this.drag[i] = drag;
    this.grav[i] = grav;
    this.spin[i] = Math.random() * TAU;
  }

  private burst(n: number, kind: number, x: number, y: number, speed: number, life: number, size: number, colors: readonly number[], opts: BurstOpts): void {
    const count = Math.max(1, Math.round(n * this.density));
    for (let i = 0; i < count; i++) {
      const a = opts.dir + (Math.random() - 0.5) * opts.spread;
      const s = speed * (0.35 + Math.random() * 0.65);
      this.spawn(
        kind,
        x + (Math.random() - 0.5) * opts.jitter,
        y + (Math.random() - 0.5) * opts.jitter * opts.jitterY,
        Math.cos(a) * s,
        Math.sin(a) * s,
        life * (0.6 + Math.random() * 0.4),
        size * (0.6 + Math.random() * 0.6),
        colors[(Math.random() * colors.length) | 0],
        opts.drag,
        opts.grav,
      );
    }
  }

  private wave(x: number, y: number, r0: number, r1: number, life: number, color: number, width: number, flat = 1): void {
    const i = this.wnext;
    this.wnext = (i + 1) % WAVE_CAP;
    this.wx[i] = x;
    this.wy[i] = y;
    this.wr0[i] = r0;
    this.wr1[i] = r1;
    this.wlife[i] = life;
    this.wmax[i] = life;
    this.wcolor[i] = color;
    this.wwidth[i] = width;
    this.wflat[i] = flat;
  }

  private flashScreen(a: number, color: number): void {
    if (a >= this.flash) {
      this.flash = a;
      this.flashColor = color;
    }
  }

  fx(ev: FxEvent): void {
    const p = Math.max(0, Math.min(1, ev.power));
    switch (ev.type) {
      case "attach":
        this.burst(14, SPARK, ev.x2, ev.y2, 520, 0.35, 2.2, HOT_SPARKS, B_ATTACH);
        this.wave(ev.x2, ev.y2, 6, 46, 0.28, C_PRIMARY_HOT, 3);
        break;
      case "release":
        this.burst(4, SPARK, ev.x2, ev.y2, 260, 0.25, 1.6, PRIMARY_SPARKS, B_RELEASE);
        break;
      case "ring":
        this.wave(ev.x, ev.y, 58, 150, 0.45, C_ACCENT, 5);
        this.wave(ev.x, ev.y, 40, 100, 0.3, C_WHITE, 2);
        this.burst(26, SPARK, ev.x, ev.y, 700, 0.5, 2.4, RING_SPARKS, B_RING);
        this.flashScreen(0.1, C_ACCENT);
        break;
      case "checkpoint":
        this.burst(40, DOT, ev.x, ev.y, 380, 1.0, 5, RING_SPARKS, B_CHECKPOINT);
        this.wave(ev.x, ev.y, 20, 260, 0.6, C_ACCENT, 6, 0.35);
        this.flashScreen(0.22, C_ACCENT);
        break;
      case "fall":
        if (ev.y < STREET_Y - 1) {
          // Manual respawn (Q): the runner glitches out where it is.
          this.burst(22, DOT, ev.x, ev.y, 260, 0.5, 4, PRIMARY_SPARKS, B_RESPAWN);
          this.wave(ev.x, ev.y, 8, 70, 0.3, C_PRIMARY_HOT, 3);
          break;
        }
        this.burst(60, SPARK, ev.x, STREET_Y, 1300 * (0.6 + p * 0.5), 0.8, 4, FALL_SPARKS, B_FALL_SPARK);
        this.burst(24, DOT, ev.x, STREET_Y, 420, 1.0, 8, FALL_SPARKS, B_FALL_DOT);
        this.wave(ev.x, STREET_Y, 10, 420, 0.7, C_DANGER, 8, 0.16);
        this.wave(ev.x, STREET_Y, 10, 240, 0.5, C_DANGER_HOT, 4, 0.16);
        this.wave(ev.x, STREET_Y - 40, 4, 120, 0.35, C_WHITE, 5, 1);
        this.flashScreen(0.3, C_DANGER);
        break;
      case "respawn":
        this.burst(18, DOT, ev.x, ev.y, 220, 0.6, 3.5, PRIMARY_SPARKS, B_RESPAWN);
        this.wave(ev.x, ev.y, 60, 8, 0.35, C_PRIMARY_HOT, 3);
        break;
      case "finish":
        this.burst(110, CONFETTI, ev.x, ev.y, 1100, 2.6, 7, CONFETTI_COLORS, B_CONFETTI);
        this.burst(30, SPARK, ev.x, ev.y, 1300, 0.7, 3, RING_SPARKS, B_FINISH);
        this.wave(ev.x, ev.y, 20, 340, 0.8, C_ACCENT, 7);
        this.wave(ev.x, ev.y, 10, 200, 0.6, C_PRIMARY_HOT, 3);
        this.flashScreen(0.22, C_ACCENT);
        break;
      case "land":
        this.burst(6 + Math.round(p * 20), DOT, ev.x, ev.y + PLAYER_RADIUS, 160 + p * 500, 0.45, 3.2, DUST, B_LAND);
        break;
      case "vault":
        this.burst(12, DOT, ev.x, ev.y + PLAYER_RADIUS, 240, 0.45, 3.4, DUST, B_VAULT_DUST);
        this.burst(8, SPARK, ev.x, ev.y, 420, 0.3, 2, HOT_SPARKS, B_VAULT_SPARK);
        break;
      case "bump":
        this.burst(12, SPARK, ev.x, ev.y, 480, 0.3, 2.2, BUMP_SPARKS, B_BUMP);
        this.wave(ev.x, ev.y, 8, 50, 0.22, C_WHITE, 3);
        this.flashScreen(0.08 + p * 0.1, C_WHITE);
        break;
      default:
        break;
    }
  }

  update(dt: number): void {
    const d = dt > 0.1 ? 0.1 : dt;
    for (let i = 0; i < CAP; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= d;
      const k = 1 - this.drag[i] * d;
      const kk = k < 0 ? 0 : k;
      this.vx[i] *= kk;
      this.vy[i] = this.vy[i] * kk + this.grav[i] * d;
      this.x[i] += this.vx[i] * d;
      this.y[i] += this.vy[i] * d;
      this.spin[i] += d * 9;
    }
    for (let i = 0; i < WAVE_CAP; i++) if (this.wlife[i] > 0) this.wlife[i] -= d;
    this.flash *= Math.exp(-d * 7);
    if (this.flash < 0.004) this.flash = 0;
  }

  draw(v: View, theme: Theme): void {
    const g = this.ctx;
    const colors = theme.fx;
    g.globalCompositeOperation = "lighter";

    // Waves.
    for (let i = 0; i < WAVE_CAP; i++) {
      const l = this.wlife[i];
      if (l <= 0) continue;
      const u = 1 - l / this.wmax[i];
      const r = this.wr0[i] + (this.wr1[i] - this.wr0[i]) * (1 - (1 - u) * (1 - u));
      g.strokeStyle = colors[this.wcolor[i]] ?? "#ffffff";
      g.globalAlpha = 1 - u;
      g.lineWidth = v.px(this.wwidth[i] * (1 - u * 0.6));
      g.beginPath();
      g.ellipse(this.wx[i], this.wy[i], r, r * this.wflat[i], 0, 0, TAU);
      g.stroke();
    }

    // Particles batched by (kind, color, alpha bucket) over contiguous runs.
    let key = -1;
    let open = false;
    const minW = v.px(1);
    for (let n = 0; n < CAP; n++) {
      const i = (this.next + n) % CAP;
      const l = this.life[i];
      if (l <= 0) continue;
      const u = l / this.max[i];
      const bucket = u > 0.66 ? 3 : u > 0.33 ? 2 : 1;
      const kind = this.kind[i];
      const k = (kind * 256 + this.color[i]) * 4 + bucket;
      if (k !== key) {
        if (open) this.flushRun(key);
        key = k;
        open = true;
        g.beginPath();
        const c = colors[this.color[i]] ?? "#ffffff";
        g.globalAlpha = bucket / 3;
        if (kind === SPARK) {
          g.strokeStyle = c;
          g.lineWidth = Math.max(minW, this.size[i]);
        } else {
          g.fillStyle = c;
        }
      }
      const s = this.size[i];
      if (kind === SPARK) {
        g.moveTo(this.x[i], this.y[i]);
        g.lineTo(this.x[i] - this.vx[i] * 0.035, this.y[i] - this.vy[i] * 0.035);
      } else if (kind === DOT) {
        const r = s * (0.5 + u * 0.5);
        g.rect(this.x[i] - r, this.y[i] - r, r * 2, r * 2);
      } else {
        const w = s * Math.abs(Math.cos(this.spin[i]));
        g.rect(this.x[i] - w * 0.5, this.y[i] - s * 0.35, w + 0.5, s * 0.7);
      }
    }
    if (open) this.flushRun(key);
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  private flushRun(key: number): void {
    if (((key >> 2) >> 8) === SPARK) this.ctx.stroke();
    else this.ctx.fill();
  }
}

interface BurstOpts {
  dir: number;
  spread: number;
  jitter: number;
  jitterY: number;
  drag: number;
  grav: number;
}

function opts(dir: number, spread: number, jitter: number, jitterY: number, drag: number, grav: number): BurstOpts {
  return { dir, spread, jitter, jitterY, drag, grav };
}

const UP = -Math.PI / 2;
const B_ATTACH = opts(0, TAU, 4, 1, 4, 900);
const B_RELEASE = opts(0, TAU, 4, 1, 4, 700);
const B_RING = opts(0, TAU, 60, 1, 3, 300);
const B_CHECKPOINT = opts(UP, 0.9, 60, 6, 1.5, -120);
const B_FALL_SPARK = opts(UP, 1.5, 50, 0.1, 2, 1600);
const B_FALL_DOT = opts(UP, 2.6, 40, 0.1, 3, 300);
const B_RESPAWN = opts(0, TAU, 20, 1, 3, -200);
const B_CONFETTI = opts(UP, 2.2, 30, 1, 1.6, 700);
const B_FINISH = opts(0, TAU, 4, 1, 2.5, 400);
const B_LAND = opts(UP, 3, 16, 0.1, 5, 200);
const B_VAULT_DUST = opts(UP, 2.8, 20, 0.1, 5, 100);
const B_VAULT_SPARK = opts(UP, 1.6, 8, 1, 4, 900);
const B_BUMP = opts(0, TAU, 4, 1, 5, 900);
const HOT_SPARKS = [C_PRIMARY_HOT, C_WHITE, C_PRIMARY];
const PRIMARY_SPARKS = [C_PRIMARY, C_PRIMARY_HOT];
const RING_SPARKS = [C_ACCENT, C_WHITE, C_ACCENT];
const FALL_SPARKS = [C_DANGER, C_DANGER_HOT, C_DANGER, C_WHITE];
const BUMP_SPARKS = [C_WHITE, C_SECONDARY, C_PRIMARY_HOT];
const DUST = [C_DUST];
const CONFETTI_COLORS = [C_PRIMARY, C_SECONDARY, C_ACCENT, C_WHITE, C_WINDOW, C_WINDOW + 1, C_PRIMARY_HOT];
