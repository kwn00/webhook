/** Smooth follow camera with look-ahead, speed zoom and screen shake. Client-only, cosmetic. */
import { STREET_Y } from "@/game/constants";
import type { Camera } from "./types";

export class CameraRig {
  readonly cam: Camera = { x: 0, y: 900, zoom: 1, shakeX: 0, shakeY: 0 };
  private w = 1;
  private h = 1;
  private shake = 0;
  private zoomTarget = 1;

  resize(cssW: number, cssH: number): void {
    const before = this.baseZoom();
    this.w = Math.max(1, isFinite(cssW) ? cssW : 1);
    this.h = Math.max(1, isFinite(cssH) ? cssH : 1);
    // Apply the new base zoom at once (keeping the current speed zoom-out), instead of easing
    // in from the old size: rotating a phone or a canvas laid out after construction (0x0 at
    // first) would otherwise start minutes-long zoom animations from a degenerate scale.
    const k = this.baseZoom() / before;
    if (isFinite(k) && k > 0) {
      this.cam.zoom *= k;
      this.zoomTarget *= k;
    }
  }

  get width(): number {
    return this.w;
  }

  get height(): number {
    return this.h;
  }

  /**
   * Base zoom. Landscape: ~780 world units tall, at least ~1240 wide (the hook range is 640).
   * Portrait: trade height for width so the player stays readable.
   */
  private baseZoom(): number {
    if (this.h > this.w * 1.1) return Math.min(this.h / 1500, this.w / 950);
    return Math.min(this.h / 780, this.w / 1240);
  }

  /** Jump straight to a target (level load / restart). */
  snap(x: number, y: number): void {
    this.cam.zoom = this.zoomTarget = this.baseZoom();
    const t = this.target(x, y, 0, 0);
    this.cam.x = t.x;
    this.cam.y = t.y;
    this.shake = 0;
  }

  private target(px: number, py: number, vx: number, vy: number): { x: number; y: number } {
    const z = this.cam.zoom;
    const viewW = this.w / z;
    const viewH = this.h / z;
    const lead = Math.max(-260, Math.min(420, vx * 0.32));
    let x = px + viewW * 0.12 + lead;
    let y = py + Math.max(-200, Math.min(240, vy * 0.18)) - viewH * 0.06;
    // Keep the street (death line) from rising above ~78% of the screen height.
    const maxY = STREET_Y + 120 - viewH * 0.5;
    if (y > maxY) y = maxY;
    if (!isFinite(x)) x = px;
    if (!isFinite(y)) y = py;
    return { x, y };
  }

  /** Follow a target. `dt` in seconds. */
  follow(px: number, py: number, vx: number, vy: number, dt: number): void {
    // Never let a bad sample poison the camera (NaN sticks forever through the smoothing).
    if (!isFinite(px) || !isFinite(py)) return;
    if (!isFinite(vx)) vx = 0;
    if (!isFinite(vy)) vy = 0;
    const speed = Math.sqrt(vx * vx + vy * vy);
    const k = Math.min(1, speed / 2200);
    this.zoomTarget = this.baseZoom() * (1 - 0.16 * k);
    this.cam.zoom += (this.zoomTarget - this.cam.zoom) * (1 - Math.exp(-dt * 2.5));
    const t = this.target(px, py, vx, vy);
    const ax = 1 - Math.exp(-dt * 5.5);
    const ay = 1 - Math.exp(-dt * 4.5);
    this.cam.x += (t.x - this.cam.x) * ax;
    this.cam.y += (t.y - this.cam.y) * ay;
    this.updateShake(dt);
  }

  /** Slow attract-mode pan used behind the title screen. */
  drift(origin: { x: number; y: number }, t: number, dt: number): void {
    this.cam.zoom += (this.baseZoom() * 0.9 - this.cam.zoom) * (1 - Math.exp(-dt * 1.5));
    const tx = origin.x + 1400 + Math.sin(t * 0.06) * 1300;
    const ty = origin.y - 140 + Math.sin(t * 0.11) * 60;
    const a = 1 - Math.exp(-dt * 0.8);
    this.cam.x += (tx - this.cam.x) * a;
    this.cam.y += (ty - this.cam.y) * a;
    this.updateShake(dt);
  }

  addShake(amount: number): void {
    this.shake = Math.min(18, this.shake + amount);
  }

  private updateShake(dt: number): void {
    if (this.shake < 0.05) {
      this.shake = 0;
      this.cam.shakeX = 0;
      this.cam.shakeY = 0;
      return;
    }
    this.cam.shakeX = (Math.random() * 2 - 1) * this.shake;
    this.cam.shakeY = (Math.random() * 2 - 1) * this.shake;
    this.shake *= Math.exp(-dt * 9);
  }

  screenToWorld(sx: number, sy: number): { x: number; y: number } {
    const c = this.cam;
    return {
      x: (sx - this.w / 2 - c.shakeX) / c.zoom + c.x,
      y: (sy - this.h / 2 - c.shakeY) / c.zoom + c.y,
    };
  }

  worldToScreen(wx: number, wy: number): { x: number; y: number } {
    const c = this.cam;
    return {
      x: (wx - c.x) * c.zoom + this.w / 2 + c.shakeX,
      y: (wy - c.y) * c.zoom + this.h / 2 + c.shakeY,
    };
  }
}
