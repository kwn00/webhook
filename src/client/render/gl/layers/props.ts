/**
 * Course props (stub): hover drones (anchors), boost rings, checkpoint beams
 * and the finish gate.
 *
 *   BACK     checkpoint beams and the finish gate (behind buildings)
 *   WORLD    rings, drones
 *   OVERLAY  "CP1".. and "FINISH" labels
 *
 * Shows: a Canvas-painted atlas sprite (the drone body), shape primitives
 * for everything that glows, state from the RenderFrame (`ringsUsed`,
 * `checkpoint`, hook range), fx-driven flashes, lights, and text labels.
 */
import { HOOK_RANGE, PLAYER_RADIUS, RING_RADIUS } from "@/game/constants";
import type { Level } from "@/game/level";
import type { FxEvent } from "../../../types";
import type { Region } from "../core/atlas";
import { textStyle } from "../core/text";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import type { GLTheme } from "../theme";

const DRONE_W = 64;
const DRONE_H = 30;
/** Texels per world unit of the drone sprite (sharp up to ~3x zoom). */
const DRONE_SCALE = 3;
const BEAM_H = 1700;
const RING_FADE = 0.45;
const CP_FLASH = 0.8;
const FINISH_FLASH = 1.2;
const GATE_POST = 130;
const GATE_TOP = 345;
const LABEL = textStyle(13, 800);
const FINISH_LABEL = textStyle(20, 900);

export class Props implements Layer {
  private rc: RenderCtx | null = null;
  private drone: Region | null = null;
  /** Time each ring was first seen used (NaN = available). */
  private ringUsedAt = new Float64Array(0);
  private cpRoof = new Float32Array(0);
  private cpFlashAt = new Float64Array(0);
  private cpLabels: string[] = [];
  private finishRoof = 0;
  private finishFlashAt = -10;

  init(rc: RenderCtx): void {
    this.rc = rc;
  }

  setLevel(level: Level, theme: GLTheme): void {
    const rc = this.rc;
    if (!rc) return;
    this.ringUsedAt = new Float64Array(level.rings.length).fill(NaN);
    this.cpRoof = Float32Array.from(level.checkpoints, (c) => c.spawnY + PLAYER_RADIUS + 1);
    this.cpFlashAt = new Float64Array(level.checkpoints.length).fill(-10);
    this.cpLabels = level.checkpoints.map((_, i) => `CP${i + 1}`);
    this.finishRoof = roofAt(level, level.finishX);
    this.finishFlashAt = -10;
    // Sprites go into the shared atlas here: it was reset for the new level.
    const p = theme.palette;
    this.drone = rc.atlas.add(
      DRONE_W,
      DRONE_H,
      (g, w, h) => {
        g.translate(w / 2, h / 2);
        g.strokeStyle = "#8a93a8";
        g.lineWidth = 2.2;
        g.beginPath();
        g.moveTo(-8, -1);
        g.lineTo(-22, -7);
        g.moveTo(8, -1);
        g.lineTo(22, -7);
        g.stroke();
        g.fillStyle = "rgba(255,255,255,0.3)";
        for (const sx of [-22, 22]) {
          g.beginPath();
          g.ellipse(sx, -9, 9, 1.8, 0, 0, Math.PI * 2);
          g.fill();
        }
        g.fillStyle = "#141824";
        g.beginPath();
        g.ellipse(0, 0, 12, 7, 0, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = p.secondary;
        g.lineWidth = 1.4;
        g.stroke();
      },
      DRONE_SCALE,
    );
  }

  fx(ev: FxEvent, t: number): void {
    if (ev.type === "checkpoint" && ev.index >= 0 && ev.index < this.cpFlashAt.length) this.cpFlashAt[ev.index] = t;
    else if (ev.type === "finish") this.finishFlashAt = t;
  }

  update(f: FrameCtx): void {
    // Remember when each ring was taken, so it can fade out.
    const used = f.frame.ringsUsed;
    const at = this.ringUsedAt;
    for (let i = 0; i < at.length; i++) {
      if (!(used.length > i && used[i] !== 0)) at[i] = NaN;
      else if (at[i] !== at[i]) at[i] = f.t;
    }
  }

  light(f: FrameCtx): void {
    const level = f.level;
    const v = f.view;
    const th = f.theme;
    const p = f.frame.player;
    for (let i = 0; i < level.anchors.length; i++) {
      const a = level.anchors[i];
      if (!v.near(a.x, a.y, 260)) continue;
      const hooked = p.hooked && Math.abs(p.hookX - a.x) < 0.5 && Math.abs(p.hookY - a.y) < 0.5;
      f.lights.point(a.x, a.y, 240, th.secondary, hooked ? 1.8 : 1);
    }
    for (let i = 0; i < level.rings.length; i++) {
      const r = level.rings[i];
      if (this.ringUsedAt[i] === this.ringUsedAt[i] || !v.near(r.x, r.y, 260)) continue;
      f.lights.point(r.x, r.y, 230, th.accent, 0.9);
    }
    for (let i = 0; i < level.checkpoints.length; i++) {
      const cx = level.checkpoints[i].x;
      if (cx < v.x0 - 300 || cx > v.x1 + 300) continue;
      f.lights.point(cx, this.cpRoof[i] - 40, 280, f.frame.checkpoint >= i ? th.primary : th.accent, 0.8 + this.flash(f.t, this.cpFlashAt[i], CP_FLASH));
    }
  }

  /** 1 -> 0 over `span` seconds after `at`. */
  private flash(t: number, at: number, span: number): number {
    const u = (t - at) / span;
    return u >= 0 && u < 1 ? 1 - u : 0;
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass === Pass.BACK) {
      this.drawBeams(f);
      this.drawGate(f);
    } else if (pass === Pass.WORLD) {
      this.drawRings(f);
      this.drawDrones(f);
    } else if (pass === Pass.OVERLAY) {
      this.drawLabels(f);
    }
  }

  private drawBeams(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const cps = f.level.checkpoints;
    for (let i = 0; i < cps.length; i++) {
      const cx = cps[i].x;
      if (cx < v.x0 - 120 || cx > v.x1 + 120) continue;
      const roof = this.cpRoof[i];
      const done = f.frame.checkpoint >= i;
      const flash = this.flash(f.t, this.cpFlashAt[i], CP_FLASH);
      const c = done ? th.primary.hex : th.accent.hex;
      const half = 24 + flash * 50;
      const a = (done ? 0.22 : 0.36 + 0.06 * Math.sin(f.t * 4 + i)) + flash * 0.35;
      // The wide column stays under the bloom threshold (a big hot area would flood the screen); only the thin core is hot.
      b.mode(1, 1, 0);
      b.gradient(cx - half, roof - BEAM_H, half * 2, BEAM_H, c, 0, c, a);
      b.mode(2.4, 1, 0);
      b.gradient(cx - 2, roof - BEAM_H, 4, BEAM_H, c, 0, c, Math.min(1, a * 2));
      b.mode(1.6, 1, 0);
      b.glowEllipse(cx, roof, 60 + flash * 40, 9, c, 0.9);
    }
  }

  private drawGate(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const fx = f.level.finishX;
    if (fx < v.x0 - 300 || fx > v.x1 + 300) return;
    const roof = this.finishRoof;
    const top = roof - GATE_TOP;
    const flash = this.flash(f.t, this.finishFlashAt, FINISH_FLASH);
    // The finish plane.
    b.mode(1.5, 1, 0);
    b.rect(fx - 10, top, 20, roof - top, th.accent.hex, 0.14 + 0.06 * Math.sin(f.t * 6) + flash * 0.4);
    b.mode(2.5, 1, 0);
    b.line(fx, top, fx, roof, v.px(2), th.accent.hex, 0.85);
    // Posts and the header bar the label sits on.
    for (let s = -1; s <= 1; s += 2) {
      const x = fx + s * GATE_POST;
      b.mode(1, 1, 0);
      b.glowLine(x, roof, x, top, 30, th.primary.hex, 0.4);
      b.mode(3, 1, 0);
      b.line(x, roof, x, top, v.px(3), th.primary.hex, 1);
    }
    b.mode(1, 0, 0);
    b.rect(fx - GATE_POST - 20, top - 70, GATE_POST * 2 + 40, 70, 0x06040c, 1);
    b.mode(2.6, 1, 0);
    b.line(fx - GATE_POST - 20, top, fx + GATE_POST + 20, top, v.px(2.4), th.primary.hex, 1);
    b.line(fx - GATE_POST - 20, top - 70, fx + GATE_POST + 20, top - 70, v.px(2.4), th.primary.hex, 1);
    if (flash > 0) {
      b.mode(1.5, 1, 0);
      b.glow(fx, top + 100, 260, th.accent.hex, flash * 0.5);
    }
  }

  private drawRings(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const rings = f.level.rings;
    const reach = RING_RADIUS * 2;
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      if (!v.near(r.x, r.y, reach)) continue;
      const usedAt = this.ringUsedAt[i];
      let scale = 1 + 0.035 * Math.sin(f.t * 5 + i);
      let alpha = 1;
      if (usedAt === usedAt) {
        // Taken: bursts outward and fades.
        const u = (f.t - usedAt) / RING_FADE;
        if (u >= 1) continue;
        scale = 1 + u * 0.6;
        alpha = 1 - u;
      }
      const rad = RING_RADIUS * scale;
      b.mode(1, 1, 0);
      b.ring(r.x, r.y, rad, 26, th.accent.hex, 0.35 * alpha, 13);
      b.mode(3.2, 1, 0);
      b.ring(r.x, r.y, rad, 3.2, th.accent.hex, alpha);
      b.mode(1.4, 1, 0);
      b.ring(r.x, r.y, rad - 9, 1.5, th.accent.hex, 0.5 * alpha);
    }
  }

  private drawDrones(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const t = f.t;
    const p = f.frame.player;
    const anchors = f.level.anchors;
    const range2 = HOOK_RANGE * HOOK_RANGE;
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      if (!v.near(a.x, a.y, 90)) continue;
      const dx = a.x - p.x;
      const dy = a.y - p.y;
      const inRange = f.alive && dx * dx + dy * dy <= range2;
      const hooked = p.hooked && Math.abs(p.hookX - a.x) < 0.5 && Math.abs(p.hookY - a.y) < 0.5;
      // A hooked drone holds still: the rope end must stay on it.
      const y = hooked ? a.y : a.y + Math.sin(t * 2.1 + i * 1.7) * 2.5;

      b.mode(1, 1, 0);
      b.glow(a.x, y, hooked ? 75 : inRange ? 60 : 40, th.secondary.hex, hooked ? 0.9 : inRange ? 0.7 : 0.4);
      if (hooked && ((t * 14) | 0) % 2 === 0) b.glow(a.x, y, 45, 0xffffff, 0.45);
      // Pulsing magnet ring; faster and brighter in hook range, plus a steady ring.
      const ph = (t * (inRange ? 1.4 : 0.8) + i * 0.37) % 1;
      b.mode(inRange ? 2.4 : 1.4, 1, 0);
      b.ring(a.x, y, 18 + ph * 30, v.px(inRange ? 2 : 1.4), th.secondary.hex, (1 - ph) * (inRange ? 0.85 : 0.45));
      if (inRange) b.ring(a.x, y, 24, v.px(2), th.secondary.hex, 0.7);

      if (this.drone) {
        b.mode(1, 0, 0.6);
        b.stamp(this.drone, a.x, y, 0.5, 0.5);
      }
      // Sensor eye: the hot spot the rope attaches to.
      b.mode(3.5, 1, 0);
      b.circle(a.x, y + 0.5, 3.4, th.secondary.hex, 1);
    }
  }

  private drawLabels(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const cps = f.level.checkpoints;
    for (let i = 0; i < cps.length; i++) {
      const cx = cps[i].x;
      if (cx < v.x0 - 100 || cx > v.x1 + 100) continue;
      const sx = v.sx(cx);
      const sy = v.sy(this.cpRoof[i] - 300);
      if (sy < -20 || sy > v.cssH + 20) continue;
      const done = f.frame.checkpoint >= i;
      const c = done ? th.primary : th.accent;
      b.rect(sx - 24, sy - 11, 48, 22, 0x000000, 0.75);
      b.line(sx - 24, sy - 11, sx + 24, sy - 11, 1.5, c.hex, 1);
      b.line(sx - 24, sy + 11, sx + 24, sy + 11, 1.5, c.hex, 1);
      b.stamp(f.text.get(this.cpLabels[i], LABEL), sx, sy + 1, 0.5, 0.5, 1, done ? th.primaryHot.hex : th.accentHot.hex, 1);
    }
    const fx = f.level.finishX;
    if (fx > v.x0 - 300 && fx < v.x1 + 300) {
      b.stamp(f.text.get("FINISH", FINISH_LABEL), v.sx(fx), v.sy(this.finishRoof - GATE_TOP - 35), 0.5, 0.5, Math.max(0.6, v.zoom), th.accentHot.hex, 1);
    }
  }

  dispose(): void {
    this.rc = null;
    this.drone = null;
  }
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
