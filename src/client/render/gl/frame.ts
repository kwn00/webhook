/**
 * The contract between the renderer core and its layers: passes, the Layer
 * interface, and the contexts layers are handed. README.md in this directory
 * is the guide; this file is the exact shape.
 */
import type { Level } from "@/game/level";
import type { FxEvent, Quality, RenderFrame } from "../../types";
import type { Atlas } from "./core/atlas";
import type { SpriteBatch } from "./core/batch";
import type { Caps, GLState, Stats } from "./core/context";
import type { Programs } from "./core/shader";
import type { TextCache } from "./core/text";
import type { Lights } from "./lights";
import type { Post } from "./post";
import type { World3 } from "./g3/world";
import type { GLTheme } from "./theme";
import type { View } from "./view";

/**
 * Draw passes, in order. Every layer's `draw` is called once per pass (layers
 * in their fixed order inside a pass) and ignores the passes it does not use.
 * SKY..FRONT render into the HDR scene target and go through bloom and the
 * tone curve; OVERLAY is drawn on the finished picture.
 */
export const Pass = {
  /** Sky dome: gradient, stars, sun/moon, aurora. Covers the whole target. */
  SKY: 0,
  /** Distant parallax planes: megastructures, skylines, traffic, searchlights. */
  FAR: 1,
  /** Right behind the play plane: back buildings, checkpoint beams, masts and cables. */
  BACK: 2,
  /** The play plane: buildings, structures, street, drones, rings. */
  WORLD: 3,
  /** Ghosts, rope, player. */
  ACTORS: 4,
  /** Particles and other effects on top of the actors. */
  FX: 5,
  /** In front of everything: near weather, foreground silhouettes, speed lines. */
  FRONT: 6,
  /** After post-processing, straight to the canvas: crisp LDR text labels and reticles. No bloom, no tone curve. */
  OVERLAY: 7,
} as const;
export type Pass = (typeof Pass)[keyof typeof Pass];

export const PASS_NAMES = ["SKY", "FAR", "BACK", "WORLD", "ACTORS", "FX", "FRONT", "OVERLAY"] as const;

/**
 * Scene state shared between layers. Each field is written by the layer named
 * on it; every layer may read it (one frame of lag is fine). The core sets the
 * weather defaults at `setLevel`, so readers work before the writer exists.
 */
export interface Environment {
  /** 0..1 lightning flash right now. Written by Sky (rain days); read for exposure pops, lit surfaces, rain glints. */
  lightning: number;
  /** Horizontal wind in world units/s (+ blows towards +x). Written by Weather; read by scarf, rain, smoke, cables. */
  wind: number;
  /** 0..1 how wet surfaces are. Default by weather: rain 1, fog 0.45, snow 0.25, clear 0.12. */
  wetness: number;
  /** 0..1 fog density. Default by weather: fog 1, rain 0.35, snow 0.3, clear 0.1. */
  fog: number;
}

/** Particle kinds every layer can spawn through `rc.particles` (the Particles layer simulates and draws them). */
export const ParticleKind = {
  /** Hot streak aligned with its velocity; gravity; short life. Hook hits, wall scrapes, landings. */
  SPARK: 0,
  /** Small glowing mote that drifts and fades; light gravity. */
  EMBER: 1,
  /** Soft lit puff that rises, grows and fades (steam, smoke, breath). */
  SMOKE: 2,
  /** Soft unlit ground puff that spreads sideways (landings, skids). */
  DUST: 3,
  /** Tumbling solid shard with gravity (debris, glass). */
  SHARD: 4,
  /** Fluttering coloured quad (finish confetti). */
  CONFETTI: 5,
  /** Square "pixel" that jitters and fades (glitch dissolve, respawn beam-in). */
  PIXEL: 6,
  /** Water droplet: gravity, slight streak (rain splashes, drips). */
  DROPLET: 7,
  /** Expanding flat ring on a surface (rain ripples, landing rings). `size` is the final radius. */
  RIPPLE: 8,
  /** Long thin line that keeps its direction (speed lines, ring streaks). */
  STREAK: 9,
} as const;
export type ParticleKind = (typeof ParticleKind)[keyof typeof ParticleKind];

/**
 * Cross-layer particle spawning: `f.particles.emit(...)`. Zero allocation; a
 * full pool drops the oldest particle. Never cache the sink across frames or
 * in `init` (the Particles layer installs itself during its own `init`).
 */
export interface ParticleSink {
  /**
   * @param x,y    world position
   * @param vx,vy  world units/s
   * @param life   seconds
   * @param size   world units (meaning per kind: streak length, puff radius, quad edge...)
   * @param color  0xRRGGBB
   * @param gain   HDR multiplier (1 = palette colour, >1 blooms)
   */
  emit(kind: ParticleKind, x: number, y: number, vx: number, vy: number, life: number, size: number, color: number, gain: number): void;
}

export interface Sizes {
  /** Canvas size in CSS px. */
  cssW: number;
  cssH: number;
  /** Scene target = canvas backing store, in device px. */
  pixelW: number;
  pixelH: number;
  /** Device px per CSS px actually rendered. */
  dpr: number;
}

/** Long-lived services. Handed to `Layer.init`; keep the reference. Rebuilt from scratch after a context restore. */
export interface RenderCtx {
  readonly gl: WebGL2RenderingContext;
  /** GL state cache: bind programs/textures/targets and issue draws through it. */
  readonly st: GLState;
  readonly caps: Caps;
  readonly batch: SpriteBatch;
  readonly programs: Programs;
  /** Shared sprite atlas; reset before every `setLevel`. */
  readonly atlas: Atlas;
  readonly text: TextCache;
  readonly post: Post;
  readonly lights: Lights;
  readonly view: View;
  readonly sizes: Sizes;
  readonly stats: Stats;
  /** Shared scene state (wind, wetness, fog, lightning). */
  readonly env: Environment;
  /** Spawn particles from any layer. Installed by the Particles layer; a no-op sink until then. */
  particles: ParticleSink;
  quality: Quality;
  theme: GLTheme;
  level: Level | null;
  /** The 3D scene when it draws this frame's city, props and bodies: 2D layers then add only light and effects. Null = 2D everything. */
  world3: World3 | null;
}

/** RenderCtx plus this frame's values. One object, reused every frame: do not keep per-frame fields. */
export interface FrameCtx extends RenderCtx {
  /** `RenderFrame.t`: seconds, monotonic. Use for animation in JS and to compare with fx timestamps. */
  t: number;
  /** Seconds since the last frame, clamped to 0..0.1. */
  dt: number;
  /** Shader clock (`uClock.x`): seconds since the renderer started, wrapping every 2 h. */
  time: number;
  frame: RenderFrame;
  level: Level;
  /** Pass being drawn (valid inside `draw`). */
  pass: Pass;
  /** Player speed / MAX_SPEED, 0..1. */
  speed01: number;
  /** The same, smoothed over ~0.2 s (camera effects, trails, wind). */
  speedSmooth: number;
  /** 0..1: how close the player is to dying on the street while falling (0 when safe). */
  danger: number;
  /** The player exists and is in control: not respawning, run not finished. */
  alive: boolean;
}

export interface Layer {
  /** Create GPU resources (programs, textures, meshes). Runs again after a context restore, on a fresh RenderCtx. */
  init(rc: RenderCtx): void;
  /** Build per-level geometry, sprites and colours. Always follows `init`; `rc.atlas` was just reset. */
  setLevel?(level: Level, theme: GLTheme): void;
  /** The target size or pixel ratio changed (`rc.sizes`). */
  resize?(rc: RenderCtx): void;
  setQuality?(q: Quality): void;
  /** A simulation event; `t` is the time of the last rendered frame. */
  fx?(ev: FxEvent, t: number): void;
  /** Once per frame, before anything is drawn: advance animation and particles. */
  update?(f: FrameCtx): void;
  /** Once per frame, after `update`: register lights (`f.lights`). */
  light?(f: FrameCtx): void;
  /** Called for every pass. The batch arrives reset, with the world view (CSS-px view in OVERLAY). */
  draw(f: FrameCtx, pass: Pass): void;
  /** Free GPU resources. */
  dispose(): void;
}
