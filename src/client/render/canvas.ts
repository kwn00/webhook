/** Offscreen canvas helpers shared by the render layers. */
import { rgba } from "./theme";

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

export function context2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  return ctx;
}

/** Drop the backing store right away instead of waiting for GC (matters on iOS). */
export function releaseCanvas(c: HTMLCanvasElement | null): void {
  if (!c) return;
  c.width = 0;
  c.height = 0;
}

/**
 * Soft radial glow: solid `color` core fading to transparent. Drawn with
 * 'lighter' compositing it stands in for shadowBlur.
 */
export function glowSprite(color: string, size = 64, core = 0.12): HTMLCanvasElement {
  const c = makeCanvas(size, size);
  const g = context2d(c);
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, color);
  grad.addColorStop(core, color);
  grad.addColorStop(0.45, rgba(color, 0.28));
  grad.addColorStop(1, rgba(color, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/**
 * Cache resolution ladder: needed device px per world unit quantized to
 * half-octaves so small zoom changes don't trigger re-renders.
 */
export function quantizeScale(needed: number, min: number, max: number): number {
  const q = Math.pow(2, Math.round(Math.log2(Math.max(1e-3, needed)) * 2) / 2);
  return q < min ? min : q > max ? max : q;
}

/** True when a cache rendered at `have` is too blurry or wastefully sharp for `needed`. */
export function scaleStale(have: number, needed: number, min: number, max: number): boolean {
  const want = quantizeScale(needed, min, max);
  return want > have * 1.3 || want < have * 0.6;
}
