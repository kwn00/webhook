/**
 * Player, rope, ghosts and the aim reticle (stub).
 *
 *   ACTORS   ghosts (trail, rope, body), the rope, the player (trail, glow, hot core)
 *   OVERLAY  aim reticle (crisp, in world coordinates) and ghost name tags
 *
 * Shows: ribbons for trails, glow + hot-core layering, dashed lines, arcs,
 * fx-driven animation timers, a light that follows the player, cached text
 * sprites (Korean names included), a custom batch program (the ghosts'
 * hologram scanlines), and zero-allocation per-frame state.
 */
import { HOOK_RANGE, PLAYER_RADIUS } from "@/game/constants";
import type { FxEvent } from "../../../types";
import { BATCH_VS } from "../core/chunks";
import type { Program } from "../core/shader";
import { textStyle } from "../core/text";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import { parseColor } from "../theme";

const R = PLAYER_RADIUS;
const TRAIL_LEN = 40;
const GHOST_TRAIL_LEN = 16;
/** The rope takes this long to reach the hook after firing. */
const SHOOT_TIME = 0.08;
const MISS_TIME = 0.18;
const SPAWN_FLICKER = 0.7;
const READY_PULSE = 1.1;
const TAG = textStyle(11, 700);
const TAG_STEP = 13;
const MAX_TAGS = 16;
/** A ghost not seen for this many frames has left the race. */
const TRAIL_TTL = 60;

/** Batch sprites cut by scanlines that drift upward: ghosts are holograms. */
const HOLOGRAM_FS = /* glsl */ `
#include <batch_frag>
#include <scene_out>
out vec4 fragColor;
void main() {
  // One scanline pair every 3 world units, whatever the zoom or resolution.
  float row = gl_FragCoord.y / (uCamera.w * 3.0) + uClock.x * 1.5;
  fragColor = sceneOut(batchColor() * (0.6 + 0.4 * step(0.5, fract(row))));
}
`;

/** Fixed-size position history (index 0 = newest). */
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

  push(x: number, y: number): void {
    if (this.count > 0) {
      // A teleport (respawn, restart) starts a new trail.
      const i = (this.head - 1 + this.cap) % this.cap;
      const dx = x - this.xs[i];
      const dy = y - this.ys[i];
      if (dx * dx + dy * dy > 500 * 500) this.count = 0;
    }
    this.xs[this.head] = x;
    this.ys[this.head] = y;
    this.head = (this.head + 1) % this.cap;
    if (this.count < this.cap) this.count++;
  }

  at(i: number): number {
    return (this.head - 1 - i + this.cap * 2) % this.cap;
  }
}

export class Actors implements Layer {
  private readonly trail = new Trail(TRAIL_LEN);
  private readonly ghostTrails = new Map<string, Trail>();
  /** Parsed ghost colours by CSS string. */
  private readonly colors = new Map<string, number>();
  private frameNo = 0;
  private fireAt = -10;
  private missAt = -10;
  private missDX = 0;
  private missDY = 0;
  private spawnAt = -10;
  private readonly tagX = new Float32Array(MAX_TAGS);
  private readonly tagY = new Float32Array(MAX_TAGS);
  private hologram: Program | null = null;

  init(rc: RenderCtx): void {
    this.hologram = rc.programs.create("hologram", BATCH_VS, HOLOGRAM_FS);
  }

  setLevel(): void {
    this.trail.count = 0;
    this.ghostTrails.clear();
    this.fireAt = this.missAt = this.spawnAt = -10;
  }

  fx(ev: FxEvent, t: number): void {
    if (ev.type === "fire") {
      this.fireAt = t;
    } else if (ev.type === "miss") {
      const dx = ev.x2 - ev.x;
      const dy = ev.y2 - ev.y;
      const l = Math.sqrt(dx * dx + dy * dy) || 1;
      this.missAt = t;
      this.missDX = dx / l;
      this.missDY = dy / l;
    } else if (ev.type === "respawn") {
      this.spawnAt = t;
      this.trail.count = 0;
    }
  }

  update(f: FrameCtx): void {
    this.frameNo++;
    const p = f.frame.player;
    if (!p.respawning) this.trail.push(p.x, p.y);
    const ghosts = f.frame.ghosts;
    for (let i = 0; i < ghosts.length; i++) {
      const gh = ghosts[i];
      let tr = this.ghostTrails.get(gh.id);
      if (!tr) {
        tr = new Trail(GHOST_TRAIL_LEN);
        this.ghostTrails.set(gh.id, tr);
      }
      tr.push(gh.x, gh.y);
      tr.lastSeen = this.frameNo;
    }
    if (this.frameNo % 120 === 0) this.ghostTrails.forEach(this.prune);
  }

  /** Forget the trail of a ghost that left the race (a preallocated callback: no per-frame closure). */
  private readonly prune = (tr: Trail, id: string): void => {
    if (this.frameNo - tr.lastSeen > TRAIL_TTL) this.ghostTrails.delete(id);
  };

  light(f: FrameCtx): void {
    const p = f.frame.player;
    if (!p.respawning) f.lights.point(p.x, p.y, 260 + 120 * f.speedSmooth, f.theme.primary, 1.3);
  }

  draw(f: FrameCtx, pass: Pass): void {
    const p = f.frame.player;
    if (pass === Pass.ACTORS) {
      this.drawGhosts(f);
      if (p.respawning) return;
      this.drawRope(f);
      this.drawPlayer(f);
      if (f.frame.phase === "ready") this.drawReady(f);
    } else if (pass === Pass.OVERLAY) {
      if (f.frame.aim && f.alive) this.drawAim(f);
      this.drawTags(f);
    }
  }

  private color(css: string): number {
    let c = this.colors.get(css);
    if (c === undefined) {
      if (this.colors.size >= 64) this.colors.clear();
      c = parseColor(css);
      this.colors.set(css, c);
    }
    return c;
  }

  private drawGhosts(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const ghosts = f.frame.ghosts;
    b.mode(1, 1, 0);
    for (let i = 0; i < ghosts.length; i++) {
      const gh = ghosts[i];
      if (gh.alpha <= 0.02 || !v.near(gh.x, gh.y, 300)) continue;
      const c = this.color(gh.color);
      const a = gh.alpha;
      const tr = this.ghostTrails.get(gh.id);
      if (tr && tr.count > 1) {
        b.ribbonBegin();
        for (let k = 0; k < tr.count; k++) {
          const j = tr.at(k);
          const fade = 1 - k / tr.count;
          b.ribbonPoint(tr.xs[j], tr.ys[j], R * 1.2 * fade, c, a * 0.35 * fade);
        }
        b.ribbonEnd();
      }
      if (gh.hx === gh.hx) b.line(gh.x, gh.y, gh.hx, gh.hy, v.px(1.4), c, a * 0.45);
    }
    // Bodies go through the hologram program: one switch for all ghosts (each switch is a draw call).
    b.setProgram(this.hologram);
    b.mode(1.2, 0, 0);
    for (let i = 0; i < ghosts.length; i++) {
      const gh = ghosts[i];
      if (gh.alpha <= 0.02 || !v.near(gh.x, gh.y, R)) continue;
      b.circle(gh.x, gh.y, R, this.color(gh.color), gh.alpha * 0.6);
      b.ring(gh.x, gh.y, R, v.px(1.2), 0xffffff, gh.alpha * 0.6);
    }
    b.setProgram(null);
  }

  private drawRope(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const p = f.frame.player;
    const t = f.t;
    if (p.hooked) {
      const age = t - this.fireAt;
      const k = age >= 0 && age < SHOOT_TIME ? age / SHOOT_TIME : 1;
      const tx = p.x + (p.hookX - p.x) * k;
      const ty = p.y + (p.hookY - p.y) * k;
      if (p.ledge) {
        // Ledge zip: accent cable with dashes racing towards the roof.
        b.mode(1, 1, 0);
        b.glowLine(p.x, p.y, tx, ty, v.px(18), th.accent.hex, 0.5);
        b.mode(3, 1, 0);
        b.dashedLine(p.x, p.y, tx, ty, v.px(3.5), v.px(10), v.px(8), -t * v.px(260), th.accent.hex, 1);
      } else {
        b.mode(1, 1, 0);
        b.glowLine(p.x, p.y, tx, ty, v.px(16), th.primary.hex, 0.45);
        b.mode(3, 1, 0);
        b.line(p.x, p.y, tx, ty, v.px(2.2), th.primary.hex, 1);
      }
      // Claw.
      b.mode(3.5, 1, 0);
      b.circle(tx, ty, v.px(3.2), 0xffffff, 1);
    }
    const mu = (t - this.missAt) / MISS_TIME;
    if (mu >= 0 && mu < 1) {
      // A miss: the hook whips out and back.
      const len = HOOK_RANGE * 0.32 * Math.sin(Math.PI * Math.min(1, mu * 1.4));
      b.mode(1.6, 1, 0);
      b.line(p.x, p.y, p.x + this.missDX * len, p.y + this.missDY * len, v.px(1.6), th.primary.hex, (1 - mu) * 0.7);
    }
  }

  private drawPlayer(f: FrameCtx): void {
    const b = f.batch;
    const th = f.theme;
    const p = f.frame.player;
    const t = f.t;
    // Just respawned: flicker in.
    const spawning = t - this.spawnAt >= 0 && t - this.spawnAt < SPAWN_FLICKER;
    if (spawning && ((t * 24) | 0) % 2 === 0) return;

    const tr = this.trail;
    const n = Math.min(tr.count, 8 + Math.round(f.speed01 * (TRAIL_LEN - 8)));
    if (n > 2) {
      b.mode(1.3, 1, 0);
      b.ribbonBegin(true);
      for (let k = 0; k < n; k++) {
        const j = tr.at(k);
        const fade = 1 - k / n;
        b.ribbonPoint(tr.xs[j], tr.ys[j], R * (0.8 + 2.6 * fade), th.primary.hex, 0.6 * fade);
      }
      b.ribbonEnd();
    }
    b.mode(1, 1, 0);
    b.glow(p.x, p.y, R * (4 + 2.5 * f.speed01), th.primary.hex, 0.75);
    // Body: the collision circle, with a core hot enough to bloom white.
    b.mode(1.8, 0, 0);
    b.circle(p.x, p.y, R, th.primary.hex, spawning ? 0.6 : 1);
    b.mode(4, 1, 0);
    b.circle(p.x, p.y, R * 0.5, 0xffffff, 1);
  }

  /** "Waiting for the first press" pulse around the player. */
  private drawReady(f: FrameCtx): void {
    const b = f.batch;
    const p = f.frame.player;
    b.mode(2.4, 1, 0);
    for (let k = 0; k < 2; k++) {
      const u = (f.t * READY_PULSE + k * 0.5) % 1;
      b.ring(p.x, p.y, R * (1.4 + u * 2.6), f.view.px(2), f.theme.primary.hex, (1 - u) * 0.8);
    }
  }

  /** Drawn in the OVERLAY pass (after bloom) so the reticle stays pin-sharp; positions are world units. */
  private drawAim(f: FrameCtx): void {
    const aim = f.frame.aim;
    if (!aim) return;
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const p = f.frame.player;
    const t = f.t;
    b.setView(v.world);
    b.additive(1);
    if (aim.hit) {
      b.dashedLine(p.x, p.y, aim.hx, aim.hy, v.px(1.5), v.px(3), v.px(7), t * v.px(40), th.primary.hex, 0.5);
      if (aim.auto) {
        // Auto-aim target: a diamond.
        const d = v.px(8);
        const c = th.accentHot.hex;
        const w = v.px(1.8);
        b.quad(aim.hx, aim.hy - d, aim.hx + d, aim.hy, aim.hx, aim.hy + d, aim.hx - d, aim.hy, th.accent.hex, 0.35, th.accent.hex, 0.35, th.accent.hex, 0.35, th.accent.hex, 0.35);
        b.line(aim.hx, aim.hy - d, aim.hx + d, aim.hy, w, c, 1);
        b.line(aim.hx + d, aim.hy, aim.hx, aim.hy + d, w, c, 1);
        b.line(aim.hx, aim.hy + d, aim.hx - d, aim.hy, w, c, 1);
        b.line(aim.hx - d, aim.hy, aim.hx, aim.hy - d, w, c, 1);
      } else {
        // Manual aim: four rotating arcs around the landing point.
        const r = v.px(13);
        const rot = t * 2.4;
        for (let q = 0; q < 4; q++) {
          const a0 = rot + q * (Math.PI / 2) + 0.25;
          b.arc(aim.hx, aim.hy, r, v.px(6), a0, a0 + Math.PI / 2 - 0.5, th.primary.hex, 0.3);
          b.arc(aim.hx, aim.hy, r, v.px(2), a0, a0 + Math.PI / 2 - 0.5, th.primaryHot.hex, 1);
        }
        b.circle(aim.hx, aim.hy, v.px(1.8), 0xffffff, 1);
      }
    } else if (!aim.auto) {
      // Out of reach: faint guide towards the cursor (clamped to the hook range) and a dim cross on it.
      const dx = aim.x - p.x;
      const dy = aim.y - p.y;
      const l = Math.sqrt(dx * dx + dy * dy);
      const k = l > HOOK_RANGE ? HOOK_RANGE / l : 1;
      b.dashedLine(p.x, p.y, p.x + dx * k, p.y + dy * k, v.px(1.2), v.px(3), v.px(7), t * v.px(40), 0xffffff, 0.14);
      const c = v.px(7);
      b.line(aim.x - c, aim.y - c, aim.x + c, aim.y + c, v.px(1.6), 0xffffff, 0.4);
      b.line(aim.x + c, aim.y - c, aim.x - c, aim.y + c, v.px(1.6), 0xffffff, 0.4);
    }
  }

  /** Ghost name tags in CSS px; overlapping tags stack upward. */
  private drawTags(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const ghosts = f.frame.ghosts;
    let placed = 0;
    b.setView(v.screen);
    b.mode(1, 0, 0);
    for (let i = 0; i < ghosts.length; i++) {
      const gh = ghosts[i];
      if (gh.alpha <= 0.02 || !v.near(gh.x, gh.y, R)) continue;
      const tag = f.text.get(gh.name, TAG);
      // Keep the whole tag on screen for ghosts hugging an edge.
      const half = tag.w * 0.5 + 4;
      const sx = Math.min(v.cssW - half, Math.max(half, v.sx(gh.x)));
      let sy = Math.max(TAG_STEP + 2, v.sy(gh.y - R) - 8);
      for (let j = 0; j < placed; j++) {
        if (Math.abs(sx - this.tagX[j]) < 90 && Math.abs(sy - this.tagY[j]) < TAG_STEP) {
          sy = this.tagY[j] - TAG_STEP;
          j = -1;
        }
      }
      if (placed < MAX_TAGS) {
        this.tagX[placed] = sx;
        this.tagY[placed] = sy;
        placed++;
      }
      b.stamp(tag, sx + 1, sy + 1, 0.5, 1, 1, 0x000000, gh.alpha * 0.55);
      b.stamp(tag, sx, sy, 0.5, 1, 1, this.color(gh.color), gh.alpha * 0.9);
    }
  }

  dispose(): void {
    this.hologram?.dispose();
    this.hologram = null;
    this.ghostTrails.clear();
    this.colors.clear();
  }
}
