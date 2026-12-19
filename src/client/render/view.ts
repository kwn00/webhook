/**
 * Viewport + camera transform. screen = (world - cam) * zoom + center + shake,
 * all in CSS px; the backing store is CSS px * dpr.
 */
import type { Camera } from "../types";

export class View {
  cssW = 1;
  cssH = 1;
  dpr = 1;
  camX = 0;
  camY = 0;
  zoom = 1;
  shakeX = 0;
  shakeY = 0;
  /** Visible world rectangle (includes shake). */
  x0 = 0;
  y0 = 0;
  x1 = 0;
  y1 = 0;
  /** Screen position (CSS px) of the world origin. */
  ox = 0;
  oy = 0;

  setSize(cssW: number, cssH: number, dpr: number): void {
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    this.dpr = dpr > 0 ? dpr : 1;
  }

  setCamera(c: Camera): void {
    const z = c.zoom > 0.02 ? c.zoom : 0.02;
    this.camX = c.x;
    this.camY = c.y;
    this.zoom = z;
    this.shakeX = c.shakeX || 0;
    this.shakeY = c.shakeY || 0;
    this.ox = this.cssW * 0.5 + this.shakeX - c.x * z;
    this.oy = this.cssH * 0.5 + this.shakeY - c.y * z;
    const hw = (this.cssW * 0.5 + Math.abs(this.shakeX)) / z;
    const hh = (this.cssH * 0.5 + Math.abs(this.shakeY)) / z;
    this.x0 = c.x - hw;
    this.x1 = c.x + hw;
    this.y0 = c.y - hh;
    this.y1 = c.y + hh;
  }

  /** Draw in world units from here on. */
  world(ctx: CanvasRenderingContext2D): void {
    const d = this.dpr;
    const k = d * this.zoom;
    ctx.setTransform(k, 0, 0, k, d * this.ox, d * this.oy);
  }

  /** Draw in CSS px from here on. */
  screen(ctx: CanvasRenderingContext2D): void {
    const d = this.dpr;
    ctx.setTransform(d, 0, 0, d, 0, 0);
  }

  sx(wx: number): number {
    return wx * this.zoom + this.ox;
  }

  sy(wy: number): number {
    return wy * this.zoom + this.oy;
  }

  /** World units spanning `n` CSS px. */
  px(n: number): number {
    return n / this.zoom;
  }

  /** Device px per world unit. */
  get density(): number {
    return this.zoom * this.dpr;
  }

  overlaps(x: number, y: number, w: number, h: number, margin = 0): boolean {
    return x + w >= this.x0 - margin && x <= this.x1 + margin && y + h >= this.y0 - margin && y <= this.y1 + margin;
  }
}
