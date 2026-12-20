/**
 * The street: rising haze, the red danger line at STREET_Y and the dark
 * below-street canyon with a perspective laser grid and traffic light trails.
 * Falling below the line kills, so it is the most saturated red on screen.
 *
 * Haze, canyon and the pulsing red glow are one 1px-wide vertical strip
 * (repainted when the pulse moves a step) stretched across the view: a single
 * cheap blit instead of three full-width gradient fills (see canvas.ts).
 */
import { STREET_Y } from "@/game/constants";
import type { Quality } from "../types";
import { context2d, makeCanvas, releaseCanvas } from "./canvas";
import { type Theme, mix, rgba } from "./theme";
import type { View } from "./view";

const HAZE_H = 460;
const ABYSS_H = 420;
/** The strip spans the haze and the canyon. */
const STRIP_TOP = STREET_Y - HAZE_H;
const STRIP_H = HAZE_H + ABYSS_H;
const STRIP_ROWS = 512;
/** The glow pulse (0.82 +- 0.18) is quantized to this many steps. */
const PULSE_STEPS = 16;
const GRID_STEP = 140;
const HEADLIGHT = "#fff1c4";
const TAILLIGHT = "#ff3355";

interface Lane {
  y: number;
  spacing: number;
  speed: number;
  len: number;
  width: number;
  color: string;
}

const LANES: Lane[] = [
  { y: STREET_Y + 38, spacing: 260, speed: 520, len: 70, width: 2.5, color: TAILLIGHT },
  { y: STREET_Y + 70, spacing: 330, speed: -760, len: 110, width: 3.5, color: HEADLIGHT },
  { y: STREET_Y + 128, spacing: 420, speed: 980, len: 170, width: 5, color: TAILLIGHT },
  { y: STREET_Y + 215, spacing: 520, speed: -1300, len: 260, width: 7, color: HEADLIGHT },
];

export class Street {
  private theme: Theme | null = null;
  private haze: CanvasGradient | null = null;
  private abyss: CanvasGradient | null = null;
  private glow: CanvasGradient | null = null;
  /** Solid fill below the abyss gradient. */
  private deep = "#000000";
  /** Haze + canyon + glow column (world y STRIP_TOP .. STRIP_TOP + STRIP_H). */
  private strip: HTMLCanvasElement | null = null;
  private stripStep = -1;

  constructor(private readonly ctx: CanvasRenderingContext2D) {}

  setLevel(theme: Theme): void {
    this.theme = theme;
    this.stripStep = -1;
    if (!this.strip) this.strip = makeCanvas(1, STRIP_ROWS);
    const g = this.ctx;
    const haze = g.createLinearGradient(0, STREET_Y - HAZE_H, 0, STREET_Y);
    haze.addColorStop(0, rgba(theme.haze, 0));
    haze.addColorStop(0.6, rgba(theme.haze, 0.08));
    haze.addColorStop(1, rgba(mix(theme.haze, theme.danger, 0.35), 0.3));
    this.haze = haze;
    this.deep = mix(theme.abyss, "#000000", 0.5);
    const abyss = g.createLinearGradient(0, STREET_Y, 0, STREET_Y + ABYSS_H);
    abyss.addColorStop(0, rgba(theme.abyss, 0.72));
    abyss.addColorStop(0.25, rgba(theme.abyss, 0.93));
    abyss.addColorStop(0.6, theme.abyss);
    abyss.addColorStop(1, this.deep);
    this.abyss = abyss;
    const glow = g.createLinearGradient(0, STREET_Y - 90, 0, STREET_Y + 200);
    glow.addColorStop(0, rgba(theme.danger, 0));
    glow.addColorStop(0.22, rgba(theme.danger, 0.12));
    glow.addColorStop(0.31, rgba(theme.danger, 0.55));
    glow.addColorStop(0.42, rgba(theme.danger, 0.2));
    glow.addColorStop(1, rgba(theme.danger, 0));
    this.glow = glow;
  }

  /** Haze, canyon and the glow at pulse step `step` into the strip. */
  private paintStrip(step: number): void {
    const c = this.strip;
    if (!c || !this.haze || !this.abyss || !this.glow) return;
    const g = context2d(c);
    const k = STRIP_ROWS / STRIP_H;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, 1, STRIP_ROWS);
    // World y from here on (the gradients are in world coordinates).
    g.setTransform(1, 0, 0, k, 0, -STRIP_TOP * k);
    g.fillStyle = this.haze;
    g.fillRect(0, STREET_Y - HAZE_H, 1, HAZE_H);
    g.fillStyle = this.abyss;
    g.fillRect(0, STREET_Y, 1, ABYSS_H);
    g.globalAlpha = 0.82 + 0.18 * ((2 * step) / PULSE_STEPS - 1);
    g.fillStyle = this.glow;
    g.fillRect(0, STREET_Y - 90, 1, 290);
    g.globalAlpha = 1;
    this.stripStep = step;
  }

  draw(v: View, t: number, quality: Quality): void {
    const th = this.theme;
    if (!th || !this.strip) return;
    if (v.y1 < STREET_Y - HAZE_H) return;
    const g = this.ctx;
    const x0 = v.x0 - 10;
    const w = v.x1 - v.x0 + 20;

    const wave = Math.sin(t * 3.4);
    const pulse = 0.82 + 0.18 * wave;
    const step = Math.round(((wave + 1) / 2) * PULSE_STEPS);
    if (step !== this.stripStep) this.paintStrip(step);
    g.drawImage(this.strip, x0, STRIP_TOP, w, STRIP_H);
    if (v.y1 > STREET_Y + ABYSS_H) {
      g.fillStyle = this.deep;
      g.fillRect(x0, STREET_Y + ABYSS_H - 1, w, v.y1 - STREET_Y - ABYSS_H + 2);
    }

    g.globalCompositeOperation = "lighter";
    if (v.y1 > STREET_Y) {
      this.drawGrid(v, quality, th);
      this.drawTraffic(v, t, quality);
    }

    // The danger line itself.
    g.beginPath();
    g.moveTo(x0, STREET_Y);
    g.lineTo(x0 + w, STREET_Y);
    g.strokeStyle = th.danger;
    g.globalAlpha = 0.22 * pulse;
    g.lineWidth = v.px(24);
    g.stroke();
    g.globalAlpha = 0.8 * pulse;
    g.lineWidth = v.px(6);
    g.stroke();
    g.strokeStyle = th.dangerHot;
    g.globalAlpha = 1;
    g.lineWidth = v.px(2.4);
    g.stroke();
    this.drawHazard(v, t, th);
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  /** Warning chevrons riding just above the line, scrolling slowly. */
  private drawHazard(v: View, t: number, th: Theme): void {
    const g = this.ctx;
    const step = 90;
    const off = (t * 40) % step;
    const y = STREET_Y - v.px(5);
    const hgt = v.px(7);
    const half = v.px(6);
    g.beginPath();
    for (let x = Math.floor(v.x0 / step) * step + off; x < v.x1 + step; x += step) {
      g.moveTo(x - half, y - hgt);
      g.lineTo(x, y);
      g.lineTo(x + half, y - hgt);
    }
    g.strokeStyle = th.dangerHot;
    g.globalAlpha = 0.75;
    g.lineWidth = v.px(1.6);
    g.stroke();
    g.globalAlpha = 1;
  }

  /** Synthwave floor receding below the line: rows get sparser with depth. */
  private drawGrid(v: View, quality: Quality, th: Theme): void {
    const g = this.ctx;
    const bottom = Math.min(v.y1, STREET_Y + ABYSS_H);
    g.beginPath();
    let d = 14;
    for (let k = 0; k < 9 && STREET_Y + d < bottom; k++) {
      g.moveTo(v.x0, STREET_Y + d);
      g.lineTo(v.x1, STREET_Y + d);
      d *= 1.5;
    }
    if (quality === "high") {
      const vx = v.camX;
      const depth = bottom - STREET_Y;
      const splay = 1 + depth / 160;
      const first = Math.floor(v.x0 / GRID_STEP) * GRID_STEP;
      for (let x = first; x <= v.x1 + GRID_STEP; x += GRID_STEP) {
        g.moveTo(x, STREET_Y);
        g.lineTo(vx + (x - vx) * splay, STREET_Y + depth);
      }
    }
    g.strokeStyle = th.danger;
    g.globalAlpha = 0.3;
    g.lineWidth = v.px(1.3);
    g.stroke();
    g.globalAlpha = 1;
  }

  private drawTraffic(v: View, t: number, quality: Quality): void {
    const g = this.ctx;
    const lanes = quality === "high" ? LANES.length : 2;
    g.lineCap = "round";
    for (let l = 0; l < lanes; l++) {
      const lane = LANES[l];
      if (lane.y - 10 > v.y1) continue;
      const dir = lane.speed > 0 ? 1 : -1;
      const shift = lane.speed * t;
      const n0 = Math.floor((v.x0 - lane.len - shift) / lane.spacing) - 1;
      const n1 = Math.floor((v.x1 + lane.len - shift) / lane.spacing) + 1;
      // Two passes over the same cars: long faint tails, then short bright heads.
      for (let pass = 0; pass < 2; pass++) {
        g.beginPath();
        for (let n = n0; n <= n1; n++) {
          const h = Math.imul(n, 0x9e3779b1) >>> 0;
          if ((h & 7) === 0) continue;
          const x = n * lane.spacing + shift + ((h >>> 8) % 1000) * 0.0006 * lane.spacing;
          const len = lane.len * (0.7 + ((h >>> 20) & 7) * 0.08);
          g.moveTo(x, lane.y);
          g.lineTo(x - dir * (pass === 0 ? len : len * 0.12), lane.y);
        }
        g.strokeStyle = lane.color;
        if (pass === 0) {
          g.globalAlpha = 0.28;
          g.lineWidth = lane.width * 1.6;
        } else {
          g.globalAlpha = 1;
          g.lineWidth = lane.width;
        }
        g.stroke();
      }
    }
    g.lineCap = "butt";
    g.globalAlpha = 1;
  }

  destroy(): void {
    releaseCanvas(this.strip);
    this.strip = null;
    this.stripStep = -1;
  }
}
