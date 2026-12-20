/**
 * Camera and viewport maths for the WebGL renderer.
 *
 * Spaces:
 *   world   play-plane units, y down. screenCss = (world - camera) * zoom + centre + shake.
 *   screen  CSS px, origin top-left, y down.
 *   plane   a parallax plane: its own units that scroll at a fraction of the
 *           camera's motion (see `plane`).
 *   clip    GL clip space (-1..1, y up).
 *
 * A "view transform" is a Float32Array(4) [sx, sy, ox, oy] meaning
 * `clip = p * (sx, sy) + (ox, oy)`: a 2D affine matrix without rotation. Feed
 * it to `batch.setView`, or to a `uniform vec4` + `toClip()` (chunk `view`) in
 * a custom shader. `world` and `screen` are refreshed by the renderer every
 * frame; the play-plane one is also in the `Frame` uniform block as `uWorld`.
 */
import type { Camera } from "../../types";

const MIN_ZOOM = 0.02;

export class View {
  /** Canvas size in CSS px. */
  cssW = 1;
  cssH = 1;
  /** Render target size in device px. */
  pixelW = 1;
  pixelH = 1;
  /** Device px per CSS px actually rendered (after caps and resolution scale). */
  dpr = 1;
  camX = 0;
  camY = 0;
  /** CSS px per world unit. */
  zoom = 1;
  shakeX = 0;
  shakeY = 0;
  /** Visible play-plane rectangle in world units (grown to cover the shake). */
  x0 = 0;
  y0 = 0;
  x1 = 1;
  y1 = 1;
  /** World (play plane) -> clip. */
  readonly world = new Float32Array(4);
  /** CSS px -> clip. */
  readonly screen = new Float32Array([2, -2, -1, 1]);

  setSize(cssW: number, cssH: number, pixelW: number, pixelH: number): void {
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    this.pixelW = Math.max(1, pixelW);
    this.pixelH = Math.max(1, pixelH);
    this.dpr = this.pixelW / this.cssW;
    this.screen[0] = 2 / this.cssW;
    this.screen[1] = -2 / this.cssH;
    this.screen[2] = -1;
    this.screen[3] = 1;
    this.refresh();
  }

  setCamera(c: Camera): void {
    this.camX = Number.isFinite(c.x) ? c.x : 0;
    this.camY = Number.isFinite(c.y) ? c.y : 0;
    this.zoom = c.zoom > MIN_ZOOM ? c.zoom : MIN_ZOOM;
    this.shakeX = c.shakeX || 0;
    this.shakeY = c.shakeY || 0;
    this.refresh();
  }

  private refresh(): void {
    const z = this.zoom;
    const hw = (this.cssW * 0.5 + Math.abs(this.shakeX)) / z;
    const hh = (this.cssH * 0.5 + Math.abs(this.shakeY)) / z;
    this.x0 = this.camX - hw;
    this.x1 = this.camX + hw;
    this.y0 = this.camY - hh;
    this.y1 = this.camY + hh;
    this.plane(this.world, 1);
  }

  /**
   * View transform of a parallax plane into `out` (returned).
   *
   * The plane follows `ref + (camera - ref) * factor`: factor 1 is the play
   * plane, 0 never scrolls, 0.3 is a distant skyline, above 1 is foreground.
   * `ref` is the camera position at which plane units coincide with world
   * units (e.g. the street line for a horizon that should sit on it), and
   * `scale` magnifies the plane about the screen centre. One plane unit is
   * `zoom * scale` CSS px, so planes still zoom with the camera.
   */
  plane(out: Float32Array, fx: number, fy = fx, refX = 0, refY = 0, scale = 1): Float32Array {
    const z = this.zoom * scale;
    const ex = refX + (this.camX - refX) * fx;
    const ey = refY + (this.camY - refY) * fy;
    const kx = 2 / this.cssW;
    const ky = 2 / this.cssH;
    out[0] = z * kx;
    out[1] = -z * ky;
    out[2] = (this.cssW * 0.5 + this.shakeX * fx - ex * z) * kx - 1;
    out[3] = 1 - (this.cssH * 0.5 + this.shakeY * fy - ey * z) * ky;
    return out;
  }

  /** Visible rectangle [x0, y0, x1, y1] of a parallax plane in its own units (same arguments as `plane`). */
  planeRect(out: Float32Array, fx: number, fy = fx, refX = 0, refY = 0, scale = 1): Float32Array {
    const z = this.zoom * scale;
    const ex = refX + (this.camX - refX) * fx;
    const ey = refY + (this.camY - refY) * fy;
    const hw = (this.cssW * 0.5 + Math.abs(this.shakeX * fx)) / z;
    const hh = (this.cssH * 0.5 + Math.abs(this.shakeY * fy)) / z;
    out[0] = ex - hw;
    out[1] = ey - hh;
    out[2] = ex + hw;
    out[3] = ey + hh;
    return out;
  }

  /** World x -> CSS px. */
  sx(wx: number): number {
    return (wx - this.camX) * this.zoom + this.cssW * 0.5 + this.shakeX;
  }

  /** World y -> CSS px. */
  sy(wy: number): number {
    return (wy - this.camY) * this.zoom + this.cssH * 0.5 + this.shakeY;
  }

  /** CSS px -> world x. */
  wx(sx: number): number {
    return (sx - this.cssW * 0.5 - this.shakeX) / this.zoom + this.camX;
  }

  /** CSS px -> world y. */
  wy(sy: number): number {
    return (sy - this.cssH * 0.5 - this.shakeY) / this.zoom + this.camY;
  }

  /** World units spanning `n` CSS px (line widths that should not scale with zoom). */
  px(n: number): number {
    return n / this.zoom;
  }

  /** Device px per world unit. */
  get density(): number {
    return this.zoom * this.dpr;
  }

  /** Does the world rectangle (x, y, w, h), grown by `margin`, touch the view? */
  overlaps(x: number, y: number, w: number, h: number, margin = 0): boolean {
    return x + w >= this.x0 - margin && x <= this.x1 + margin && y + h >= this.y0 - margin && y <= this.y1 + margin;
  }

  /** Is the world point within `margin` of the view? (Use the object's radius or glow size as the margin.) */
  near(x: number, y: number, margin: number): boolean {
    return x >= this.x0 - margin && x <= this.x1 + margin && y >= this.y0 - margin && y <= this.y1 + margin;
  }
}
