/**
 * Post-processing: the HDR scene target, bloom, and the composite that puts
 * the picture on the canvas.
 *
 *   scene (RGBA16F, or RGBA8 on the fallback path)
 *     -> prefilter: 13-tap downsample to 1/2 res + soft-knee threshold
 *     -> downsample chain: 13-tap, each level half the size
 *     -> upsample chain: 9-tap tent, each level added into the next larger
 *        one scaled by `bloomSpread`, so the result is a weighted sum of all
 *        levels (tight glow + wide halo)
 *     -> composite to the default framebuffer:
 *        shockwave distortion, street reflection, chromatic aberration,
 *        scene * exposure + bloom * bloomIntensity + flash,
 *        tone curve, colour grade, vignette, grain, dither
 *
 * Everything that shapes the look is a field of `params` (tune the defaults
 * in `defaultParams` / `gradeFor`); layers drive the transient effects through
 * `shockwave()`, `flash()` and `kick()`.
 *
 * Colour contract: the tone curve is the identity up to `toneKnee`, so with a
 * neutral grade a colour at or below it reaches the screen unchanged (minus
 * vignette, plus grain/dither noise). Above 1 a colour blooms and rolls off
 * to white.
 */
import { STREET_Y } from "@/game/constants";
import type { Quality } from "../../types";
import { FULLSCREEN_VS } from "./core/chunks";
import { Blend, type GLState } from "./core/context";
import type { Program, Programs } from "./core/shader";
import { RenderTarget } from "./core/texture";
import type { GLTheme, Rgb } from "./theme";
import type { View } from "./view";

export const MAX_SHOCKWAVES = 8;
const MAX_BLOOM_LEVELS = 6;

export interface PostParams {
  /** Scene multiplier before bloom and the tone curve. */
  exposure: number;
  /** Brightness (max channel) where bloom starts on a float scene target. */
  bloomThreshold: number;
  /** Same for the RGBA8 fallback, whose scene cannot hold values above 1. */
  bloomThresholdLdr: number;
  /** RGBA8 fallback: multiplies `bloomIntensity` to make up for the energy lost when hot colours were clamped to 1. */
  bloomBoostLdr: number;
  /** Width of the soft knee below the threshold (0 = hard cut). */
  bloomKnee: number;
  /**
   * Total bloom added to the scene, shared between the levels (so the amount
   * of light is the same on any chain length). Thin neon lines need well
   * above 1 to carry a visible wide halo; large hot areas then glow strongly,
   * so keep big surfaces at or below the threshold.
   */
  bloomIntensity: number;
  /** Weight of each bloom level relative to the next sharper one: 1 = all levels equal, below 1 a tighter glow, above 1 a wider haze. */
  bloomSpread: number;
  /** Tone curve: identity below the knee, shoulder to 1 above. */
  toneKnee: number;
  /** How much energy above 1 bleeds into the other channels (hot colours -> white). */
  toneSpill: number;
  /** Colour grade, applied after the tone curve: c = c * gain + lift * (1 - c), then saturation and contrast. Neutral: lift 0, gain 1, 1, 1. */
  gradeLift: Float32Array;
  gradeGain: Float32Array;
  saturation: number;
  contrast: number;
  /** Darkening at the corners (0 = none) and where it starts (0 centre .. 1 corner). */
  vignette: number;
  vignetteStart: number;
  /** Film grain amplitude (display units); off on 'low'. */
  grain: number;
  /** Output dither in 8-bit steps (1 removes banding in dark gradients; 0 = off). */
  dither: number;
  /** Chromatic aberration: channel offset at the screen corner as a fraction of the screen, always on. Off on 'low'. */
  chroma: number;
  /** Extra aberration at full player speed. */
  chromaSpeed: number;
  /** Wet-street mirror below the street line: 0 = off, 1 = a perfect mirror. Off on 'low'. Set by the street layer. */
  reflection: number;
  /** Depth (world units below the street line) over which the reflection fades out. */
  reflectionDepth: number;
  /** Horizontal ripple of the reflection (world units). */
  reflectionRipple: number;
}

function defaultParams(): PostParams {
  return {
    exposure: 1,
    bloomThreshold: 1,
    bloomThresholdLdr: 0.7,
    bloomBoostLdr: 2.5,
    bloomKnee: 0.5,
    bloomIntensity: 3.2,
    bloomSpread: 1.35,
    toneKnee: 0.8,
    toneSpill: 0.25,
    gradeLift: new Float32Array([0, 0, 0]),
    gradeGain: new Float32Array([1, 1, 1]),
    saturation: 1,
    contrast: 1,
    vignette: 0.3,
    vignetteStart: 0.45,
    grain: 0.014,
    dither: 1,
    chroma: 0.0006,
    chromaSpeed: 0.0022,
    reflection: 0,
    reflectionDepth: 260,
    reflectionRipple: 2.5,
  };
}

/**
 * Per-palette colour grade hook: called at every level change with the new
 * theme; write `gradeLift`, `gradeGain`, `saturation`, `contrast`. Neutral for
 * now, so palette colours reach the screen exactly as authored.
 */
function gradeFor(_theme: GLTheme, p: PostParams): void {
  p.gradeLift.fill(0);
  p.gradeGain.fill(1);
  p.saturation = 1;
  p.contrast = 1;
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

/**
 * 13-tap downsample (Jimenez, "Next Generation Post Processing in Call of
 * Duty"): five overlapping 2x2 boxes, each tap itself a bilinear 2x2 average.
 * `TAP(uv)` is the per-tap fetch.
 */
const DOWN13 = /* glsl */ `
vec3 down13(vec2 uv, vec2 px) {
  vec3 a = TAP(uv + px * vec2(-2.0, 2.0));
  vec3 b = TAP(uv + px * vec2(0.0, 2.0));
  vec3 c = TAP(uv + px * vec2(2.0, 2.0));
  vec3 d = TAP(uv + px * vec2(-2.0, 0.0));
  vec3 e = TAP(uv);
  vec3 f = TAP(uv + px * vec2(2.0, 0.0));
  vec3 g = TAP(uv + px * vec2(-2.0, -2.0));
  vec3 h = TAP(uv + px * vec2(0.0, -2.0));
  vec3 i = TAP(uv + px * vec2(2.0, -2.0));
  vec3 j = TAP(uv + px * vec2(-1.0, 1.0));
  vec3 k = TAP(uv + px * vec2(1.0, 1.0));
  vec3 l = TAP(uv + px * vec2(-1.0, -1.0));
  vec3 m = TAP(uv + px * vec2(1.0, -1.0));
  return e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
}
`;

/** Bloom levels in 8-bit targets get a dither so the wide, dim halo does not band. */
const LDR_DITHER = /* glsl */ `
#ifndef HDR
  c = max(dither8(c, gl_FragCoord.xy, 1.0), 0.0);
#endif
`;

/**
 * The threshold is applied to every tap before averaging: a 2 px neon line
 * averaged over the whole footprint first would fall under the threshold and
 * lose its halo.
 */
const PREFILTER_FS = /* glsl */ `
#include <dither>
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;
uniform vec2 uPx;
/** threshold, knee, exposure */
uniform vec3 uBloom;
vec3 bright(vec2 uv) {
  vec3 c = min(texture(uSrc, uv).rgb * uBloom.z, 24.0);
  float br = max(c.r, max(c.g, c.b));
  float soft = clamp(br - uBloom.x + uBloom.y, 0.0, 2.0 * uBloom.y);
  soft = soft * soft / (4.0 * uBloom.y);
  return c * (max(soft, br - uBloom.x) / max(br, 1e-4));
}
#define TAP(uv) bright(uv)
${DOWN13}
void main() {
  vec3 c = down13(vUv, uPx);
  ${LDR_DITHER}
  fragColor = vec4(c, 1.0);
}
`;

const DOWN_FS = /* glsl */ `
#include <dither>
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;
uniform vec2 uPx;
#define TAP(uv) texture(uSrc, uv).rgb
${DOWN13}
void main() {
  vec3 c = down13(vUv, uPx);
  ${LDR_DITHER}
  fragColor = vec4(c, 1.0);
}
`;

const UP_FS = /* glsl */ `
#include <dither>
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;
uniform vec2 uPx;
void main() {
  vec4 d = uPx.xyxy * vec4(1.0, 1.0, -1.0, 0.0);
  vec3 c = texture(uSrc, vUv - d.xy).rgb + texture(uSrc, vUv - d.wy).rgb * 2.0 + texture(uSrc, vUv - d.zy).rgb
    + texture(uSrc, vUv + d.zw).rgb * 2.0 + texture(uSrc, vUv).rgb * 4.0 + texture(uSrc, vUv + d.xw).rgb * 2.0
    + texture(uSrc, vUv + d.zy).rgb + texture(uSrc, vUv + d.wy).rgb * 2.0 + texture(uSrc, vUv + d.xy).rgb;
  c *= 0.0625;
  ${LDR_DITHER}
  fragColor = vec4(c, 1.0);
}
`;

const COMPOSITE_FS = /* glsl */ `
#include <frame>
#include <tone>
#include <dither>
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uScene;
uniform sampler2D uBloomTex;
/** exposure, bloom intensity, tone knee, tone spill */
uniform vec4 uTone;
/** rgb pre-multiplied by the flash amount */
uniform vec3 uFlash;
uniform vec3 uLift;
uniform vec3 uGain;
/** saturation, contrast, vignette strength, vignette start */
uniform vec4 uLook;
/** chroma offset, grain, dither, per-frame noise seed */
uniform vec4 uFx;
/** street line v, strength, 1 / fade depth (v units), ripple (u units) */
uniform vec4 uReflect;
/** Per wave: centre uv, radius, thickness (both in units of the screen height). */
uniform vec4 uWave[${MAX_SHOCKWAVES}];
/** Per wave: displacement in units of the screen height. */
uniform float uWaveK[${MAX_SHOCKWAVES}];
uniform int uWaves;

vec3 sceneAt(vec2 uv) {
  vec3 c = texture(uScene, uv).rgb;
  if (uReflect.y > 0.0 && uv.y < uReflect.x) {
    // Wet street: mirror what is above the street line, fading with depth.
    float depth = uReflect.x - uv.y;
    float fade = max(1.0 - depth * uReflect.z, 0.0);
    float wob = sin(depth * 420.0 + uClock.x * 2.4) * uReflect.w * (0.4 + depth * 6.0);
    vec2 m = vec2(uv.x + wob, uReflect.x + depth);
    if (m.y < 1.0) c += texture(uScene, m).rgb * (uReflect.y * fade * fade);
  }
  return c;
}

void main() {
  vec2 uv = vUv;
  vec2 aspect = vec2(uTarget.x / uTarget.y, 1.0);
  vec2 push = vec2(0.0);
  for (int i = 0; i < ${MAX_SHOCKWAVES}; i++) {
    if (i >= uWaves) break;
    vec2 d = (uv - uWave[i].xy) * aspect;
    float dist = length(d);
    float x = (dist - uWave[i].z) / uWave[i].w;
    push += d / max(dist, 1e-4) * (exp(-x * x) * uWaveK[i]);
  }
  push /= aspect;
  uv -= push;

  vec3 scene;
  vec2 ca = (vUv - 0.5) * uFx.x + push * 0.12;
  if (dot(ca, ca) > 1e-10) {
    scene = vec3(sceneAt(uv + ca).r, sceneAt(uv).g, sceneAt(uv - ca).b);
  } else {
    scene = sceneAt(uv);
  }
  vec3 c = scene * uTone.x + texture(uBloomTex, uv).rgb * uTone.y + uFlash;
  c = toneCurve(c, uTone.z, uTone.w);

  c = c * uGain + uLift * (1.0 - c);
  c = mix(vec3(luma(c)), c, uLook.x);
  c = max(mix(vec3(0.5), c, uLook.y), 0.0);

  vec2 q = (vUv - 0.5) * aspect;
  float corner = length(q) / length(0.5 * aspect);
  c *= 1.0 - uLook.z * smoothstep(uLook.w, 1.0, corner);

  c += (ign(gl_FragCoord.xy + uFx.w) - 0.5) * uFx.y;
  c = dither8(c, gl_FragCoord.xy, uFx.z);
  fragColor = vec4(c, 1.0);
}
`;

export class Post {
  /** The look. Tunable at any time; `setLevel` re-runs the per-palette grade. */
  readonly params: PostParams = defaultParams();
  readonly waves = new Shockwaves();

  private readonly scene: RenderTarget;
  private readonly bloom: RenderTarget[] = [];
  private readonly prefilter: Program;
  private readonly down: Program;
  private readonly up: Program;
  private readonly composite: Program;
  private readonly waveData = new Float32Array(MAX_SHOCKWAVES * 4);
  private readonly waveK = new Float32Array(MAX_SHOCKWAVES);
  private quality: Quality = "high";
  private levels = 0;
  private width = 1;
  private height = 1;
  private flashR = 0;
  private flashG = 0;
  private flashB = 0;
  private flashA = 0;
  private chromaKick = 0;
  private seed = 0;

  constructor(
    private readonly st: GLState,
    programs: Programs,
  ) {
    const format = st.caps.hdr ? "rgba16f" : "rgba8";
    this.scene = new RenderTarget(st, 1, 1, format);
    for (let i = 0; i < MAX_BLOOM_LEVELS; i++) this.bloom.push(new RenderTarget(st, 1, 1, format));
    this.prefilter = programs.create("bloom-prefilter", FULLSCREEN_VS, PREFILTER_FS);
    this.down = programs.create("bloom-down", FULLSCREEN_VS, DOWN_FS);
    this.up = programs.create("bloom-up", FULLSCREEN_VS, UP_FS);
    this.composite = programs.create("composite", FULLSCREEN_VS, COMPOSITE_FS);
    this.prefilter.sampler("uSrc", 0);
    this.down.sampler("uSrc", 0);
    this.up.sampler("uSrc", 0);
    this.composite.sampler("uScene", 0);
    this.composite.sampler("uBloomTex", 1);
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
    // Unused levels shrink to nothing so they hold no memory.
    for (let i = n; i < MAX_BLOOM_LEVELS; i++) this.bloom[i].resize(1, 1);
  }

  setQuality(q: Quality): void {
    if (q === this.quality) return;
    this.quality = q;
    this.resize(this.width, this.height);
  }

  /** New level: per-palette grade, and nothing transient carries over. */
  setLevel(theme: GLTheme): void {
    gradeFor(theme, this.params);
    this.waves.clear();
    this.flashA = 0;
    this.chromaKick = 0;
  }

  /**
   * Expanding ring distortion at a world position. `radius` is where the ring
   * ends up (world units), `strength` the peak displacement (world units),
   * `duration` in seconds, `thickness` the width of the ring (default radius / 4).
   */
  shockwave(x: number, y: number, radius: number, strength = 14, duration = 0.5, thickness = radius * 0.25): void {
    this.waves.spawn(x, y, radius, strength, duration, thickness);
  }

  /** Full-screen additive flash (decays over ~0.3 s). A weaker flash never replaces a stronger one. */
  flash(color: Rgb, amount: number): void {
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
    this.seed = (this.seed + 17.37) % 289;
  }

  /** Bind the scene target and clear it: scene passes draw after this. */
  beginScene(): void {
    this.scene.bind();
    this.st.setBlend(Blend.PREMULT);
    this.st.clear(0, 0, 0, 1);
  }

  /** Bloom, then composite the scene to the canvas (left bound, premultiplied blending on, for the overlay pass). */
  render(view: View, speed: number): void {
    const st = this.st;
    const gl = st.gl;
    const p = this.params;
    const hdr = st.caps.hdr;
    const high = this.quality === "high";
    const n = this.levels;

    st.setBlend(Blend.NONE);
    this.bloom[0].bind();
    st.bindTexture(0, this.scene.tex.handle);
    this.prefilter.u2f("uPx", 1 / this.width, 1 / this.height);
    this.prefilter.u3f("uBloom", hdr ? p.bloomThreshold : p.bloomThresholdLdr, Math.max(1e-4, p.bloomKnee), p.exposure);
    st.drawFullscreen();
    for (let i = 1; i < n; i++) {
      const src = this.bloom[i - 1];
      this.bloom[i].bind();
      st.bindTexture(0, src.tex.handle);
      this.down.u2f("uPx", 1 / src.width, 1 / src.height);
      st.drawFullscreen();
    }
    // Level i ends up as sum over j >= i of spread^(j - i) * level j; `norm` makes the weights sum to 1.
    const spread = Math.max(0, p.bloomSpread);
    let norm = 0;
    for (let i = 0, wgt = 1; i < n; i++, wgt *= spread) norm += wgt;
    st.setBlend(Blend.ADD_SCALED, spread);
    for (let i = n - 2; i >= 0; i--) {
      const src = this.bloom[i + 1];
      this.bloom[i].bind();
      st.bindTexture(0, src.tex.handle);
      this.up.u2f("uPx", 1 / src.width, 1 / src.height);
      st.drawFullscreen();
    }

    st.setBlend(Blend.NONE);
    st.bindFramebuffer(null, this.width, this.height);
    st.bindTexture(0, this.scene.tex.handle);
    st.bindTexture(1, this.bloom[0].tex.handle);
    const c = this.composite;
    c.u4f("uTone", p.exposure, (p.bloomIntensity * (hdr ? 1 : p.bloomBoostLdr)) / norm, p.toneKnee, p.toneSpill);
    c.u3f("uFlash", this.flashR * this.flashA, this.flashG * this.flashA, this.flashB * this.flashA);
    c.u3fv("uLift", p.gradeLift);
    c.u3fv("uGain", p.gradeGain);
    c.u4f("uLook", p.saturation, p.contrast, p.vignette, p.vignetteStart);
    const chroma = high ? p.chroma + p.chromaSpeed * speed * speed + this.chromaKick : this.chromaKick;
    c.u4f("uFx", chroma, high ? p.grain : 0, p.dither, this.seed);

    // Street line and shockwaves from world units to target uv (v up, lengths in screen heights).
    const k = view.zoom / view.cssH;
    const streetV = 1 - view.sy(STREET_Y) / view.cssH;
    const reflect = high && p.reflection > 0 && streetV > 0 ? p.reflection : 0;
    c.u4f("uReflect", streetV, reflect, 1 / Math.max(1e-4, p.reflectionDepth * k), (p.reflectionRipple * view.zoom) / view.cssW);
    const w = this.waves;
    let count = 0;
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      if (!w.active(i)) continue;
      const o = count * 4;
      this.waveData[o] = view.sx(w.x[i]) / view.cssW;
      this.waveData[o + 1] = 1 - view.sy(w.y[i]) / view.cssH;
      this.waveData[o + 2] = w.radiusAt(i) * k;
      this.waveData[o + 3] = Math.max(1e-4, w.thickness[i] * k);
      this.waveK[count] = w.strengthAt(i) * k;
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
    st.bindTexture(0, null);
    st.bindTexture(1, null);
    st.setBlend(Blend.PREMULT);
  }

  dispose(): void {
    this.scene.dispose();
    for (const t of this.bloom) t.dispose();
    this.prefilter.dispose();
    this.down.dispose();
    this.up.dispose();
    this.composite.dispose();
  }
}
