/**
 * The 3D camera: a view camera with a shift lens.
 *
 * World space is the game's: x right, y DOWN, z TOWARDS the viewer, play plane
 * at z = 0. The projection is built so that z = 0 maps to exactly the pixels
 * the 2D view (`View.world`) puts it on, whatever the eye does: collision
 * geometry drawn at z = 0 is always where the simulation has it, and every 2D
 * layer (rope, particles, reticle) lines up with the 3D scene.
 *
 * The eye sits `dist` in front of the play plane and `lift` above the picture
 * centre, so roofs show their top faces and streets recede to a horizon above
 * the middle of the screen while verticals stay vertical.
 *
 *   project(p): d = dist - p.z
 *     clip.x = sx * (dist * x - eyeX * z) + ox * d      (x, y relative to the camera centre)
 *     clip.y = sy * (dist * y - eyeY * z) + oy * d
 *     clip.z = A * d + B,  clip.w = d
 */
import type { View } from "../view";

/** Eye distance as a multiple of the visible height, and its limits (world units). */
const DIST_K = 1.12;
const DIST_MIN = 620;
const DIST_MAX = 1250;
/** Eye height above the picture centre as a fraction of the visible height. */
const LIFT_K = 0.27;
export const NEAR = 40;
export const FAR = 16000;

export class Camera3 {
  /** Camera centre (play plane, world units). */
  cx = 0;
  cy = 0;
  /** Eye relative to the centre. */
  eyeX = 0;
  eyeY = -200;
  dist = 900;
  /** Clip scale and offset of the play plane (relative coordinates). */
  sx = 1;
  sy = -1;
  ox = 0;
  oy = 0;
  readonly a = (FAR + NEAR) / (FAR - NEAR);
  readonly b = (-2 * FAR * NEAR) / (FAR - NEAR);
  /** Visible half extents of the play plane (world units, shake included). */
  halfW = 1;
  halfH = 1;

  update(view: View, swayX = 0, swayY = 0): void {
    const w = view.world;
    this.cx = view.camX;
    this.cy = view.camY;
    this.sx = w[0];
    this.sy = w[1];
    this.ox = w[0] * this.cx + w[2];
    this.oy = w[1] * this.cy + w[3];
    const h = view.cssH / view.zoom;
    this.dist = Math.min(DIST_MAX, Math.max(DIST_MIN, h * DIST_K));
    this.eyeX = swayX;
    this.eyeY = -h * LIFT_K + swayY;
    this.halfW = (view.x1 - view.x0) * 0.5;
    this.halfH = (view.y1 - view.y0) * 0.5;
  }

  /** World x range visible at depth `z` (z <= 0 is behind the play plane), grown by `margin`. */
  minX(z: number, margin = 0): number {
    const k = (this.dist - z) / this.dist;
    return this.cx + this.eyeX + (-this.halfW - this.eyeX) * k - margin;
  }

  maxX(z: number, margin = 0): number {
    const k = (this.dist - z) / this.dist;
    return this.cx + this.eyeX + (this.halfW - this.eyeX) * k + margin;
  }

  /** World y range visible at depth `z`. */
  minY(z: number): number {
    const k = (this.dist - z) / this.dist;
    return this.cy + this.eyeY + (-this.halfH - this.eyeY) * k;
  }

  maxY(z: number): number {
    const k = (this.dist - z) / this.dist;
    return this.cy + this.eyeY + (this.halfH - this.eyeY) * k;
  }

  /** World position -> play-plane world position with the same screen point (for 2D glows on 3D things). */
  planeX(x: number, z: number): number {
    const e = this.cx + this.eyeX;
    return e + ((x - e) * this.dist) / (this.dist - z);
  }

  planeY(y: number, z: number): number {
    const e = this.cy + this.eyeY;
    return e + ((y - e) * this.dist) / (this.dist - z);
  }

  /** Size on the play plane of one unit at depth z. */
  planeScale(z: number): number {
    return this.dist / (this.dist - z);
  }
}
