/**
 * Weather: screen-space rain/snow with depth-based parallax against camera
 * motion, and a drifting foreground fog band (the distant fog is baked into the
 * skyline tiles by Backdrop). Particles are transient (Math.random ok).
 */
import { STREET_Y } from "@/game/constants";
import type { Weather as WeatherKind } from "@/game/level";
import type { Quality } from "../types";
import { context2d, makeCanvas, releaseCanvas } from "./canvas";
import { type Theme, mix, rgba } from "./theme";
import type { View } from "./view";

const MAX_DROPS = 260;
/** Depth split: particles with z below this are drawn behind the playfield. */
const BACK_Z = 0.62;
const RAIN_SPEED = 1500;
const RAIN_WIND = -0.22;
/** Fog band tile width relative to the screen width. */
const FOG_SPAN = 1.15;
/** Foreground fog: parallax factor, world y of its center and drift (CSS px / s). */
const FOG_F = 1.25;
const FOG_WY = STREET_Y - 140;
const FOG_DRIFT = 14;
/** Re-paint the fog band when the zoom drifts this far from the one it was painted for. */
const FOG_REZOOM = 1.2;

export class Weather {
  private kind: WeatherKind = "clear";
  private count = 0;
  private x = new Float32Array(MAX_DROPS);
  private y = new Float32Array(MAX_DROPS);
  private z = new Float32Array(MAX_DROPS);
  private ph = new Float32Array(MAX_DROPS);
  private lastCamX = NaN;
  private lastCamY = NaN;
  private lastZoom = 1;
  private color = "#ffffff";
  /** Pre-rendered, horizontally tiling fog band (two staggered rows of banks), device px. */
  private band: HTMLCanvasElement | null = null;
  private bandZoom = 0;
  private bandDpr = 0;
  private bandCssW = 0;
  /** Height of one row of banks in CSS px (the band is 1.45 rows tall). */
  private bandRow = 0;
  private fogTint = "#000000";
  private cssW = 1;
  private cssH = 1;
  private quality: Quality = "high";

  constructor(private readonly ctx: CanvasRenderingContext2D) {}

  setLevel(kind: WeatherKind, theme: Theme): void {
    this.kind = kind;
    this.color = kind === "snow" ? "#f4f7ff" : mix(theme.haze, "#ffffff", 0.65);
    this.fogTint = theme.fog;
    this.rebuild();
  }

  setQuality(q: Quality): void {
    this.quality = q;
    this.rebuild();
  }

  resize(cssW: number, cssH: number): void {
    this.cssW = cssW;
    this.cssH = cssH;
    this.rebuild();
  }

  private rebuild(): void {
    const k = this.kind;
    const high = this.quality === "high";
    this.count = k === "rain" ? (high ? 260 : 110) : k === "snow" ? (high ? 200 : 90) : 0;
    const area = Math.min(1.6, (this.cssW * this.cssH) / (1280 * 720));
    this.count = Math.min(MAX_DROPS, Math.round(this.count * Math.max(0.45, area)));
    for (let i = 0; i < this.count; i++) {
      this.x[i] = Math.random() * this.cssW;
      this.y[i] = Math.random() * this.cssH;
      this.z[i] = 0.25 + Math.random() * 0.75;
      this.ph[i] = Math.random() * 6.283;
    }
    releaseCanvas(this.band);
    this.band = null;
    this.lastCamX = NaN;
  }

  /** Advance + draw the far half (call before the playfield). */
  drawBack(v: View, t: number, dt: number): void {
    this.step(v, dt, t);
    this.drawParticles(true, t);
  }

  /** Draw the near half (call after the playfield). */
  drawFront(v: View, t: number): void {
    if (this.kind === "fog") {
      this.drawFogBand(v, t);
      const g = this.ctx;
      g.globalAlpha = 0.1;
      g.fillStyle = this.fogTint;
      g.fillRect(0, 0, v.cssW, v.cssH);
      g.globalAlpha = 1;
    }
    this.drawParticles(false, t);
  }

  private step(v: View, dt: number, t: number): void {
    const d = dt > 0.1 ? 0.1 : dt;
    let dx = 0;
    let dy = 0;
    if (this.lastCamX === this.lastCamX) {
      dx = (v.camX - this.lastCamX) * v.zoom;
      dy = (v.camY - this.lastCamY) * v.zoom;
      if (Math.abs(dx) > v.cssW || Math.abs(dy) > v.cssH || Math.abs(v.zoom - this.lastZoom) > 0.2) dx = dy = 0;
    }
    this.lastCamX = v.camX;
    this.lastCamY = v.camY;
    this.lastZoom = v.zoom;
    const W = v.cssW;
    const H = v.cssH;
    const rain = this.kind === "rain";
    for (let i = 0; i < this.count; i++) {
      const z = this.z[i];
      if (rain) {
        this.x[i] += RAIN_SPEED * RAIN_WIND * z * d - dx * z;
        this.y[i] += RAIN_SPEED * z * d - dy * z;
      } else {
        this.x[i] += (Math.sin(t * 1.1 + this.ph[i]) * 30 - 20) * z * d - dx * z;
        this.y[i] += (50 + 90 * z) * d - dy * z;
      }
      if (this.y[i] > H + 40) {
        this.y[i] -= H + 80;
        this.x[i] = Math.random() * W;
      } else if (this.y[i] < -40) {
        this.y[i] += H + 80;
      }
      if (this.x[i] < -40) this.x[i] += W + 80;
      else if (this.x[i] > W + 40) this.x[i] -= W + 80;
    }
  }

  private drawParticles(back: boolean, t: number): void {
    if (this.count === 0) return;
    const g = this.ctx;
    const rain = this.kind === "rain";
    g.beginPath();
    for (let i = 0; i < this.count; i++) {
      const z = this.z[i];
      if (z < BACK_Z !== back) continue;
      if (rain) {
        const len = 30 * z;
        g.moveTo(this.x[i], this.y[i]);
        g.lineTo(this.x[i] - RAIN_WIND * len, this.y[i] - len);
      } else {
        const s = 1 + z * 2.6 + 0.4 * Math.sin(t * 3 + this.ph[i]);
        g.rect(this.x[i] - s / 2, this.y[i] - s / 2, s, s);
      }
    }
    if (rain) {
      g.strokeStyle = this.color;
      g.globalAlpha = back ? 0.22 : 0.4;
      g.lineWidth = back ? 1 : 1.5;
      g.stroke();
    } else {
      g.fillStyle = this.color;
      g.globalAlpha = back ? 0.45 : 0.8;
      g.fill();
    }
    g.globalAlpha = 1;
  }

  /** Soft banks rolling past in front of the playfield, blitted 1:1 at whole device px. */
  private drawFogBand(v: View, t: number): void {
    const z = v.zoom;
    if (!this.band || this.bandDpr !== v.dpr || this.bandCssW !== v.cssW || z > this.bandZoom * FOG_REZOOM || z < this.bandZoom / FOG_REZOOM) {
      this.paintBand(v);
    }
    const band = this.band as HTMLCanvasElement;
    const g = this.ctx;
    const dpr = v.dpr;
    const tw = band.width;
    const step = tw / dpr;
    const cy = v.cssH * 0.5 + (FOG_WY - v.camY) * z * FOG_F;
    // The first row of banks is centered on the band's world height.
    const top = Math.round((cy - this.bandRow * 0.5) * dpr);
    const H = Math.round(v.cssH * dpr);
    if (top >= H || top + band.height <= 0) return;
    let off = (t * FOG_DRIFT * FOG_F - v.camX * FOG_F * z) % step;
    if (off > 0) off -= step;
    const W = Math.round(v.cssW * dpr);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = this.quality === "high" ? 0.34 : 0.24;
    for (let x = Math.round(off * dpr); x < W; x += tw) g.drawImage(band, x, top);
    g.globalAlpha = 1;
    v.screen(g);
  }

  /** Two staggered rows of soft elliptical banks, one screen (+15%) wide, tiling horizontally. */
  private paintBand(v: View): void {
    const dpr = v.dpr;
    const bh = Math.max(140, 520 * v.zoom);
    const w = Math.max(1, Math.round(v.cssW * FOG_SPAN * dpr));
    const rowH = bh * dpr;
    const h = Math.ceil(rowH * 1.45);
    const c = this.band ?? makeCanvas(w, h);
    c.width = w;
    c.height = h;
    const g = context2d(c);
    const grad = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0, rgba(this.fogTint, 0.85));
    grad.addColorStop(0.5, rgba(this.fogTint, 0.45));
    grad.addColorStop(1, rgba(this.fogTint, 0));
    g.fillStyle = grad;
    const bank = (cx: number, cy: number) => {
      g.setTransform(w / 2, 0, 0, rowH / 2, cx, cy);
      g.beginPath();
      g.arc(0, 0, 1, 0, Math.PI * 2);
      g.fill();
    };
    bank(w / 2, rowH / 2);
    bank(0, rowH * 0.95);
    bank(w, rowH * 0.95);
    this.band = c;
    this.bandZoom = v.zoom;
    this.bandDpr = dpr;
    this.bandCssW = v.cssW;
    this.bandRow = bh;
  }

  destroy(): void {
    releaseCanvas(this.band);
    this.band = null;
  }
}
