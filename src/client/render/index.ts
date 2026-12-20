/**
 * Renderer entry point. The game talks to a `GameRenderer`; `createRenderer`
 * picks the implementation for a canvas:
 *
 *   - "webgl":    WebGL2 renderer (./gl) — HDR bloom, lighting, GPU particles.
 *   - "canvas2d": Canvas 2D renderer (./canvas2d) — compatibility fallback.
 *
 * A canvas is locked to the first context type requested on it, so the choice
 * is made before any context is created.
 */
import type { Level } from "@/game/level";
import type { FxEvent, Quality, RenderFrame } from "../types";
import { Canvas2DRenderer } from "./canvas2d";

export type RendererKind = "webgl" | "canvas2d";

export interface GameRenderer {
  readonly kind: RendererKind;
  setLevel(level: Level): void;
  setQuality(q: Quality): void;
  /** CSS size of the canvas and the device pixel ratio to render at (the renderer applies its own caps). */
  resize(cssW: number, cssH: number, dpr: number): void;
  /** Dynamic resolution (0.5..1) on top of `resize`; driven by the frame-time governor. */
  setResolutionScale(scale: number): void;
  readonly resolutionScale: number;
  /** Backing store size in device px. */
  readonly pixelSize: { width: number; height: number };
  /** Cosmetic sim event (particles, flashes, animation triggers). */
  fx(ev: FxEvent): void;
  render(frame: RenderFrame): void;
  destroy(): void;
}

export interface RendererOptions {
  /** "auto" (default) uses WebGL2 when it works; "canvas2d" forces the fallback. */
  prefer?: "auto" | RendererKind;
}

export function createRenderer(canvas: HTMLCanvasElement, _opts: RendererOptions = {}): GameRenderer {
  return new Canvas2DRenderer(canvas);
}

export { Canvas2DRenderer };
