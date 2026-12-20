/**
 * Floating hookable structures (stub): billboards, signs, monorail bridges and
 * crane jibs. Each is a dark body with its underside (the hook surface) as
 * the brightest edge; crane masts are dim decor in the BACK pass.
 *
 * Shows: per-kind drawing from `level.solids`, seeded variation from
 * `solid.style`, lit vs emissive sprites, and box lights under the hook rails.
 */
import type { Level, Solid } from "@/game/level";
import { type FrameCtx, type Layer, Pass } from "../frame";
import type { GLTheme, Rgb } from "../theme";

/** Counterweight length at the back of a crane jib. */
const CRANE_BLOCK = 62;
const PANEL_BODY = 0x05030b;

interface Mast {
  x: number;
  top: number;
  bottom: number;
}

export class Structures implements Layer {
  private solids: Solid[] = [];
  private masts: Mast[] = [];

  init(): void {}

  setLevel(level: Level): void {
    this.solids = level.solids.filter((s) => s.kind !== "building" && s.kind !== "tower");
    this.masts = [];
    for (const s of this.solids) {
      if (s.kind !== "crane") continue;
      // The jib sits on a mast rising from the tower the generator placed under its back end.
      const tower = level.solids.find((o) => o.kind === "tower" && Math.abs(o.x - (s.x + 60)) <= 2);
      if (tower) this.masts.push({ x: tower.x + tower.w / 2, top: s.y + s.h, bottom: tower.y });
    }
  }

  light(f: FrameCtx): void {
    const v = f.view;
    for (let i = 0; i < this.solids.length; i++) {
      const s = this.solids[i];
      if (!v.overlaps(s.x, s.y, s.w, s.h, 200)) continue;
      f.lights.box(s.x + s.w / 2, s.y + s.h, s.w / 2, 0, 150, f.theme.primary, 0.7);
      if (s.kind === "billboard" || s.kind === "sign") f.lights.box(s.x + s.w / 2, s.y + s.h / 2, s.w / 2, s.h / 2, 120, this.panelColor(f.theme, s), 0.5);
    }
  }

  /** Billboards and signs take one of the three neon colours from their style seed. */
  private panelColor(th: GLTheme, s: Solid): Rgb {
    const i = (s.style >> 2) % 3;
    return i === 0 ? th.secondary : i === 1 ? th.primary : th.accent;
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass === Pass.BACK) this.drawMasts(f);
    if (pass !== Pass.WORLD) return;
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    for (let i = 0; i < this.solids.length; i++) {
      const s = this.solids[i];
      if (!v.overlaps(s.x, s.y, s.w, s.h, 40)) continue;
      const x1 = s.x + s.w;
      const y1 = s.y + s.h;
      if (s.kind === "billboard" || s.kind === "sign") {
        const c = this.panelColor(th, s);
        const pulse = 0.75 + 0.25 * Math.sin(f.t * 3.2 + (s.style % 97) * 0.13);
        b.mode(1, 0, 0);
        b.rect(s.x, s.y, s.w, s.h, PANEL_BODY, 1);
        b.gradientH(s.x + 6, s.y + 6, s.w - 12, s.h - 12, c.hex, 0.22 * pulse, c.hex, 0.5 * pulse);
        // Neon frame.
        b.mode(1.8, 1, 0);
        const w = v.px(1.8);
        b.line(s.x + 1.5, s.y + 1.5, x1 - 1.5, s.y + 1.5, w, c.hex, 0.95);
        b.line(s.x + 1.5, s.y + 1.5, s.x + 1.5, y1 - 1.5, w, c.hex, 0.95);
        b.line(x1 - 1.5, s.y + 1.5, x1 - 1.5, y1 - 1.5, w, c.hex, 0.95);
      } else if (s.kind === "bridge") {
        // Half lit: metal is light enough that full lighting would make the body out-shine its own hook rail.
        b.mode(1, 0, 0.5);
        b.gradient(s.x, s.y, s.w, s.h, th.metalDark.hex, 1, th.building.hex, 1);
        b.rect(s.x, s.y - 3, s.w, 3, th.metal.hex, 0.9);
      } else {
        // Crane: counterweight block, then a see-through jib between two chords.
        b.mode(1, 0, 0.5);
        b.rect(s.x, s.y, CRANE_BLOCK, s.h, th.metalDark.hex, 1);
        b.rect(s.x + CRANE_BLOCK, s.y, s.w - CRANE_BLOCK, s.h, th.metalDark.hex, 0.55);
        b.rect(s.x + CRANE_BLOCK, s.y, s.w - CRANE_BLOCK, v.px(1.6), th.metal.hex, 0.85);
      }
      this.underside(f, s.x, x1, y1);
    }
  }

  /** The hook rail: soft halo plus a hot core along an underside. */
  private underside(f: FrameCtx, x0: number, x1: number, y: number): void {
    const b = f.batch;
    const th = f.theme;
    b.mode(1, 1, 0);
    b.glowLine(x0, y, x1, y, 40, th.primary.hex, 0.45);
    b.mode(3.4, 1, 0);
    b.line(x0, y, x1, y, f.view.px(2.6), th.primary.hex, 1);
  }

  private drawMasts(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const w = v.px(1.6);
    b.mode(1, 0, 0.5);
    for (let i = 0; i < this.masts.length; i++) {
      const m = this.masts[i];
      if (m.x < v.x0 - 60 || m.x > v.x1 + 60) continue;
      b.rect(m.x - 13 - w / 2, m.top, w, m.bottom - m.top, f.theme.metalDark.hex, 0.9);
      b.rect(m.x + 13 - w / 2, m.top, w, m.bottom - m.top, f.theme.metalDark.hex, 0.9);
    }
  }

  dispose(): void {
    this.solids = [];
    this.masts = [];
  }
}
