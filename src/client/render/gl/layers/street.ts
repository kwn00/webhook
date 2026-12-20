/**
 * The street (stub): haze rising above it, the red danger line at STREET_Y and
 * the dark canyon below, WORLD pass; a red warning glow creeping up the
 * screen while the player is falling towards it, FRONT pass.
 *
 * Shows: gradients through the batch, a hot emissive line, a box light used
 * as a horizontal band (the street glow), screen-space drawing inside a scene
 * pass, and driving a post parameter (wet-street reflection).
 */
import { STREET_Y } from "@/game/constants";
import type { Level } from "@/game/level";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import { type GLTheme, mixHex } from "../theme";

const HAZE_H = 460;
const ABYSS_H = 420;

export class Street implements Layer {
  private rc: RenderCtx | null = null;
  private hazeLow = 0;
  private deep = 0;

  init(rc: RenderCtx): void {
    this.rc = rc;
  }

  setLevel(level: Level, theme: GLTheme): void {
    this.hazeLow = mixHex(theme.haze.hex, theme.danger.hex, 0.35);
    this.deep = mixHex(theme.abyss.hex, 0x000000, 0.5);
    // Wet streets mirror the city on rain days.
    if (this.rc) this.rc.post.params.reflection = level.weather === "rain" ? 0.3 : 0;
  }

  private pulse(t: number): number {
    return 0.82 + 0.18 * Math.sin(t * 3.4);
  }

  light(f: FrameCtx): void {
    // A box wider than the view is a band: the street glows red onto everything near it.
    const v = f.view;
    f.lights.box(v.camX, STREET_Y, v.x1 - v.x0, 0, 260, f.theme.danger, 0.9 * this.pulse(f.t));
  }

  draw(f: FrameCtx, pass: Pass): void {
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    if (pass === Pass.FRONT) {
      if (f.danger <= 0.01) return;
      b.setView(v.screen);
      b.mode(1, 1, 0);
      b.gradient(0, v.cssH * 0.55, v.cssW, v.cssH * 0.45, th.danger.hex, 0, th.danger.hex, 0.55 * f.danger);
      return;
    }
    if (pass !== Pass.WORLD || v.y1 < STREET_Y - HAZE_H) return;
    const x = v.x0 - 10;
    const w = v.x1 - v.x0 + 20;
    const pulse = this.pulse(f.t);

    b.mode(1, 0, 0);
    b.gradient(x, STREET_Y - HAZE_H, w, HAZE_H * 0.6, th.haze.hex, 0, th.haze.hex, 0.08);
    b.gradient(x, STREET_Y - HAZE_H * 0.4, w, HAZE_H * 0.4, th.haze.hex, 0.08, this.hazeLow, 0.3);
    // Canyon: swallows the building feet.
    b.gradient(x, STREET_Y, w, ABYSS_H * 0.25, th.abyss.hex, 0.72, th.abyss.hex, 0.93);
    b.gradient(x, STREET_Y + ABYSS_H * 0.25, w, ABYSS_H * 0.75, th.abyss.hex, 0.93, this.deep, 1);
    if (v.y1 > STREET_Y + ABYSS_H) b.rect(x, STREET_Y + ABYSS_H, w, v.y1 - STREET_Y - ABYSS_H + 2, this.deep, 1);

    // The danger line.
    b.mode(1.2, 1, 0);
    b.glowLine(x, STREET_Y, x + w, STREET_Y, 150, th.danger.hex, 0.5 * pulse);
    b.mode(3.5, 1, 0);
    b.line(x, STREET_Y, x + w, STREET_Y, v.px(2.6), th.danger.hex, 1);
  }

  dispose(): void {
    this.rc = null;
  }
}
