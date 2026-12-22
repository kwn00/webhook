/**
 * Player, rope, ghosts and the aim reticle.
 */
import { HOOK_RANGE, MAX_SPEED, PLAYER_RADIUS } from "@/game/constants";
import type { AimView, GhostView, PlayerView, Quality, RenderFrame } from "../types";
import { teleported } from "./motion";
import { font } from "./text";
import type { Theme } from "./theme";
import type { View } from "./view";

const TRAIL_LEN = 56;
const GHOST_TRAIL_LEN = 18;
const SHOOT_TIME = 0.08;
const MISS_TIME = 0.18;
const SPAWN_FLICKER = 0.7;
const LAND_SQUASH = 0.16;
const R = PLAYER_RADIUS;
const GHOST_FONT = font(11, 700);
const LABEL_STEP = 13;
const READY_PULSE = 1.1;
const TAU = Math.PI * 2;

/** Fixed-size position history (newest first when read). */
class Trail {
  readonly xs: Float32Array;
  readonly ys: Float32Array;
  head = 0;
  count = 0;
  lastSeen = 0;

  constructor(readonly cap: number) {
    this.xs = new Float32Array(cap);
    this.ys = new Float32Array(cap);
  }

  /** `dt`: seconds since the last point. */
  push(x: number, y: number, dt: number): void {
    if (this.count > 0) {
      const i = (this.head - 1 + this.cap) % this.cap;
      if (teleported(x - this.xs[i], y - this.ys[i], dt)) this.count = 0;
    }
    this.xs[this.head] = x;
    this.ys[this.head] = y;
    this.head = (this.head + 1) % this.cap;
    if (this.count < this.cap) this.count++;
  }

  /** Index of the i-th newest point. */
  at(i: number): number {
    return (this.head - 1 - i + this.cap * 2) % this.cap;
  }
}

export class Actors {
  private theme: Theme | null = null;
  private glowPrimary: HTMLCanvasElement | null = null;
  private trail = new Trail(TRAIL_LEN);
  private ghostTrails = new Map<string, Trail>();
  private frameNo = 0;
  private fireAt = -10;
  private missAt = -10;
  private missDX = 0;
  private missDY = 0;
  private spawnAt = -10;
  private landAt = -10;
  private landPower = 0;
  private dash: number[] = [0, 0];
  private zipDash: number[] = [0, 0];
  private tagX = new Float32Array(16);
  private tagY = new Float32Array(16);
  /** Measured name-tag widths (CSS px), keyed by name. */
  private tagW = new Map<string, number>();

  constructor(private readonly ctx: CanvasRenderingContext2D) {}

  setLevel(theme: Theme, glowPrimary: HTMLCanvasElement): void {
    this.theme = theme;
    this.glowPrimary = glowPrimary;
    this.reset();
  }

  reset(): void {
    this.trail.count = 0;
    this.ghostTrails.clear();
    // Web fonts may have loaded since the widths were measured.
    this.tagW.clear();
    this.fireAt = this.missAt = this.spawnAt = this.landAt = -10;
  }

  onFire(t: number): void {
    this.fireAt = t;
  }

  onMiss(t: number, x: number, y: number, x2: number, y2: number): void {
    const dx = x2 - x;
    const dy = y2 - y;
    const l = Math.sqrt(dx * dx + dy * dy) || 1;
    this.missAt = t;
    this.missDX = dx / l;
    this.missDY = dy / l;
  }

  onRespawn(t: number): void {
    this.spawnAt = t;
    this.trail.count = 0;
  }

  onLand(t: number, power: number): void {
    this.landAt = t;
    this.landPower = Math.min(1, power * 3);
  }

  draw(v: View, frame: RenderFrame, quality: Quality): void {
    const th = this.theme;
    if (!th) return;
    this.frameNo++;
    const p = frame.player;
    if (!p.respawning) this.trail.push(p.x, p.y, frame.dt);
    this.drawGhosts(v, frame);
    if (frame.aim && !p.respawning && !p.finished) this.drawAim(v, frame.aim, p, frame.t, th);
    if (p.respawning) return;
    this.drawRope(v, p, frame.t, th);
    this.drawPlayer(v, p, frame.t, th, quality);
    // Not under a demo run on the title.
    if (frame.phase === "ready" && p.grounded && p.speed < 1) this.drawReady(v, p, frame.t, th);
  }

  /** Ghost name tags in screen space (call with the screen transform). */
  drawLabels(v: View, frame: RenderFrame): void {
    const g = this.ctx;
    if (frame.ghosts.length === 0) return;
    g.font = GHOST_FONT;
    g.textAlign = "center";
    g.textBaseline = "bottom";
    let placed = 0;
    for (let i = 0; i < frame.ghosts.length; i++) {
      const gh = frame.ghosts[i];
      if (gh.alpha <= 0.02 || !v.overlaps(gh.x, gh.y, 0, 0, R)) continue;
      // Keep the whole tag on screen for ghosts hugging an edge.
      const half = this.tagWidth(gh.name) * 0.5 + 4;
      const sx = Math.min(v.cssW - half, Math.max(half, v.sx(gh.x)));
      let sy = Math.max(LABEL_STEP + 2, v.sy(gh.y - R) - 8);
      // Stack tags of ghosts that overlap (e.g. everyone at the start line).
      for (let j = 0; j < placed; j++) {
        if (Math.abs(sx - this.tagX[j]) < 90 && Math.abs(sy - this.tagY[j]) < LABEL_STEP) {
          sy = this.tagY[j] - LABEL_STEP;
          j = -1;
        }
      }
      if (placed < this.tagX.length) {
        this.tagX[placed] = sx;
        this.tagY[placed] = sy;
        placed++;
      }
      g.globalAlpha = gh.alpha * 0.55;
      g.fillStyle = "#000000";
      g.fillText(gh.name, sx + 1, sy + 1);
      g.globalAlpha = gh.alpha * 0.9;
      g.fillStyle = gh.color;
      g.fillText(gh.name, sx, sy);
    }
    g.globalAlpha = 1;
  }

  /** Width of a ghost name tag in GHOST_FONT (the context font must already be GHOST_FONT). */
  private tagWidth(name: string): number {
    let w = this.tagW.get(name);
    if (w === undefined) {
      if (this.tagW.size >= 64) this.tagW.clear();
      w = this.ctx.measureText(name).width;
      this.tagW.set(name, w);
    }
    return w;
  }

  private drawGhosts(v: View, frame: RenderFrame): void {
    const g = this.ctx;
    const ghosts = frame.ghosts;
    for (let i = 0; i < ghosts.length; i++) {
      const gh = ghosts[i];
      let tr = this.ghostTrails.get(gh.id);
      if (!tr) {
        tr = new Trail(GHOST_TRAIL_LEN);
        this.ghostTrails.set(gh.id, tr);
      }
      tr.push(gh.x, gh.y, frame.dt);
      tr.lastSeen = this.frameNo;
      if (gh.alpha <= 0.02 || !v.overlaps(gh.x - 300, gh.y - 300, 600, 600, 0)) continue;
      this.drawGhost(v, gh, tr);
    }
    if (this.frameNo % 120 === 0) {
      for (const [id, tr] of this.ghostTrails) {
        if (this.frameNo - tr.lastSeen > 60) this.ghostTrails.delete(id);
      }
    }
    g.globalAlpha = 1;
  }

  private drawGhost(v: View, gh: GhostView, tr: Trail): void {
    const g = this.ctx;
    const a = gh.alpha;
    g.globalCompositeOperation = "lighter";
    g.strokeStyle = gh.color;
    g.lineCap = "round";
    g.lineJoin = "round";
    // Trail in two tapered chunks.
    for (let chunk = 0; chunk < 2; chunk++) {
      const i0 = chunk * 8;
      const i1 = Math.min(tr.count - 1, i0 + 9);
      if (i1 <= i0) break;
      g.beginPath();
      let k = tr.at(i0);
      g.moveTo(tr.xs[k], tr.ys[k]);
      for (let i = i0 + 1; i <= i1; i++) {
        k = tr.at(i);
        g.lineTo(tr.xs[k], tr.ys[k]);
      }
      g.globalAlpha = a * (chunk === 0 ? 0.35 : 0.15);
      g.lineWidth = R * (chunk === 0 ? 1.2 : 0.7);
      g.stroke();
    }
    if (gh.hx === gh.hx) {
      g.beginPath();
      g.moveTo(gh.x, gh.y);
      g.lineTo(gh.hx, gh.hy);
      g.globalAlpha = a * 0.45;
      g.lineWidth = v.px(1.4);
      g.stroke();
    }
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = a * 0.5;
    g.fillStyle = gh.color;
    g.beginPath();
    g.arc(gh.x, gh.y, R, 0, TAU);
    g.fill();
    g.globalAlpha = a * 0.6;
    g.strokeStyle = "#ffffff";
    g.lineWidth = v.px(1.2);
    g.stroke();
    g.lineCap = "butt";
    g.lineJoin = "miter";
    g.globalAlpha = 1;
  }

  private drawAim(v: View, aim: AimView, p: PlayerView, t: number, th: Theme): void {
    const g = this.ctx;
    g.globalCompositeOperation = "lighter";
    this.dash[0] = v.px(3);
    this.dash[1] = v.px(7);
    g.setLineDash(this.dash);
    g.lineDashOffset = -t * v.px(40);
    if (aim.hit) {
      g.beginPath();
      g.moveTo(p.x, p.y);
      g.lineTo(aim.hx, aim.hy);
      g.strokeStyle = th.primary;
      g.globalAlpha = 0.5;
      g.lineWidth = v.px(1.5);
      g.stroke();
      g.setLineDash(NO_DASH);
      if (aim.auto) {
        const d = v.px(8);
        g.beginPath();
        g.moveTo(aim.hx, aim.hy - d);
        g.lineTo(aim.hx + d, aim.hy);
        g.lineTo(aim.hx, aim.hy + d);
        g.lineTo(aim.hx - d, aim.hy);
        g.closePath();
        g.fillStyle = th.accent;
        g.globalAlpha = 0.35;
        g.fill();
        g.strokeStyle = th.accentHot;
        g.globalAlpha = 1;
        g.lineWidth = v.px(1.8);
        g.stroke();
      } else {
        const r = v.px(13);
        const rot = t * 2.4;
        g.strokeStyle = th.primary;
        g.globalAlpha = 0.3;
        g.lineWidth = v.px(6);
        this.reticleArcs(aim.hx, aim.hy, r, rot);
        g.strokeStyle = th.primaryHot;
        g.globalAlpha = 1;
        g.lineWidth = v.px(2);
        this.reticleArcs(aim.hx, aim.hy, r, rot);
        g.fillStyle = "#ffffff";
        const c = v.px(1.6);
        g.fillRect(aim.hx - c, aim.hy - c, c * 2, c * 2);
      }
    } else if (!aim.auto) {
      // Out of reach: faint guide to the cursor (clamped to range) and a dim cross.
      const dx = aim.x - p.x;
      const dy = aim.y - p.y;
      const l = Math.sqrt(dx * dx + dy * dy);
      const k = l > HOOK_RANGE ? HOOK_RANGE / l : 1;
      g.beginPath();
      g.moveTo(p.x, p.y);
      g.lineTo(p.x + dx * k, p.y + dy * k);
      g.strokeStyle = "#ffffff";
      g.globalAlpha = 0.14;
      g.lineWidth = v.px(1.2);
      g.stroke();
      g.setLineDash(NO_DASH);
      const c = v.px(7);
      g.beginPath();
      g.moveTo(aim.x - c, aim.y - c);
      g.lineTo(aim.x + c, aim.y + c);
      g.moveTo(aim.x + c, aim.y - c);
      g.lineTo(aim.x - c, aim.y + c);
      g.globalAlpha = 0.4;
      g.lineWidth = v.px(1.6);
      g.stroke();
    }
    g.setLineDash(NO_DASH);
    g.lineDashOffset = 0;
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  private reticleArcs(x: number, y: number, r: number, rot: number): void {
    const g = this.ctx;
    g.beginPath();
    for (let q = 0; q < 4; q++) {
      const a0 = rot + q * (Math.PI / 2) + 0.25;
      g.moveTo(x + Math.cos(a0) * r, y + Math.sin(a0) * r);
      g.arc(x, y, r, a0, a0 + Math.PI / 2 - 0.5);
    }
    g.stroke();
  }

  private drawRope(v: View, p: PlayerView, t: number, th: Theme): void {
    const g = this.ctx;
    g.globalCompositeOperation = "lighter";
    g.lineCap = "round";
    if (p.hooked) {
      const age = t - this.fireAt;
      const k = age >= 0 && age < SHOOT_TIME ? age / SHOOT_TIME : 1;
      const tx = p.x + (p.hookX - p.x) * k;
      const ty = p.y + (p.hookY - p.y) * k;
      g.beginPath();
      g.moveTo(p.x, p.y);
      g.lineTo(tx, ty);
      if (p.ledge) {
        // Ledge zip: accent cable with chevrons racing toward the roof.
        g.strokeStyle = th.accent;
        g.globalAlpha = 0.3;
        g.lineWidth = v.px(10);
        g.stroke();
        this.zipDash[0] = v.px(10);
        this.zipDash[1] = v.px(8);
        g.setLineDash(this.zipDash);
        g.lineDashOffset = t * v.px(260);
        g.strokeStyle = th.accentHot;
        g.globalAlpha = 1;
        g.lineWidth = v.px(3.5);
        g.stroke();
        g.setLineDash(NO_DASH);
        g.lineDashOffset = 0;
      } else {
        g.strokeStyle = th.primary;
        g.globalAlpha = 0.22;
        g.lineWidth = v.px(8);
        g.stroke();
        g.globalAlpha = 0.85;
        g.lineWidth = v.px(2.8);
        g.stroke();
        g.strokeStyle = th.primaryHot;
        g.globalAlpha = 1;
        g.lineWidth = v.px(1.1);
        g.stroke();
      }
      // Claw.
      const c = v.px(3.5);
      g.fillStyle = "#ffffff";
      g.fillRect(tx - c, ty - c, c * 2, c * 2);
    }

    const mu = (t - this.missAt) / MISS_TIME;
    if (mu >= 0 && mu < 1) {
      const len = HOOK_RANGE * 0.32 * Math.sin(Math.PI * Math.min(1, mu * 1.4));
      g.beginPath();
      g.moveTo(p.x, p.y);
      g.lineTo(p.x + this.missDX * len, p.y + this.missDY * len);
      g.strokeStyle = th.primary;
      g.globalAlpha = (1 - mu) * 0.7;
      g.lineWidth = v.px(1.6);
      g.stroke();
    }
    g.lineCap = "butt";
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  /** "Waiting for the first press" pulse around the player. */
  private drawReady(v: View, p: PlayerView, t: number, th: Theme): void {
    const g = this.ctx;
    g.globalCompositeOperation = "lighter";
    g.strokeStyle = th.primaryHot;
    g.lineWidth = v.px(2);
    for (let k = 0; k < 2; k++) {
      const u = (t * READY_PULSE + k * 0.5) % 1;
      g.globalAlpha = (1 - u) * 0.8;
      g.beginPath();
      g.arc(p.x, p.y, R * (1.4 + u * 2.6), 0, TAU);
      g.stroke();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  private drawPlayer(v: View, p: PlayerView, t: number, th: Theme, quality: Quality): void {
    const g = this.ctx;
    const sp = p.speed;
    const f = Math.min(1, sp / MAX_SPEED);
    const sinceSpawn = t - this.spawnAt;
    if (sinceSpawn >= 0 && sinceSpawn < SPAWN_FLICKER && ((t * 24) | 0) % 2 === 0) return;

    // Motion trail: longer and wider when fast.
    const tr = this.trail;
    const n = Math.min(tr.count, 6 + Math.round(f * (quality === "high" ? 50 : 30)));
    g.globalCompositeOperation = "lighter";
    g.lineCap = "round";
    g.lineJoin = "round";
    if (n > 2) {
      const chunks = 5;
      const per = Math.ceil((n - 1) / chunks);
      g.strokeStyle = th.primary;
      for (let c = 0; c < chunks; c++) {
        const i0 = c * per;
        const i1 = Math.min(n - 1, i0 + per);
        if (i1 <= i0) break;
        const fade = 1 - c / chunks;
        g.beginPath();
        let k = tr.at(i0);
        g.moveTo(tr.xs[k], tr.ys[k]);
        for (let i = i0 + 1; i <= i1; i++) {
          k = tr.at(i);
          g.lineTo(tr.xs[k], tr.ys[k]);
        }
        g.globalAlpha = 0.5 * fade;
        g.lineWidth = R * (0.4 + 1.5 * fade);
        g.stroke();
      }
      g.beginPath();
      let k = tr.at(0);
      g.moveTo(tr.xs[k], tr.ys[k]);
      for (let i = 1; i < Math.min(n, 14); i++) {
        k = tr.at(i);
        g.lineTo(tr.xs[k], tr.ys[k]);
      }
      g.strokeStyle = th.primaryHot;
      g.globalAlpha = 0.6;
      g.lineWidth = R * 0.35;
      g.stroke();
    }
    g.lineCap = "butt";
    g.lineJoin = "miter";

    const glow = this.glowPrimary;
    if (glow) {
      const gs = R * (7 + f * 4);
      g.globalAlpha = 0.85;
      g.drawImage(glow, p.x - gs / 2, p.y - gs / 2, gs, gs);
    }
    g.globalCompositeOperation = "source-over";

    // Body with squash & stretch along the velocity.
    let stretch = 1 + f * 0.65;
    let angle = sp > 30 ? Math.atan2(p.vy, p.vx) : 0;
    const lu = (t - this.landAt) / LAND_SQUASH;
    if (lu >= 0 && lu < 1 && p.grounded) {
      stretch = 1 / (1 + this.landPower * 0.45 * Math.sin(Math.PI * lu));
      angle = Math.PI / 2;
    }
    const rx = R * stretch;
    const ry = R / Math.sqrt(stretch);
    g.globalAlpha = sinceSpawn >= 0 && sinceSpawn < SPAWN_FLICKER ? 0.6 : 1;
    g.fillStyle = th.primary;
    g.beginPath();
    g.ellipse(p.x, p.y, rx, ry, angle, 0, TAU);
    g.fill();
    g.strokeStyle = th.primaryHot;
    g.lineWidth = v.px(1.5);
    g.stroke();
    g.fillStyle = "#ffffff";
    g.beginPath();
    g.ellipse(p.x, p.y, rx * 0.5, ry * 0.5, angle, 0, TAU);
    g.fill();
    g.globalAlpha = 1;
  }
}

const NO_DASH: number[] = [];
