/**
 * Screen-space finishing: speed lines, fx flash, street-danger glow, and (on
 * 'high') a pre-rendered overlay blitted 1:1 each frame: vignette + scanlines,
 * with the fog-day veil baked in. 'low' has no overlay and draws the veil as
 * a single solid fill instead.
 */
import { STREET_Y } from "@/game/constants";
import type { Weather as WeatherKind } from "@/game/level";
import type { PlayerView, Quality } from "../types";
import { context2d, makeCanvas, releaseCanvas } from "./canvas";
import { DANGER, type Theme, rgba } from "./theme";
import type { View } from "./view";

const SPEED_LINES = 30;
const SPEED_MIN = 1400;
const SPEED_FULL = 2500;
/** Height above the street where the falling-danger glow starts. */
const DANGER_DIST = 320;
/** Fog days: the whole screen sinks into the fog by this much. */
const FOG_VEIL = 0.1;
/**
 * Flashes at least this strong are additive; the faint tail is alpha-blended,
 * which looks the same at that strength and avoids a full-screen 'lighter'
 * fill (several times slower in software canvases) for most of a flash.
 */
const FLASH_ADDITIVE = 0.05;

export class Post {
  private overlay: HTMLCanvasElement | null = null;
  private danger: HTMLCanvasElement | null = null;
  private lx = new Float32Array(SPEED_LINES);
  private ly = new Float32Array(SPEED_LINES);
  private ll = new Float32Array(SPEED_LINES);
  private theme: Theme | null = null;
  /** Fog-day veil color (null on other days). */
  private veil: string | null = null;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private quality: Quality = "high";

  constructor(private readonly ctx: CanvasRenderingContext2D) {}

  setLevel(theme: Theme, weather: WeatherKind): void {
    this.theme = theme;
    const veil = weather === "fog" ? theme.fog : null;
    if (veil !== this.veil) {
      this.veil = veil;
      this.paintOverlay();
    }
  }

  setQuality(q: Quality): void {
    if (q === this.quality) return;
    this.quality = q;
    this.paintOverlay();
  }

  resize(cssW: number, cssH: number, dpr: number): void {
    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;
    this.paintOverlay();
    if (!this.danger) {
      const c = makeCanvas(1, 64);
      const g = context2d(c);
      const grad = g.createLinearGradient(0, 0, 0, 64);
      grad.addColorStop(0, rgba(DANGER, 0));
      grad.addColorStop(1, rgba(DANGER, 0.55));
      g.fillStyle = grad;
      g.fillRect(0, 0, 1, 64);
      this.danger = c;
    }
    for (let i = 0; i < SPEED_LINES; i++) this.respawnLine(i, cssW, cssH);
  }

  private paintOverlay(): void {
    if (this.quality === "low") {
      // Low quality skips the full-screen overlay blit entirely.
      releaseCanvas(this.overlay);
      this.overlay = null;
      return;
    }
    const W = Math.max(1, Math.round(this.cssW * this.dpr));
    const H = Math.max(1, Math.round(this.cssH * this.dpr));
    const c = this.overlay ?? makeCanvas(W, H);
    c.width = W;
    c.height = H;
    const g = context2d(c);
    g.clearRect(0, 0, W, H);
    if (this.veil) {
      g.globalAlpha = FOG_VEIL;
      g.fillStyle = this.veil;
      g.fillRect(0, 0, W, H);
      g.globalAlpha = 1;
    }
    const cx = W / 2;
    const cy = H / 2;
    const r = Math.sqrt(cx * cx + cy * cy);
    const vg = g.createRadialGradient(cx, cy, r * 0.45, cx, cy, r);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(0.7, "rgba(0,0,0,0.28)");
    vg.addColorStop(1, "rgba(0,0,0,0.62)");
    g.fillStyle = vg;
    g.fillRect(0, 0, W, H);
    g.fillStyle = "rgba(0,0,0,0.11)";
    for (let y = 0; y < H; y += 3) g.fillRect(0, y, W, 1);
    this.overlay = c;
  }

  private respawnLine(i: number, w: number, h: number): void {
    this.lx[i] = Math.random() * w;
    this.ly[i] = Math.random() * h;
    this.ll[i] = 0.4 + Math.random() * 0.6;
  }

  draw(v: View, p: PlayerView, flash: number, flashColor: string, dt: number): void {
    const g = this.ctx;
    const th = this.theme;
    const W = v.cssW;
    const H = v.cssH;

    if (th && !p.respawning && p.speed > SPEED_MIN) this.drawSpeedLines(v, p, dt, th);

    // Getting close to the street while falling: red glow creeps up from the bottom.
    if (this.danger && !p.respawning && p.vy > 0) {
      const d = STREET_Y - p.y;
      const k = d < DANGER_DIST ? (1 - Math.max(0, d) / DANGER_DIST) * Math.min(1, p.vy / 900) : 0;
      if (k > 0.01) {
        g.globalAlpha = k;
        g.drawImage(this.danger, 0, H * 0.55, W, H * 0.45);
        g.globalAlpha = 1;
      }
    }

    if (flash > 0) {
      const additive = flash >= FLASH_ADDITIVE;
      if (additive) g.globalCompositeOperation = "lighter";
      g.globalAlpha = flash;
      g.fillStyle = flashColor;
      g.fillRect(0, 0, W, H);
      g.globalAlpha = 1;
      if (additive) g.globalCompositeOperation = "source-over";
    }

    if (this.overlay) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(this.overlay, 0, 0);
      v.screen(g);
    } else if (this.veil) {
      // 'low': no overlay to bake the fog veil into; a plain solid-color fill is the cheapest full-screen pass.
      g.globalAlpha = FOG_VEIL;
      g.fillStyle = this.veil;
      g.fillRect(0, 0, W, H);
      g.globalAlpha = 1;
    }
  }

  private drawSpeedLines(v: View, p: PlayerView, dt: number, th: Theme): void {
    const g = this.ctx;
    const k = Math.min(1, (p.speed - SPEED_MIN) / (SPEED_FULL - SPEED_MIN));
    const inv = 1 / (p.speed || 1);
    const ux = -p.vx * inv;
    const uy = -p.vy * inv;
    const W = v.cssW;
    const H = v.cssH;
    const move = p.speed * v.zoom * 1.8 * Math.min(dt, 0.05);
    const len = 30 + 90 * k;
    g.beginPath();
    for (let i = 0; i < SPEED_LINES; i++) {
      this.lx[i] += ux * move * this.ll[i];
      this.ly[i] += uy * move * this.ll[i];
      if (this.lx[i] < -len || this.lx[i] > W + len || this.ly[i] < -len || this.ly[i] > H + len) {
        // Re-enter from the side the player is heading toward.
        this.respawnLine(i, W, H);
        if (Math.abs(ux) > Math.abs(uy)) this.lx[i] = ux < 0 ? W + len * 0.5 : -len * 0.5;
        else this.ly[i] = uy < 0 ? H + len * 0.5 : -len * 0.5;
      }
      // Keep the middle clear so lines never cover the player.
      const cx = this.lx[i] - W / 2;
      const cy = this.ly[i] - H / 2;
      if (cx * cx + cy * cy < H * H * 0.09) continue;
      const l = len * this.ll[i];
      g.moveTo(this.lx[i], this.ly[i]);
      g.lineTo(this.lx[i] + ux * l, this.ly[i] + uy * l);
    }
    g.globalCompositeOperation = "lighter";
    g.strokeStyle = th.primaryHot;
    g.globalAlpha = 0.22 * k;
    g.lineWidth = 1.2;
    g.stroke();
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  destroy(): void {
    releaseCanvas(this.overlay);
    releaseCanvas(this.danger);
    this.overlay = null;
    this.danger = null;
  }
}
