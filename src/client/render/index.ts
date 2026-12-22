/**
 * Renderer entry point. The game talks to a `GameRenderer`; `createRenderer`
 * picks the implementation for a canvas:
 *
 *   - "webgl":    WebGL2 renderer (./gl) — HDR bloom, lighting, GPU particles.
 *   - "canvas2d": Canvas 2D renderer (./canvas2d) — compatibility fallback.
 *
 * A canvas is locked to the first context type requested on it, so the choice
 * is made on a throwaway canvas before the real one is touched.
 *
 * Failure modes the caller handles:
 *   - `createRenderer` throws `RendererInitError`. When `canvasTainted` is
 *     true the canvas already holds a WebGL context: replace the element with
 *     a fresh <canvas> and call `createRenderer(fresh, { prefer: "canvas2d" })`.
 *   - `opts.onFatal()` fires later (WebGL context lost for good): same remedy.
 */
import type { Level } from "@/game/level";
import type { FxEvent, Quality, RenderFrame } from "../types";
import { Canvas2DRenderer } from "./canvas2d";
import { GLInitError, GLRenderer } from "./gl/renderer";

export type RendererKind = "webgl" | "canvas2d";

export interface GameRenderer {
  readonly kind: RendererKind;
  setLevel(level: Level): void;
  /**
   * While the 2D city stands in for the 3D one (`flat`, `simplify`, assets that did not load) and has been drawn, any
   * call counts as the player's own choice and brings the 3D city, at the next frame that is not part of a run.
   */
  setQuality(q: Quality): void;
  /** CSS size of the canvas and the device pixel ratio to render at (the renderer applies its own caps). */
  resize(cssW: number, cssH: number, dpr: number): void;
  /** Dynamic resolution (0.5..1) on top of `resize`; driven by the frame-time governor. */
  setResolutionScale(scale: number): void;
  readonly resolutionScale: number;
  /** Too slow even on "low" at the lowest resolution: give up the 3D city for the 2D one. True when that changed anything. */
  simplify?(): boolean;
  /** Backing store size in device px. */
  readonly pixelSize: { width: number; height: number };
  /** Cosmetic sim event (particles, flashes, animation triggers). */
  fx(ev: FxEvent): void;
  render(frame: RenderFrame): void;
  destroy(): void;
}

export interface RendererOptions {
  /**
   * "auto" (default) uses WebGL2 when it works on a real GPU and Canvas 2D otherwise;
   * "webgl" / "canvas2d" force one. With "auto", the page URL can force a
   * renderer for debugging: `?renderer=gl` or `?renderer=2d`.
   */
  prefer?: "auto" | RendererKind;
  /**
   * WebGL only: the context was lost and did not come back (or could not be
   * rebuilt). The renderer draws nothing from now on; destroy it, replace the
   * canvas element and create a "canvas2d" renderer. Called at most once, from
   * a timer or a context event (never from inside `render`).
   */
  onFatal?: () => void;
  /**
   * WebGL only: the context was just lost. The picture stays black until it is back (about a second) or
   * `onFatal` fires. Called from the context event.
   */
  onContextLost?: () => void;
  /**
   * WebGL only: start with the 2D city and do not download the 3D assets (data saver, a device known to be too slow).
   * `setQuality` brings the 3D city, as after `simplify`.
   */
  flat?: boolean;
}

/** The only error `createRenderer` throws. */
export class RendererInitError extends Error {
  constructor(
    message: string,
    /** The implementation that failed. */
    readonly kind: RendererKind,
    /** True: the canvas now holds a WebGL context and cannot give a 2D one; use a fresh canvas element for the fallback. */
    readonly canvasTainted: boolean,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "RendererInitError";
  }
}

/** Rasterizers that run on the CPU: SwiftShader (Chrome without a GPU), Mesa's llvmpipe / softpipe, Windows' Basic Render Driver (WARP). */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|basic render|software/i;

export function isSoftwareRenderer(name: string): boolean {
  return SOFTWARE.test(name);
}

let probed: boolean | null = null;

/**
 * Is the WebGL2 renderer the right one for this browser? Checked once on a
 * throwaway canvas: a context, a GPU behind it, textures of at least 4096 px,
 * and a trivial program that links. Without a GPU even the plainest WebGL
 * picture takes 100 ms a frame, the Canvas 2D one 17 ms.
 */
export function webglUsable(): boolean {
  if (probed !== null) return probed;
  probed = false;
  if (typeof document === "undefined") return false;
  try {
    // Refused when the browser knows that it would be slow; Chrome does not always say so, hence the look at the name.
    const gl = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
    if (!gl) return false;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const vs = gl.createShader(gl.VERTEX_SHADER);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    const prog = gl.createProgram();
    if (vs && fs && prog && !isSoftwareRenderer(name) && (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) >= 4096) {
      gl.shaderSource(vs, "#version 300 es\nvoid main(){gl_Position=vec4(0.0,0.0,0.0,1.0);}");
      gl.shaderSource(fs, "#version 300 es\nprecision highp float;out vec4 c;void main(){c=vec4(1.0);}");
      gl.compileShader(vs);
      gl.compileShader(fs);
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      probed = gl.getProgramParameter(prog, gl.LINK_STATUS) === true;
    }
    // Free the probe context right away instead of waiting for GC (browsers cap live contexts).
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    probed = false;
  }
  return probed;
}

/** `?renderer=gl|webgl|2d|canvas2d` in the page URL. */
function urlOverride(): RendererKind | null {
  if (typeof window === "undefined" || !window.location) return null;
  const v = new URLSearchParams(window.location.search).get("renderer");
  if (v === "gl" || v === "webgl") return "webgl";
  if (v === "2d" || v === "canvas2d") return "canvas2d";
  return null;
}

function create2d(canvas: HTMLCanvasElement): GameRenderer {
  try {
    return new Canvas2DRenderer(canvas);
  } catch (e) {
    throw new RendererInitError(e instanceof Error ? e.message : String(e), "canvas2d", false, e);
  }
}

/**
 * Create the renderer for `canvas`. Throws `RendererInitError` (see the file
 * comment for what to do with it). In "auto" mode a browser without usable
 * WebGL2 (or with one that runs on the CPU) gets the Canvas 2D renderer on
 * the same canvas, without an error.
 */
export function createRenderer(canvas: HTMLCanvasElement, opts: RendererOptions = {}): GameRenderer {
  const asked = opts.prefer ?? "auto";
  // The URL only steers "auto": an explicit choice (e.g. the fallback after a WebGL failure) always wins.
  const prefer = asked === "auto" ? (urlOverride() ?? "auto") : asked;
  if (prefer === "canvas2d") return create2d(canvas);
  if (prefer === "auto" && !webglUsable()) return create2d(canvas);
  try {
    return new GLRenderer(canvas, { onFatal: opts.onFatal, onContextLost: opts.onContextLost, flat: opts.flat });
  } catch (e) {
    const tainted = !(e instanceof GLInitError) || e.contextCreated;
    // No context was created, so the canvas can still serve the fallback.
    if (prefer === "auto" && !tainted) return create2d(canvas);
    throw new RendererInitError(e instanceof Error ? e.message : String(e), "webgl", tainted, e);
  }
}

export { Canvas2DRenderer, GLRenderer };
