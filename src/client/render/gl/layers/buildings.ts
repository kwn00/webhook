/**
 * Buildings and towers (stub): dark lit bodies with the bright `primary` roof
 * edge and ledge-zip zone, WORLD pass.
 *
 * Shows: lit quads through the batch (`lit(1)` + the theme's `*Lit` albedos),
 * hot additive neon on top, view culling, and one box light per roof edge so
 * the neon tints what is near it.
 */
import { LEDGE_GRAB, STREET_Y } from "@/game/constants";
import type { Level } from "@/game/level";
import { type FrameCtx, type Layer, Pass } from "../frame";

/** The roof-level tint fades into the body colour over this height. */
const TOP_FADE = 260;
/** Upper part of the ledge zone drawn at full brightness. */
const GRAB_BRIGHT = LEDGE_GRAB * 0.45;

export class Buildings implements Layer {
  /** x, y, w, h of every building/tower, in level order (sorted by x). */
  private rects = new Float32Array(0);
  private count = 0;

  init(): void {}

  setLevel(level: Level): void {
    const list = level.solids.filter((s) => s.kind === "building" || s.kind === "tower");
    this.count = list.length;
    this.rects = new Float32Array(list.length * 4);
    list.forEach((s, i) => this.rects.set([s.x, s.y, s.w, s.h], i * 4));
  }

  light(f: FrameCtx): void {
    const r = this.rects;
    const v = f.view;
    for (let i = 0; i < this.count; i++) {
      const o = i * 4;
      if (r[o] > v.x1 + 120 || r[o] + r[o + 2] < v.x0 - 120) continue;
      f.lights.box(r[o] + r[o + 2] * 0.5, r[o + 1], r[o + 2] * 0.5, 0, 110, f.theme.primary, 0.55);
    }
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass !== Pass.WORLD) return;
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const r = this.rects;

    // Bodies: albedo under ambient + light buffer.
    b.mode(1, 0, 1);
    for (let i = 0; i < this.count; i++) {
      const o = i * 4;
      const x = r[o];
      const y = r[o + 1];
      const w = r[o + 2];
      const h = r[o + 3];
      if (!v.overlaps(x, y, w, h)) continue;
      const fade = Math.min(TOP_FADE, h);
      b.gradient(x, y, w, fade, th.buildingTopLit.hex, 1, th.buildingLit.hex, 1);
      if (h > fade) b.rect(x, y + fade, w, h - fade, th.buildingLit.hex, 1);
    }

    // Faint wall edges below the ledge zone.
    b.mode(1, 0, 0);
    const hair = v.px(1.5);
    for (let i = 0; i < this.count; i++) {
      const o = i * 4;
      const x = r[o];
      const y = r[o + 1] + LEDGE_GRAB;
      const w = r[o + 2];
      if (!v.overlaps(x, y, w, STREET_Y - y) || y >= STREET_Y) continue;
      b.rect(x - hair * 0.5, y, hair, STREET_Y - y, th.edge.hex, 0.7);
      b.rect(x + w - hair * 0.5, y, hair, STREET_Y - y, th.edge.hex, 0.7);
    }

    // Roof line + ledge zone: soft halo, then a hot core that blooms.
    const core = v.px(2.2);
    for (let i = 0; i < this.count; i++) {
      const o = i * 4;
      const x = r[o];
      const y = r[o + 1];
      const w = r[o + 2];
      if (!v.overlaps(x, y, w, LEDGE_GRAB, 40)) continue;
      const x1 = x + w;
      const yb = y + GRAB_BRIGHT;
      b.mode(1, 1, 0);
      b.glowLine(x, y, x1, y, 34, th.primary.hex, 0.4);
      b.mode(3, 1, 0);
      b.line(x, y, x1, y, core, th.primary.hex, 1);
      b.line(x, y, x, yb, core, th.primary.hex, 1);
      b.line(x1, y, x1, yb, core, th.primary.hex, 1);
      // Lower part of the zone fades out.
      b.mode(1.6, 1, 0);
      const c = th.primary.hex;
      const hw = core * 0.5;
      b.quad(x - hw, yb, x + hw, yb, x + hw, y + LEDGE_GRAB, x - hw, y + LEDGE_GRAB, c, 0.9, c, 0.9, c, 0, c, 0);
      b.quad(x1 - hw, yb, x1 + hw, yb, x1 + hw, y + LEDGE_GRAB, x1 - hw, y + LEDGE_GRAB, c, 0.9, c, 0.9, c, 0, c, 0);
    }
  }

  dispose(): void {
    this.count = 0;
  }
}
