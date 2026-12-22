/**
 * Post-processing: the HDR scene target, bloom, and the composite that puts
 * the picture on the canvas. This is the lens every pixel goes through.
 *
 *   scene (RGBA16F, or RGBA8 on the fallback path)
 *     -> prefilter: 13-tap downsample to 1/2 res, threshold per tap, Karis
 *        weights so small hot things do not shimmer
 *     -> downsample chain: 13-tap, each level half the size; the wide levels
 *        compress where they are bright, so a large hot area cannot flood
 *     -> streak ('high'): the hottest cores smeared horizontally (anamorphic)
 *     -> upsample chain: 9-tap tent, each level blended into the next larger
 *        one. The levels are weighted as two lobes measured in CSS px, a
 *        tight glow and a wide haze, so the halo has the same shape on every
 *        pixel ratio and resolution scale
 *     -> composite to the default framebuffer:
 *        shockwave refraction, chromatic split, wet-street mirror,
 *        scene * exposure + bloom + flash, tone curve, palette grade,
 *        fall pulse, vignette, grain, dither
 *
 * Everything that shapes the look is a field of `params` (defaults in
 * `defaultParams`, the per-palette part in `gradeFor`); layers drive the
 * transient effects through `shockwave()`, `flash()` and `kick()`.
 *
 * Colour contract: nothing at or below `bloomThreshold` blooms and the tone
 * curve is the identity up to `toneKnee`, so with `grade` 0 a colour at or
 * below the knee reaches the screen unchanged (minus vignette, plus
 * grain/dither noise). The grade is gentle by design: palette colours stay
 * within a few 8-bit steps of what was authored. Above 1 a colour blooms and
 * rolls off to white.
 *
 * Accents that need no caller: a flash in the danger red (a fall) also drains
 * the colour for half a second and pulls red in from the edges; a flash in
 * the accent colour (ring, checkpoint, finish) swells the bloom in proportion
 * to its strength; lightning (`attachEnv`, or a layer's `lights.global`)
 * lifts the exposure.
 *
 * Draw calls: 13 on 'high' (prefilter, 5 down, streak, 5 up, composite),
 * 8 on 'low' (4 levels, no streak, and the LITE filters: 5 / 5 / 4 fetches
 * per pixel instead of 13 / 13 / 9, see post-shaders.ts).
 */
import { STREET_Y } from "@/game/constants";
import type { Weather } from "@/game/level";
import type { Quality } from "../../types";
import { FULLSCREEN_VS } from "./core/chunks";
import { Blend, type GLState } from "./core/context";
import type { Program, Programs } from "./core/shader";
import { RenderTarget, Texture } from "./core/texture";
import type { Environment } from "./frame";
import { type LensLink, lensLink } from "./lights-link";
import { COMPOSITE_FS, DOWN_FS, LDR_BLOOM_SCALE, MAX_SHOCKWAVES, PREFILTER_FS, STREAK_FS, STREAK_STEP, UP_FS } from "./post-shaders";
import { DANGER, type GLTheme, type Rgb } from "./theme";
import type { View } from "./view";

export { MAX_SHOCKWAVES };
const MAX_BLOOM_LEVELS = 6;
const NOISE_SIZE = 128;
/** Texture units of the composite. */
const UNIT_SCENE = 0;
const UNIT_BLOOM = 1;
const UNIT_NOISE = 2;

export interface PostParams {
  /** Scene multiplier before bloom and the tone curve. */
  exposure: number;
  /** Brightness (max channel) above which a colour blooms on a float scene target. Nothing at or below it does. */
  bloomThreshold: number;
  /** Same for the RGBA8 fallback, whose scene cannot hold values above 1. */
  bloomThresholdLdr: number;
  /** RGBA8 fallback: multiplies `bloomIntensity` to make up for the energy lost when hot colours were clamped to 1 (a hot core is at most ~0.3 above the threshold there). */
  bloomBoostLdr: number;
  /** The response eases in over 2 * knee above the threshold (0 = hard cut). */
  bloomKnee: number;
  /**
   * Total bloom added to the scene, shared between the levels (so the amount
   * of light is the same on any chain length). Thin neon lines need well
   * above 1 to carry a visible halo; `bloomFlood` keeps large hot areas from
   * turning that into a white-out.
   */
  bloomIntensity: number;
  /** Share of the bloom that goes to the tight glow (a few CSS px around the source); the rest is the wide haze. */
  bloomTight: number;
  /** Tilts the split: 1 = as `bloomTight` says, below 1 a tighter glow, above 1 a wider haze. */
  bloomSpread: number;
  /**
   * Firefly suppression on the first downsample (Karis weighting): 0 = off, 1 = full. Off by default: the scene is
   * anti-aliased and clamped, so there are no fireflies to tame, and measured on a 2 px dot at gain 6 crossing the
   * pixel grid the plain 13-tap filter is the steadier one (halo variation 2.7% against 3.9% at 0.5 and 5.0% at 1).
   */
  bloomKaris: number;
  /** How hard the wide levels compress where they are bright (0 = off): the haze of a small source is untouched, a screen-filling hot area loses most of it. */
  bloomFlood: number;
  /** Anamorphic streak on the hottest sources ('high' only; 0 = off). */
  streak: number;
  /** Thresholded brightness where the streak starts, and the range over which it reaches full strength: keeps roof lines and signs out of it. */
  streakThreshold: number;
  streakRange: number;
  /** Tone curve: identity below the knee, shoulder to 1 above. */
  toneKnee: number;
  /** How much energy above 1 bleeds into the other channels (hot colours -> white). */
  toneSpill: number;
  /** Master amount of the colour grade below: 0 = neutral (colours reach the screen exactly as authored), 1 = as set by `gradeFor`. */
  grade: number;
  /** Split tone, after the tone curve: highlights are multiplied by `gradeGain` (in proportion to luminance), shadows take `gradeLift` (in proportion to darkness squared). Neutral: lift 0, gain 1. */
  gradeLift: Float32Array;
  gradeGain: Float32Array;
  /** Saturation of everything (1 = unchanged), and extra saturation for muted colours only (0 = none): neon is already saturated and keeps its hue. */
  saturation: number;
  vibrance: number;
  /** Filmic contrast: slope of an S-curve on brightness (the largest channel) at `contrastPivot` (1 = none). Black and white stay where they are. */
  contrast: number;
  contrastPivot: number;
  /** Darkening at the corners (0 = none) and where it starts (0 centre .. 1 corner). */
  vignette: number;
  vignetteStart: number;
  /** Film grain amplitude (display units); off on 'low'. */
  grain: number;
  /** Output dither in 8-bit steps (1 removes banding in dark gradients; 0 = off). */
  dither: number;
  /** Chromatic aberration: channel offset at the screen corner as a fraction of the screen, always on; none in the middle. Off on 'low'. */
  chroma: number;
  /** Extra aberration at full player speed. */
  chromaSpeed: number;
  /** Wet-street mirror below the street line: 0 = off, 1 = a perfect mirror. Off on 'low'. Set per level from the weather (the street layer may overwrite it). */
  reflection: number;
  /** Depth (world units below the street line) over which the reflection fades out. */
  reflectionDepth: number;
  /** Horizontal ripple of the reflection (world units). */
  reflectionRipple: number;
  /** Brightening on the crest of a shockwave ring, per screen height of displacement. */
  waveRim: number;
  /** Exposure lift at full lightning (0.1 = +10%): small, because the sky, the light buffer, the skyline and the rain all flash too. */
  lightningExposure: number;
  /** Lightning level 0..1 to add to the environment's (testing and tuning; leave at 0). */
  lightning: number;
}

function defaultParams(): PostParams {
  return {
    exposure: 1,
    bloomThreshold: 1,
    bloomThresholdLdr: 0.7,
    bloomBoostLdr: 4.5,
    bloomKnee: 0.7,
    bloomIntensity: 6.5,
    bloomTight: 0.5,
    bloomSpread: 1,
    bloomKaris: 0,
    bloomFlood: 2.3,
    streak: 0.5,
    streakThreshold: 0.9,
    streakRange: 2.2,
    toneKnee: 0.8,
    toneSpill: 0.25,
    grade: 1,
    gradeLift: new Float32Array([0, 0, 0]),
    gradeGain: new Float32Array([1, 1, 1]),
    saturation: 1,
    vibrance: 0,
    contrast: 1,
    contrastPivot: 0.3,
    vignette: 0.34,
    vignetteStart: 0.36,
    grain: 0.022,
    dither: 1,
    chroma: 0.0012,
    chromaSpeed: 0.004,
    reflection: 0,
    reflectionDepth: 260,
    reflectionRipple: 3,
    waveRim: 9,
    lightningExposure: 0.1,
    lightning: 0,
  };
}

/** Wetness by weather (the same figures the core gives `Environment.wetness`). */
const WETNESS: Record<Weather, number> = { clear: 0.12, rain: 1, fog: 0.45, snow: 0.25 };
/** Per weather: contrast slope, vibrance, shadow lift, highlight tint. Fog and snow are soft and airy, rain is the punchy one. */
const LOOK: Record<Weather, readonly [number, number, number, number]> = {
  clear: [1.07, 0.14, 0.012, 0.04],
  rain: [1.09, 0.12, 0.011, 0.045],
  fog: [1.03, 0.08, 0.016, 0.03],
  snow: [1.05, 0.1, 0.015, 0.035],
};

/**
 * Per-palette colour grade, run at every level change: a gentle split tone
 * taken from the day's own colours. Shadows lean towards the air (the hue
 * between the horizon sky and the haze), so blacks read as night in that
 * city and not as grey; highlights lean a few percent towards `primary`, so
 * whites belong to the palette. The tints carry hue only (shadow tint
 * normalized to its brightest channel, highlight tint to constant luminance):
 * they colour, they do not brighten or darken.
 */
function gradeFor(theme: GLTheme, p: PostParams): void {
  const look = LOOK[theme.weather];
  const air = theme.skyBottom;
  const haze = theme.haze;
  let r = (air.r + haze.r) * 0.5;
  let g = (air.g + haze.g) * 0.5;
  let b = (air.b + haze.b) * 0.5;
  const peak = Math.max(r, g, b, 1e-3);
  r /= peak;
  g /= peak;
  b /= peak;
  // Keep a little of every channel so the lift never reads as a pure colour cast.
  p.gradeLift[0] = look[2] * (0.25 + 0.75 * r);
  p.gradeLift[1] = look[2] * (0.25 + 0.75 * g);
  p.gradeLift[2] = look[2] * (0.25 + 0.75 * b);
  const hi = theme.primary;
  const luma = Math.max(0.2126 * hi.r + 0.7152 * hi.g + 0.0722 * hi.b, 0.15);
  p.gradeGain[0] = 1 + look[3] * (Math.min(hi.r / luma, 2) - 1);
  p.gradeGain[1] = 1 + look[3] * (Math.min(hi.g / luma, 2) - 1);
  p.gradeGain[2] = 1 + look[3] * (Math.min(hi.b / luma, 2) - 1);
  p.saturation = 1;
  p.vibrance = look[1];
  p.contrast = look[0];
  p.contrastPivot = 0.3;
}

/**
 * Pool of expanding ring distortions (pure data, no GL). A wave grows from
 * 15% to 100% of its radius with an ease-out while its strength falls to 0.
 * When all slots are busy the wave closest to its end is replaced.
 */
export class Shockwaves {
  readonly x = new Float32Array(MAX_SHOCKWAVES);
  readonly y = new Float32Array(MAX_SHOCKWAVES);
  readonly radius = new Float32Array(MAX_SHOCKWAVES);
  readonly strength = new Float32Array(MAX_SHOCKWAVES);
  readonly thickness = new Float32Array(MAX_SHOCKWAVES);
  readonly age = new Float32Array(MAX_SHOCKWAVES);
  /** 0 = free slot. */
  readonly life = new Float32Array(MAX_SHOCKWAVES);

  /** Returns the slot used. */
  spawn(x: number, y: number, radius: number, strength: number, duration: number, thickness: number): number {
    let slot = 0;
    let best = -1;
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const u = this.life[i] > 0 ? this.age[i] / this.life[i] : 2;
      if (u > best) {
        best = u;
        slot = i;
      }
    }
    this.x[slot] = x;
    this.y[slot] = y;
    this.radius[slot] = radius;
    this.strength[slot] = strength;
    this.thickness[slot] = thickness;
    this.age[slot] = 0;
    this.life[slot] = Math.max(1e-3, duration);
    return slot;
  }

  update(dt: number): void {
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      if (this.life[i] <= 0) continue;
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) this.life[i] = 0;
    }
  }

  active(i: number): boolean {
    return this.life[i] > 0;
  }

  /** Current ring radius (world units). */
  radiusAt(i: number): number {
    const u = this.age[i] / this.life[i];
    return this.radius[i] * (0.15 + 0.85 * (1 - (1 - u) * (1 - u)));
  }

  /** Current displacement (world units). */
  strengthAt(i: number): number {
    const u = this.age[i] / this.life[i];
    return this.strength[i] * (1 - u) * (1 - u);
  }

  clear(): void {
    this.life.fill(0);
  }
}

/** Camera zoom at which the bloom lobes have their nominal CSS-px sizes (a 720p desktop), and how far they follow the zoom. */
const LENS_ZOOM = 0.9;
const LENS_MIN = 0.6;
const LENS_MAX = 1.25;
/** Brightness of the light buffer's lightning term at full strength (lights-link.ts colour x the gain in lights.ts). */
const LIGHTNING_LUMA = 0.29;
/** RGBA8 fallback: the whole usable range above the threshold is ~0.3 wide, so the knee has to be short. */
const LDR_KNEE = 0.08;
/** The danger red at the strength the fall pulse pulls it in from the edges. */
const FALL_R = 0.5;
const FALL_G = 0.07;
const FALL_B = 0.14;

function smooth01(x: number): number {
  const t = x < 0 ? 0 : x > 1 ? 1 : x;
  return t * t * (3 - 2 * t);
}

/**
 * The composite's noise: R = smooth tiling value noise (two octaves, for the
 * ripples and puddles of the wet street), G = white noise (film grain).
 * Deterministic, so two renderers draw the same picture.
 */
function noisePixels(size: number): Uint8Array {
  let seed = 0x2f6e2b1;
  const rnd = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const lattice = (cells: number): Float32Array => {
    const l = new Float32Array(cells * cells);
    for (let i = 0; i < l.length; i++) l[i] = rnd();
    return l;
  };
  const sample = (l: Float32Array, cells: number, x: number, y: number): number => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const xa = x0 % cells;
    const xb = (x0 + 1) % cells;
    const ya = (y0 % cells) * cells;
    const yb = ((y0 + 1) % cells) * cells;
    const top = l[ya + xa] + (l[ya + xb] - l[ya + xa]) * ux;
    const bottom = l[yb + xa] + (l[yb + xb] - l[yb + xa]) * ux;
    return top + (bottom - top) * uy;
  };
  const a = lattice(16);
  const b = lattice(32);
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = 0.64 * sample(a, 16, (x / size) * 16, (y / size) * 16) + 0.36 * sample(b, 32, (x / size) * 32, (y / size) * 32);
      const o = (y * size + x) * 4;
      out[o] = Math.max(0, Math.min(255, Math.round(((v - 0.5) * 1.6 + 0.5) * 255)));
      out[o + 1] = Math.floor(rnd() * 256);
      out[o + 2] = 0;
      out[o + 3] = 255;
    }
  }
  return out;
}

export class Post {
  /** The look. Tunable at any time; `setLevel` re-runs the per-palette grade. */
  readonly params: PostParams = defaultParams();
  readonly waves = new Shockwaves();

  private readonly scene: RenderTarget;
  private readonly bloom: RenderTarget[] = [];
  private readonly streakTarget: RenderTarget;
  private readonly noise: Texture;
  private readonly prefilter: Program;
  private readonly down: Program;
  private readonly up: Program;
  /** 'low': the same three filters with 5 / 5 / 4 fetches instead of 13 / 13 / 9. */
  private readonly prefilterLite: Program;
  private readonly downLite: Program;
  private readonly upLite: Program;
  private readonly upStreak: Program;
  private readonly streak: Program;
  private readonly compositeHigh: Program;
  private readonly compositeLow: Program;
  private readonly link: LensLink;
  private readonly waveData = new Float32Array(MAX_SHOCKWAVES * 4);
  private readonly waveK = new Float32Array(MAX_SHOCKWAVES);
  /** Per bloom level: its share of the bloom (sums to 1) and its flood compression. */
  private readonly weight = new Float32Array(MAX_BLOOM_LEVELS);
  private readonly flood = new Float32Array(MAX_BLOOM_LEVELS);
  private readonly tight = new Float32Array(MAX_BLOOM_LEVELS);
  private readonly haze = new Float32Array(MAX_BLOOM_LEVELS);
  private readonly lift = new Float32Array(3);
  private readonly gain = new Float32Array(3);
  private env: Environment | null = null;
  private quality: Quality = "high";
  private levels = 0;
  private width = 1;
  private height = 1;
  private flashR = 0;
  private flashG = 0;
  private flashB = 0;
  private flashA = 0;
  private chromaKick = 0;
  /** 0..1 after a fall (danger-red flash): desaturation and a red edge, fading over ~0.6 s. */
  private fall = 0;
  /** 0..1 after an accent flash (ring < checkpoint < finish): bloom swell, fading over ~0.8 s. */
  private glory = 0;
  private accentHex = -1;
  private clock = 0;
  private grainSeed = 0x9e3779b9;
  private grainX = 0;
  private grainY = 0;

  constructor(
    private readonly st: GLState,
    programs: Programs,
  ) {
    const format = st.caps.hdr ? "rgba16f" : "rgba8";
    this.link = lensLink(st);
    this.scene = new RenderTarget(st, 1, 1, format);
    for (let i = 0; i < MAX_BLOOM_LEVELS; i++) this.bloom.push(new RenderTarget(st, 1, 1, format));
    this.streakTarget = new RenderTarget(st, 1, 1, format);
    this.noise = Texture.fromData(st, NOISE_SIZE, NOISE_SIZE, noisePixels(NOISE_SIZE), { wrap: "repeat" });
    this.prefilter = programs.create("bloom-prefilter", FULLSCREEN_VS, PREFILTER_FS);
    this.down = programs.create("bloom-down", FULLSCREEN_VS, DOWN_FS);
    this.up = programs.create("bloom-up", FULLSCREEN_VS, UP_FS);
    this.prefilterLite = programs.create("bloom-prefilter-lite", FULLSCREEN_VS, PREFILTER_FS, { LITE: true });
    this.downLite = programs.create("bloom-down-lite", FULLSCREEN_VS, DOWN_FS, { LITE: true });
    this.upLite = programs.create("bloom-up-lite", FULLSCREEN_VS, UP_FS, { LITE: true });
    this.upStreak = programs.create("bloom-up-streak", FULLSCREEN_VS, UP_FS, { STREAK: true });
    this.streak = programs.create("bloom-streak", FULLSCREEN_VS, STREAK_FS);
    this.compositeHigh = programs.create("composite", FULLSCREEN_VS, COMPOSITE_FS, { HIGH: true });
    this.compositeLow = programs.create("composite-low", FULLSCREEN_VS, COMPOSITE_FS);
    this.prefilter.sampler("uSrc", 0);
    this.down.sampler("uSrc", 0);
    this.up.sampler("uSrc", 0);
    this.prefilterLite.sampler("uSrc", 0);
    this.downLite.sampler("uSrc", 0);
    this.upLite.sampler("uSrc", 0);
    this.upStreak.sampler("uSrc", 0);
    this.upStreak.sampler("uStreakTex", 1);
    this.streak.sampler("uSrc", 0);
    this.compositeHigh.sampler("uScene", UNIT_SCENE);
    this.compositeHigh.sampler("uBloomTex", UNIT_BLOOM);
    this.compositeHigh.sampler("uNoiseTex", UNIT_NOISE);
    this.compositeLow.sampler("uScene", UNIT_SCENE);
    this.compositeLow.sampler("uBloomTex", UNIT_BLOOM);
  }

  /**
   * Give the post chain the shared scene state, so lightning lifts the
   * exposure and flashes every lit surface (through the light buffer). Call
   * once after construction; without it only `params.lightning` and a layer's
   * `lights.global()` drive the flash.
   */
  attachEnv(env: Environment): void {
    this.env = env;
  }

  /** Scene target size in device px (= the canvas backing store). */
  resize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.scene.resize(this.width, this.height);
    // Chain length: stop before a level gets smaller than ~8 px; 'low' keeps a short chain.
    const max = this.quality === "high" ? MAX_BLOOM_LEVELS : 4;
    let w = this.width;
    let h = this.height;
    let n = 0;
    while (n < max) {
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
      if (n >= 2 && Math.min(w, h) < 8) break;
      this.bloom[n].resize(w, h);
      n++;
    }
    this.levels = n;
    // Unused levels shrink to nothing so they hold no memory; the streak target is sized when it is first drawn.
    for (let i = n; i < MAX_BLOOM_LEVELS; i++) this.bloom[i].resize(1, 1);
    this.streakTarget.resize(1, 1);
  }

  setQuality(q: Quality): void {
    if (q === this.quality) return;
    this.quality = q;
    this.resize(this.width, this.height);
  }

  /** New level: per-palette grade, the weather's wet-street mirror, and nothing transient carries over. */
  setLevel(theme: GLTheme): void {
    gradeFor(theme, this.params);
    this.params.reflection = 0.1 + 0.26 * WETNESS[theme.weather];
    this.accentHex = theme.accent.hex;
    this.waves.clear();
    this.flashA = 0;
    this.chromaKick = 0;
    this.fall = 0;
    this.glory = 0;
  }

  /**
   * Expanding ring distortion at a world position. `radius` is where the ring
   * ends up (world units), `strength` the peak displacement (world units),
   * `duration` in seconds, `thickness` the width of the ring (default radius / 4).
   */
  shockwave(x: number, y: number, radius: number, strength = 14, duration = 0.5, thickness = radius * 0.25): void {
    this.waves.spawn(x, y, radius, strength, duration, thickness);
  }

  /**
   * Full-screen additive flash (decays over ~0.3 s). A weaker flash never
   * replaces a stronger one. The danger red also starts the fall pulse, the
   * accent colour a bloom swell in proportion to the amount.
   */
  flash(color: Rgb, amount: number): void {
    if (color.hex === DANGER) {
      if (amount >= 0.15) this.fall = Math.max(this.fall, Math.min(1, amount / 0.3));
    } else if (color.hex === this.accentHex) {
      this.glory = Math.max(this.glory, smooth01((amount - 0.05) / 0.2));
    }
    if (amount < this.flashA) return;
    this.flashA = amount;
    this.flashR = color.r;
    this.flashG = color.g;
    this.flashB = color.b;
  }

  /** Chromatic aberration impulse (fraction of the screen at the corner, e.g. 0.004), decaying over ~0.25 s. */
  kick(chroma: number): void {
    if (chroma > this.chromaKick) this.chromaKick = chroma;
  }

  update(dt: number): void {
    this.waves.update(dt);
    this.flashA *= Math.exp(-dt * 7);
    if (this.flashA < 0.004) this.flashA = 0;
    this.chromaKick *= Math.exp(-dt * 9);
    if (this.chromaKick < 1e-5) this.chromaKick = 0;
    this.fall *= Math.exp(-dt * 4.2);
    if (this.fall < 0.004) this.fall = 0;
    this.glory *= Math.exp(-dt * 3);
    if (this.glory < 0.004) this.glory = 0;
    this.clock = (this.clock + dt) % 3600;
    // A new grain offset every frame (two draws of a small LCG, 0..1 each).
    let s = this.grainSeed;
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    this.grainX = s / 4294967296;
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    this.grainY = s / 4294967296;
    this.grainSeed = s;
    // Published for the light buffer, which renders before the composite.
    const bolt = Math.max(this.env ? this.env.lightning : 0, this.params.lightning);
    this.link.lightning = bolt > 0 ? (bolt < 1 ? bolt : 1) : 0;
  }

  /** The scene target, for the 3D scene (g3), which resolves into it or draws straight into its texture. */
  get sceneTexture(): WebGLTexture {
    return this.scene.tex.handle;
  }

  get sceneWidth(): number {
    return this.scene.width;
  }

  get sceneHeight(): number {
    return this.scene.height;
  }

  /** Bind the scene target without clearing it. */
  bindScene(): void {
    this.scene.bind();
  }

  /** Bind the scene target and clear it: scene passes draw after this. */
  beginScene(): void {
    this.scene.bind();
    this.st.setBlend(Blend.PREMULT);
    this.st.clear(0, 0, 0, 1);
  }

  /**
   * Share of every bloom level and its flood compression, from the size of
   * its texels in CSS px: a tight lobe around 4 px, a haze lobe from ~16 px
   * up. Each lobe is normalized on its own, so the split between glow and
   * haze does not depend on how many levels fall into either. `dpr` is device
   * px per reference px: the pixel ratio times the lens scale (see `render`).
   */
  private profile(dpr: number): void {
    const p = this.params;
    const n = this.levels;
    const w = this.weight;
    let sumT = 0;
    let sumH = 0;
    for (let i = 0; i < n; i++) {
      const size = Math.log2(Math.max(1e-3, this.width / this.bloom[i].width / dpr));
      const d = (size - 1.9) / 1.15;
      const t = Math.exp(-0.5 * d * d);
      const h = smooth01((size - 3) / 2) * (1 - 0.6 * smooth01(size - 5));
      this.tight[i] = t;
      this.haze[i] = h;
      sumT += t;
      sumH += h;
      this.flood[i] = p.bloomFlood * smooth01((size - 1) / 4);
    }
    if (sumH < 1e-3) {
      this.haze[n - 1] = 1;
      sumH = 1;
    }
    const shareT = Math.max(0, Math.min(1, p.bloomTight));
    const shareH = (1 - shareT) * Math.max(0, p.bloomSpread);
    let peak = 0;
    for (let i = 0; i < n; i++) {
      w[i] = (shareT * this.tight[i]) / Math.max(sumT, 1e-6) + (shareH * this.haze[i]) / sumH;
      if (w[i] > peak) peak = w[i];
    }
    // Every level needs some weight (the chain multiplies ratios); 8-bit targets also need gentle ratios, or the sums clip.
    const floor = Math.max(peak * 0.02, 1e-5);
    const maxRatio = this.st.caps.hdr ? 1e6 : 2.5;
    let sum = 0;
    for (let i = n - 1; i >= 0; i--) {
      if (w[i] < floor) w[i] = floor;
      if (i < n - 1 && w[i] < w[i + 1] / maxRatio) w[i] = w[i + 1] / maxRatio;
      sum += w[i];
    }
    for (let i = 0; i < n; i++) w[i] /= sum;
  }

  /** Bloom, then composite the scene to the canvas (left bound, premultiplied blending on, for the overlay pass). */
  render(view: View, speed: number): void {
    const st = this.st;
    const gl = st.gl;
    const p = this.params;
    const hdr = st.caps.hdr;
    const high = this.quality === "high";
    const n = this.levels;
    const dpr = Math.max(0.05, view.dpr);
    // The halo is sized against the world, not the glass: on a phone the camera is zoomed out to about half the
    // desktop scale, and a glow measured in CSS px alone would look twice as fat on every roof line there.
    const lens = Math.min(LENS_MAX, Math.max(LENS_MIN, view.zoom / LENS_ZOOM));
    this.profile(dpr * lens);

    // Lightning: whatever lit the whole scene this frame also opens the lens.
    const bolt = Math.min(1, Math.max(this.link.lightning, this.link.globalLuma / LIGHTNING_LUMA));
    const exposure = p.exposure * (1 + p.lightningExposure * bolt);
    const bloomAmount = p.bloomIntensity * (hdr ? 1 : p.bloomBoostLdr / LDR_BLOOM_SCALE) * (1 + 0.45 * this.glory);

    const prefilter = high ? this.prefilter : this.prefilterLite;
    const down = high ? this.down : this.downLite;
    const up = high ? this.up : this.upLite;
    st.setBlend(Blend.NONE);
    this.bloom[0].bind();
    st.bindTexture(0, this.scene.tex.handle);
    prefilter.u2f("uPx", 1 / this.width, 1 / this.height);
    prefilter.u4f("uBloom", hdr ? p.bloomThreshold : p.bloomThresholdLdr, Math.max(1e-4, hdr ? p.bloomKnee : Math.min(p.bloomKnee, LDR_KNEE)), exposure, Math.max(0, p.bloomKaris));
    st.drawFullscreen();
    for (let i = 1; i < n; i++) {
      const src = this.bloom[i - 1];
      this.bloom[i].bind();
      st.bindTexture(0, src.tex.handle);
      down.u2f("uPx", 1 / src.width, 1 / src.height);
      down.u1f("uFlood", this.flood[i]);
      st.drawFullscreen();
    }

    // Streak: from the sharpest level whose texels are at least ~2 CSS px, before the upsample chain writes into it.
    const streak = high && p.streak > 0 && n >= 3;
    if (streak) {
      const src = this.bloom[this.width / this.bloom[0].width / dpr >= 1.75 ? 0 : 1];
      const sw = Math.max(1, Math.ceil(src.width / 4));
      const target = this.streakTarget;
      if (target.width !== sw || target.height !== src.height) target.resize(sw, src.height);
      target.bind();
      st.bindTexture(0, src.tex.handle);
      this.streak.u4f("uStreak", STREAK_STEP / src.width, p.streakThreshold, 1 / Math.max(1e-3, p.streakRange), 0.25);
      st.drawFullscreen();
    }

    // Level i becomes level i + (weight[i + 1] / weight[i]) * the level below: bloom[0] ends up as the weighted sum / weight[0].
    const w = this.weight;
    for (let i = n - 2; i >= 0; i--) {
      const src = this.bloom[i + 1];
      st.setBlend(Blend.ADD_SCALED, w[i + 1] / w[i]);
      this.bloom[i].bind();
      st.bindTexture(0, src.tex.handle);
      if (i === 0 && streak) {
        st.bindTexture(1, this.streakTarget.tex.handle);
        this.upStreak.u2f("uPx", 1 / src.width, 1 / src.height);
        this.upStreak.u1f("uStreakK", p.streak / Math.max(1e-5, bloomAmount * w[1]));
      } else {
        up.u2f("uPx", 1 / src.width, 1 / src.height);
      }
      st.drawFullscreen();
    }

    st.setBlend(Blend.NONE);
    st.bindFramebuffer(null, this.width, this.height);
    st.bindTexture(UNIT_SCENE, this.scene.tex.handle);
    st.bindTexture(UNIT_BLOOM, this.bloom[0].tex.handle);
    const c = high ? this.compositeHigh : this.compositeLow;
    // A fall dips the exposure: the red edge and the street glow stand out against a darker, drained frame.
    c.u4f("uTone", exposure * (1 - 0.16 * this.fall), bloomAmount * w[0], p.toneKnee, p.toneSpill);
    c.u3f("uFlash", this.flashR * this.flashA, this.flashG * this.flashA, this.flashB * this.flashA);
    const grade = Math.max(0, Math.min(1, p.grade));
    for (let i = 0; i < 3; i++) {
      this.lift[i] = p.gradeLift[i] * grade;
      this.gain[i] = 1 + (p.gradeGain[i] - 1) * grade;
    }
    c.u3fv("uLift", this.lift);
    c.u3fv("uGain", this.gain);
    const fall = this.fall;
    const start = Math.max(0, Math.min(0.99, p.vignetteStart));
    c.u4f("uLook", (1 + (p.saturation - 1) * grade + 0.08 * this.glory) * (1 - 0.5 * fall), 1 + (p.contrast - 1) * grade, p.vignette, start * start);
    c.u4f("uLook2", Math.max(0.05, Math.min(0.95, p.contrastPivot)), p.vibrance * grade * (1 - fall), fall, p.waveRim);
    c.u3f("uFall", fall * FALL_R, fall * FALL_G, fall * FALL_B);
    const chroma = high ? p.chroma + p.chromaSpeed * speed * speed : 0;
    c.u4f("uFx", chroma, high ? p.grain : 0, p.dither, this.chromaKick + 0.002 * fall);

    // Street line and shockwaves from world units to target uv (v up, lengths in screen heights).
    const k = view.zoom / view.cssH;
    if (high) {
      st.bindTexture(UNIT_NOISE, this.noise.handle);
      const streetV = 1 - view.sy(STREET_Y) / view.cssH;
      const reflect = p.reflection > 0 && streetV > 0 ? p.reflection : 0;
      c.u4f("uReflect", streetV, reflect, 1 / Math.max(1e-4, p.reflectionDepth * k), (p.reflectionRipple * view.zoom) / view.cssW);
      c.u4f("uRoad", view.camX, view.cssW / view.zoom, view.cssH / view.zoom, this.clock);
      // Grain texels are one device px on ordinary screens and a little larger on dense ones, where single pixels cannot be seen.
      const texel = 1 / (NOISE_SIZE * Math.max(1, dpr * 0.75));
      c.u4f("uGrain", texel, texel, this.grainX, this.grainY);
    }
    const waves = this.waves;
    let count = 0;
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      if (!waves.active(i)) continue;
      const o = count * 4;
      this.waveData[o] = view.sx(waves.x[i]) / view.cssW;
      this.waveData[o + 1] = 1 - view.sy(waves.y[i]) / view.cssH;
      this.waveData[o + 2] = waves.radiusAt(i) * k;
      this.waveData[o + 3] = Math.max(1e-4, waves.thickness[i] * k);
      this.waveK[count] = waves.strengthAt(i) * k;
      count++;
    }
    c.u1i("uWaves", count);
    if (count > 0) {
      const lw = c.loc("uWave");
      const lk = c.loc("uWaveK");
      if (lw) gl.uniform4fv(lw, this.waveData);
      if (lk) gl.uniform1fv(lk, this.waveK);
    }
    st.drawFullscreen();
    // The targets must not stay bound for sampling: next frame they are drawn into again.
    st.bindTexture(UNIT_SCENE, null);
    st.bindTexture(UNIT_BLOOM, null);
    st.setBlend(Blend.PREMULT);
  }

  dispose(): void {
    this.scene.dispose();
    for (const t of this.bloom) t.dispose();
    this.streakTarget.dispose();
    this.noise.dispose();
    this.prefilter.dispose();
    this.down.dispose();
    this.up.dispose();
    this.prefilterLite.dispose();
    this.downLite.dispose();
    this.upLite.dispose();
    this.upStreak.dispose();
    this.streak.dispose();
    this.compositeHigh.dispose();
    this.compositeLow.dispose();
  }
}
