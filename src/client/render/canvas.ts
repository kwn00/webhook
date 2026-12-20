/**
 * Offscreen canvas helpers shared by the render layers.
 *
 * Fill-rate notes (measured in Chrome's software canvas, which iOS-class CPU
 * rasterizers resemble): the cheap per-pixel operations are an integer-aligned
 * 1:1 blit at globalAlpha 1, an opaque solid fill, and a 1px-wide vertical
 * strip stretched over a rectangle (each row becomes a solid span). Gradient
 * shaders, filtered (scaled or sub-pixel) image draws, globalAlpha < 1 on
 * images and 'lighter' compositing each cost several times more per pixel,
 * so large areas avoid them.
 */
import { rgba } from "./theme";

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

/**
 * 2D context of an offscreen canvas. `opaque` (only honored by the first call
 * for a canvas) lets the browser treat it as opaque: blitting it then needs no
 * blending.
 */
export function context2d(c: HTMLCanvasElement, opaque = false): CanvasRenderingContext2D {
  const ctx = opaque ? c.getContext("2d", { alpha: false }) : c.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  return ctx;
}

/**
 * Scale the alpha of everything already painted on `g`'s canvas by `a`
 * (bakes a constant globalAlpha into a sprite: drawing a canvas with
 * globalAlpha < 1 is several times slower than a plain blit in software
 * canvas backends).
 */
export function fadeCanvas(g: CanvasRenderingContext2D, a: number): void {
  if (a >= 1) return;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = "destination-in";
  g.fillStyle = `rgba(0,0,0,${Math.max(0, a)})`;
  g.fillRect(0, 0, g.canvas.width, g.canvas.height);
  g.restore();
}

/**
 * 1 x n vertical gradient. Stretched over a rectangle with drawImage it is far
 * cheaper per pixel than filling the rectangle with a CanvasGradient.
 */
export function vstrip(n: number, stops: readonly (readonly [number, string])[]): HTMLCanvasElement {
  const c = makeCanvas(1, n);
  const g = context2d(c);
  const grad = g.createLinearGradient(0, 0, 0, n);
  for (const [o, col] of stops) grad.addColorStop(o, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, 1, n);
  return c;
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
