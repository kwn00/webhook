/**
 * Weather (stub): screen-space rain streaks or snow flakes that drift against
 * the camera by depth, and a fog veil with a thicker band over the street.
 *
 * Shows: drawing in CSS px inside a scene pass (`batch.setView(view.screen)`),
 * quality-scaled counts, and resize handling. Transient, so Math.random is fine.
 */
import { STREET_Y } from "@/game/constants";
import type { Level, Weather as WeatherKind } from "@/game/level";
import type { Quality } from "../../../types";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import { type GLTheme, mixHex } from "../theme";

const MAX_DROPS = 260;
const RAIN_SPEED = 1500;
const RAIN_WIND = -0.22;
const FOG_VEIL = 0.1;
const FOG_BAND_H = 520;

export class Weather implements Layer {
  private kind: WeatherKind = "clear";
  private quality: Quality = "high";
  private cssW = 1;
  private cssH = 1;
  private count = 0;
  private color = 0xffffff;
  private readonly x = new Float32Array(MAX_DROPS);
  private readonly y = new Float32Array(MAX_DROPS);
  /** Depth 0.25 (far, slow, faint) .. 1 (near). */
  private readonly z = new Float32Array(MAX_DROPS);
  private readonly phase = new Float32Array(MAX_DROPS);
  private lastCamX = NaN;
  private lastCamY = NaN;

  init(rc: RenderCtx): void {
    this.resize(rc);
  }

  setLevel(level: Level, theme: GLTheme): void {
    this.kind = level.weather;
    this.color = level.weather === "snow" ? 0xf4f7ff : mixHex(theme.haze.hex, 0xffffff, 0.65);
    this.reseed();
  }

  setQuality(q: Quality): void {
    this.quality = q;
    this.reseed();
  }

  resize(rc: RenderCtx): void {
    // Resolution-scale steps also land here: only a new CSS size needs new drops.
    if (rc.sizes.cssW === this.cssW && rc.sizes.cssH === this.cssH) return;
    this.cssW = rc.sizes.cssW;
    this.cssH = rc.sizes.cssH;
    this.reseed();
  }

  private reseed(): void {
    const high = this.quality === "high";
    const base = this.kind === "rain" ? (high ? 260 : 110) : this.kind === "snow" ? (high ? 200 : 90) : 0;
    const area = Math.min(1.6, (this.cssW * this.cssH) / (1280 * 720));
    this.count = Math.min(MAX_DROPS, Math.round(base * Math.max(0.45, area)));
    for (let i = 0; i < this.count; i++) {
      this.x[i] = Math.random() * this.cssW;
      this.y[i] = Math.random() * this.cssH;
      this.z[i] = 0.25 + Math.random() * 0.75;
      this.phase[i] = Math.random() * 6.283;
    }
    this.lastCamX = NaN;
  }

  update(f: FrameCtx): void {
    const v = f.view;
    const d = f.dt;
    // Camera motion in CSS px since the last frame; a jump (respawn, restart) moves nothing.
    let dx = 0;
    let dy = 0;
    if (this.lastCamX === this.lastCamX) {
      dx = (v.camX - this.lastCamX) * v.zoom;
      dy = (v.camY - this.lastCamY) * v.zoom;
      if (Math.abs(dx) > v.cssW || Math.abs(dy) > v.cssH) dx = dy = 0;
    }
    this.lastCamX = v.camX;
    this.lastCamY = v.camY;
    const W = this.cssW;
    const H = this.cssH;
    const rain = this.kind === "rain";
    for (let i = 0; i < this.count; i++) {
      const z = this.z[i];
      if (rain) {
        this.x[i] += RAIN_SPEED * RAIN_WIND * z * d - dx * z;
        this.y[i] += RAIN_SPEED * z * d - dy * z;
      } else {
        this.x[i] += (Math.sin(f.t * 1.1 + this.phase[i]) * 30 - 20) * z * d - dx * z;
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

  draw(f: FrameCtx, pass: Pass): void {
    if (pass !== Pass.FRONT) return;
    const b = f.batch;
    const v = f.view;
    if (this.kind === "fog") {
      const fog = f.theme.fog.hex;
      // A soft bank hanging over the street, then the whole picture sinks a little into the fog.
      b.mode(1, 0, 0);
      b.glowEllipse(v.camX, STREET_Y - 140, (v.x1 - v.x0) * 0.9, FOG_BAND_H * 0.5, fog, 0.34, 1.2);
      b.setView(v.screen);
      b.rect(0, 0, v.cssW, v.cssH, fog, FOG_VEIL);
      return;
    }
    if (this.count === 0) return;
    b.setView(v.screen);
    const rain = this.kind === "rain";
    b.mode(1, rain ? 1 : 0, 0);
    for (let i = 0; i < this.count; i++) {
      const z = this.z[i];
      if (rain) {
        const len = 30 * z;
        b.line(this.x[i], this.y[i], this.x[i] - RAIN_WIND * len, this.y[i] - len, 0.8 + z * 0.7, this.color, 0.12 + 0.3 * z);
      } else {
        b.circle(this.x[i], this.y[i], 0.6 + z * 1.4 + 0.2 * Math.sin(f.t * 3 + this.phase[i]), this.color, 0.35 + 0.5 * z, 1);
      }
    }
  }

  dispose(): void {
    this.count = 0;
  }
}
