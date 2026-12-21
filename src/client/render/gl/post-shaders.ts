/**
 * GLSL for post.ts: the bloom chain (prefilter, downsample, streak, upsample)
 * and the composite. All of them are full-screen passes (`FULLSCREEN_VS`).
 *
 * Texel sizes are always passed in (`uPx` = one texel of the *source*), so the
 * chain is right at odd sizes, where a level is not exactly half the one above.
 */

/** Shockwave slots (also the size of the composite's uniform arrays). */
export const MAX_SHOCKWAVES = 8;
/** Taps on each side of the centre in the streak pass. */
export const STREAK_TAPS = 16;
/** Spacing of the streak taps in source texels (3: every tap is a bilinear pair, and a blurred source cannot bead between them). */
export const STREAK_STEP = 3;
/** Perspective of the wet road below the street line, per world unit of depth (the street layer draws its road with the same figure). */
const ROAD_PERSPECTIVE = 0.0056;

/**
 * Triangular dither, -1..1 (in 8-bit steps once divided by 255): interleaved
 * gradient noise pushed through the inverse CDF of a triangular distribution.
 * One noise value per pixel, zero mean, and the quantized result is linear in
 * the input, which is what removes banding. (The `dither` chunk's `dither8`
 * subtracts two IGN samples that are a fixed phase apart, so its "triangle" is
 * a two-valued offset: it biases by +0.4 steps and leaves the bands in place.)
 * Needs `#include <dither>` for `ign`.
 */
export const TRI_DITHER = /* glsl */ `
float triDither(vec2 fragCoord) {
  float u = ign(fragCoord) * 2.0 - 1.0;
  return sign(u) * (1.0 - sqrt(1.0 - abs(u)));
}
`;

/**
 * RGBA8 fallback: bloom levels are stored times this, so the little range a
 * thresholded 8-bit scene has (at most ~0.3) uses most of the 8 bits. The
 * composite divides it out again.
 */
export const LDR_BLOOM_SCALE = 3;

/**
 * Bloom levels in 8-bit targets get a dither so the wide, dim halo does not
 * band. White noise here, not IGN: the composite multiplies bloom several
 * times over, and amplified IGN shows as diagonal hatching where amplified
 * white noise is just grain.
 */
const LDR_DITHER = /* glsl */ `
#ifndef HDR
  float ldrNoise = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 2.0 - 1.0;
  c = max(c + sign(ldrNoise) * (1.0 - sqrt(1.0 - abs(ldrNoise))) / 255.0, 0.0);
#endif
`;

/**
 * First downsample, to half resolution: 13 taps (Jimenez, "Next Generation
 * Post Processing in Call of Duty": a centre 2x2 box and four overlapping
 * corner boxes, every tap a bilinear 2x2 average).
 *
 * The threshold is applied to every tap before anything is averaged: a 2 px
 * neon line averaged over the whole footprint first would fall under it and
 * lose its halo. Nothing at or below the threshold passes (so palette colours
 * at gain 1 never bloom); above it the response eases in over 2 * knee. On the
 * RGBA8 fallback nothing is above 1, so "hot" is read from brightness and
 * whiteness together (see `bright`).
 *
 * The five boxes are then combined with Karis weights (1 / (1 + k * brightness)):
 * one very hot box cannot own the result, which is what makes small hot things
 * shimmer as they cross the pixel grid.
 *
 * LITE ('low' quality) is the same idea with 5 fetches: the centre 2x2 box at
 * half weight plus the four 2x2 boxes around it (together the 4x4 footprint
 * of a plain box downsample, weighted towards its middle). The bloom chain is
 * most of what a frame costs a weak GPU, in samples per pixel: on 'low' the
 * three LITE filters cut it from about 9 to about 5.
 */
export const PREFILTER_FS = /* glsl */ `
#include <dither>
${TRI_DITHER}
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;
uniform vec2 uPx;
/** threshold, knee, exposure, Karis strength */
uniform vec4 uBloom;
vec3 bright(vec2 uv) {
  vec3 c = min(texture(uSrc, uv).rgb * uBloom.z, 16.0);
  float br = max(c.r, max(c.g, c.b));
#ifndef HDR
  // 8-bit scene: hot colours arrive already rolled off to white, palette colours at gain 1 arrive saturated and
  // almost as bright. Whiteness is what tells them apart, so a saturated colour counts as dimmer than it is.
  br *= mix(0.75, 1.0, smoothstep(0.3, 0.9, min(c.r, min(c.g, c.b))));
#endif
  float over = max(br - uBloom.x, 0.0);
  float knee2 = 2.0 * uBloom.y;
  float amount = over < knee2 ? over * over / (2.0 * knee2) : over - uBloom.y;
  return c * (amount / max(br, 1e-4));
}
float karis(vec3 c) { return 1.0 / (1.0 + uBloom.w * max(c.r, max(c.g, c.b))); }
void main() {
  vec2 px = uPx;
#ifdef LITE
  // 'low': the centre box and the four boxes around it, 5 fetches instead of 13 (see the header of this constant).
  vec3 c = bright(vUv) * 0.5
    + (bright(vUv + px * vec2(-1.0, 1.0)) + bright(vUv + px * vec2(1.0, 1.0)) + bright(vUv + px * vec2(-1.0, -1.0)) + bright(vUv + px * vec2(1.0, -1.0))) * 0.125;
#else
  vec3 a = bright(vUv + px * vec2(-2.0, 2.0));
  vec3 b = bright(vUv + px * vec2(0.0, 2.0));
  vec3 c0 = bright(vUv + px * vec2(2.0, 2.0));
  vec3 d = bright(vUv + px * vec2(-2.0, 0.0));
  vec3 e = bright(vUv);
  vec3 f = bright(vUv + px * vec2(2.0, 0.0));
  vec3 g = bright(vUv + px * vec2(-2.0, -2.0));
  vec3 h = bright(vUv + px * vec2(0.0, -2.0));
  vec3 i = bright(vUv + px * vec2(2.0, -2.0));
  vec3 j = bright(vUv + px * vec2(-1.0, 1.0));
  vec3 k = bright(vUv + px * vec2(1.0, 1.0));
  vec3 l = bright(vUv + px * vec2(-1.0, -1.0));
  vec3 m = bright(vUv + px * vec2(1.0, -1.0));
  vec3 g0 = (j + k + l + m) * 0.25;
  vec3 g1 = (a + b + d + e) * 0.25;
  vec3 g2 = (b + c0 + e + f) * 0.25;
  vec3 g3 = (d + e + g + h) * 0.25;
  vec3 g4 = (e + f + h + i) * 0.25;
  float w0 = 0.5 * karis(g0);
  float w1 = 0.125 * karis(g1);
  float w2 = 0.125 * karis(g2);
  float w3 = 0.125 * karis(g3);
  float w4 = 0.125 * karis(g4);
  vec3 c = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
#endif
#ifndef HDR
  c *= ${LDR_BLOOM_SCALE.toFixed(1)};
#endif
  ${LDR_DITHER}
  fragColor = vec4(c, 1.0);
}
`;

/**
 * Every further downsample: the same 13 taps, plainly weighted. `uFlood`
 * compresses the result where it is bright. Only a large hot area is still
 * bright after several halvings (a thin line or a small core has long been
 * averaged away), so this takes energy out of the wide haze exactly when a
 * big surface would otherwise flood the screen with it. LITE: 5 taps.
 */
export const DOWN_FS = /* glsl */ `
#include <dither>
${TRI_DITHER}
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;
uniform vec2 uPx;
uniform float uFlood;
#define TAP(o) texture(uSrc, vUv + uPx * o).rgb
void main() {
#ifdef LITE
  vec3 c = TAP(vec2(0.0)) * 0.5
    + (TAP(vec2(-1.0, 1.0)) + TAP(vec2(1.0, 1.0)) + TAP(vec2(-1.0, -1.0)) + TAP(vec2(1.0, -1.0))) * 0.125;
#else
  vec3 c = TAP(vec2(0.0)) * 0.125
    + (TAP(vec2(-2.0, 2.0)) + TAP(vec2(2.0, 2.0)) + TAP(vec2(-2.0, -2.0)) + TAP(vec2(2.0, -2.0))) * 0.03125
    + (TAP(vec2(0.0, 2.0)) + TAP(vec2(-2.0, 0.0)) + TAP(vec2(2.0, 0.0)) + TAP(vec2(0.0, -2.0))) * 0.0625
    + (TAP(vec2(-1.0, 1.0)) + TAP(vec2(1.0, 1.0)) + TAP(vec2(-1.0, -1.0)) + TAP(vec2(1.0, -1.0))) * 0.125;
#endif
  c /= 1.0 + uFlood * max(c.r, max(c.g, c.b));
  ${LDR_DITHER}
  fragColor = vec4(c, 1.0);
}
`;

/**
 * Anamorphic streak: a long horizontal smear of the hottest part of a sharp
 * bloom level, into a target a quarter as wide. The weights have a narrow
 * core and a long tail that reaches zero at the last tap.
 */
export const STREAK_FS = /* glsl */ `
#include <dither>
${TRI_DITHER}
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;
/** x = tap spacing (u), y = brightness where the streak starts, z = 1 / (range to full strength), w = tint towards white */
uniform vec4 uStreak;
vec3 hot(float du) {
  vec3 c = texture(uSrc, vec2(vUv.x + du, vUv.y)).rgb;
  float k = clamp((max(c.r, max(c.g, c.b)) - uStreak.y) * uStreak.z, 0.0, 1.0);
  return c * (k * k);
}
void main() {
  vec3 c = hot(0.0);
  float total = 1.0;
  for (int i = 1; i <= ${STREAK_TAPS}; i++) {
    float x = float(i) / float(${STREAK_TAPS + 1});
    float w = (1.0 - x * x) * (1.0 - x * x) / (1.0 + 36.0 * x * x);
    float du = float(i) * uStreak.x;
    c += (hot(du) + hot(-du)) * w;
    total += 2.0 * w;
  }
  c /= total;
  c = mix(c, vec3(dot(c, vec3(0.3333))), uStreak.w);
  ${LDR_DITHER}
  fragColor = vec4(c, 1.0);
}
`;

/**
 * Upsample: 9-tap tent of the smaller level, blended into the larger one by
 * the fixed-function blend (`dst += src * k`). With STREAK the streak target
 * rides along on the last step. LITE: 4 taps.
 */
export const UP_FS = /* glsl */ `
#include <dither>
${TRI_DITHER}
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;
uniform vec2 uPx;
#ifdef STREAK
uniform sampler2D uStreakTex;
uniform float uStreakK;
#endif
void main() {
#ifdef LITE
  // Four bilinear taps on the diagonals: nearly the tent below (a little tighter) for 4 fetches instead of 9.
  vec2 h = uPx * 0.75;
  vec3 c = (texture(uSrc, vUv + vec2(-h.x, -h.y)).rgb + texture(uSrc, vUv + vec2(h.x, -h.y)).rgb
    + texture(uSrc, vUv + vec2(-h.x, h.y)).rgb + texture(uSrc, vUv + h).rgb) * 0.25;
#else
  vec4 d = uPx.xyxy * vec4(1.0, 1.0, -1.0, 0.0);
  vec3 c = texture(uSrc, vUv - d.xy).rgb + texture(uSrc, vUv - d.wy).rgb * 2.0 + texture(uSrc, vUv - d.zy).rgb
    + texture(uSrc, vUv + d.zw).rgb * 2.0 + texture(uSrc, vUv).rgb * 4.0 + texture(uSrc, vUv + d.xw).rgb * 2.0
    + texture(uSrc, vUv + d.zy).rgb + texture(uSrc, vUv + d.wy).rgb * 2.0 + texture(uSrc, vUv + d.xy).rgb;
  c *= 0.0625;
#endif
#ifdef STREAK
  c += texture(uStreakTex, vUv).rgb * uStreakK;
#endif
  ${LDR_DITHER}
  fragColor = vec4(c, 1.0);
}
`;

/**
 * Composite to the canvas. Order:
 *   shockwave refraction (uv) -> scene with chromatic split -> wet-street
 *   mirror -> exposure + bloom + flash -> tone curve -> grade (split tone,
 *   vibrance, filmic contrast) -> fall pulse -> vignette -> grain -> dither.
 *
 * HIGH adds the mirror, the grain and the noise texture they share. Taps per
 * pixel: 2 over most of the screen (scene + bloom), 4 at its outer edge and
 * wherever speed, a kick or a shockwave split the channels by a third of a
 * pixel or more, 4 more below the street line plus two noise taps.
 */
export const COMPOSITE_FS = /* glsl */ `
#include <frame>
#include <tone>
#include <dither>
${TRI_DITHER}
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uScene;
uniform sampler2D uBloomTex;
/** exposure, bloom scale, tone knee, tone spill */
uniform vec4 uTone;
/** rgb pre-multiplied by the flash amount */
uniform vec3 uFlash;
uniform vec3 uLift;
uniform vec3 uGain;
/** saturation, contrast, vignette strength, vignette start (squared) */
uniform vec4 uLook;
/** contrast pivot, vibrance, fall pulse 0..1, shockwave rim gain */
uniform vec4 uLook2;
/** danger red pre-multiplied by the fall pulse */
uniform vec3 uFall;
/** x = chromatic offset at the corners (grows with the square of the distance), y = grain, z = dither, w = uniform chromatic offset (kick) */
uniform vec4 uFx;
/** Per wave: centre uv, radius, thickness (both in units of the screen height). */
uniform vec4 uWave[${MAX_SHOCKWAVES}];
/** Per wave: displacement in units of the screen height. */
uniform float uWaveK[${MAX_SHOCKWAVES}];
uniform int uWaves;

#ifdef HIGH
/** r = smooth tiling noise, g = white noise */
uniform sampler2D uNoiseTex;
/** street line v, strength, 1 / fade depth (v units), ripple (u units) */
uniform vec4 uReflect;
/** camera world x, world units per u, world units per v, time (s) */
uniform vec4 uRoad;
/** xy = grain uv per fragment, zw = this frame's grain offset */
uniform vec4 uGrain;

/**
 * Wet street: the city mirrored about the street line. One tap is the true
 * mirror image; two more, jittered up and down the mirrored column, smear
 * every light into the long vertical streak of a wet road, and the bloom
 * picture adds the glossy halo. Ripples shift thin horizontal slivers (wider
 * as the road comes towards the camera), puddles decide where it is a mirror
 * and where only a sheen.
 */
vec3 mirrorTap(float x, float depth, float k) {
  float y = uReflect.x + depth * k;
  return min(textureLod(uScene, vec2(x, y), 0.0).rgb, 3.0) * clamp((1.0 - y) * 16.0, 0.0, 1.0);
}
vec3 reflection(vec2 uv) {
  float depth = uReflect.x - uv.y;
  float dw = depth * uRoad.z;
  float fade = max(1.0 - depth * uReflect.z, 0.0);
  float rx = uRoad.x + (uv.x - 0.5) * uRoad.y / (1.0 + ${ROAD_PERSPECTIVE} * dw);
  float n = textureLod(uNoiseTex, vec2(rx * 0.0009, dw * 0.045 - uRoad.w * 0.05), 0.0).r;
  float pool = textureLod(uNoiseTex, vec2(rx * 0.00027 + 0.37, dw * 0.0034 + 0.11), 0.0).r;
  float wob = (n - 0.5) * uReflect.w * (0.6 + dw * 0.012);
  float x = uv.x + wob;
  float jit = ign(gl_FragCoord.xy);
  vec3 image = mirrorTap(x, depth, 1.0) * 0.5
    + mirrorTap(x, depth, 0.45 + 0.5 * jit) * 0.27
    + mirrorTap(x, depth, 1.05 + 0.95 * jit) * 0.23;
  vec3 gloss = textureLod(uBloomTex, vec2(uv.x + wob * 0.5, uReflect.x + depth * 0.6), 0.0).rgb * uTone.y;
  float mirror = mix(0.45, 1.0, smoothstep(0.38, 0.62, pool));
  return (image * (uTone.x * mirror) + gloss * 0.5) * (uReflect.y * fade * fade);
}
#endif

void main() {
  vec2 uv = vUv;
  vec2 aspect = vec2(uTarget.x / uTarget.y, 1.0);
  vec2 push = vec2(0.0);
  float rim = 0.0;
  for (int i = 0; i < ${MAX_SHOCKWAVES}; i++) {
    if (i >= uWaves) break;
    vec2 d = (uv - uWave[i].xy) * aspect;
    float dist = length(d);
    float x = (dist - uWave[i].z) / uWave[i].w;
    float e = exp(-x * x) * uWaveK[i];
    push += d / max(dist, 1e-4) * e;
    rim += e;
  }
  push /= aspect;
  uv -= push;

  // Chromatic split: nothing in the middle of the screen, growing with the square of the distance to it,
  // plus the uniform kick and the refraction ring's own dispersion.
  vec2 q = vUv - 0.5;
  float r2 = dot(q, q) * 2.0;
  vec2 ca = q * (r2 * uFx.x + uFx.w) + push * 0.16;
  vec3 scene;
  // Only where the channels part by a third of a pixel or more: at rest that is the outer edge of the frame
  // (about a fifth of it), not the four fifths a "not zero" test paid two extra fetches on for nothing visible.
  vec2 cpx = ca * uTarget.xy;
  if (dot(cpx, cpx) > 0.1) {
    scene = vec3(textureLod(uScene, uv + ca, 0.0).r, textureLod(uScene, uv, 0.0).g, textureLod(uScene, uv - ca, 0.0).b);
  } else {
    scene = textureLod(uScene, uv, 0.0).rgb;
  }
  // A pixel that is bright itself takes less of the bloom: glowing panels keep their hue instead of whitening under
  // their own halo, and a large soft glow (a ring burst over a bright sky) stays a glow instead of filling in to a
  // white ball. A thin line loses nothing that shows: its halo lies beside it, where the scene is dark.
  float self = max(scene.r, max(scene.g, scene.b)) * uTone.x;
#ifdef HDR
  float keep = 1.0 - 0.74 * smoothstep(0.85, 2.1, self);
#else
  float keep = 1.0 - 0.8 * smoothstep(0.75, 0.98, self);
#endif
  vec3 c = scene * uTone.x + textureLod(uBloomTex, uv, 0.0).rgb * (uTone.y * keep);
#ifdef HIGH
  if (uReflect.y > 0.0 && uv.y < uReflect.x) c += reflection(uv);
#endif
  // The refraction ring gathers light on its crest.
  c *= 1.0 + rim * uLook2.w;
  // A flash mostly multiplies, so what is lit pops in the flash colour while the blacks stay black;
  // the additive part is small and stronger towards the edges of the frame.
  c += uFlash * (0.2 + 0.5 * r2) + c * uFlash * 1.5;
  c = toneCurve(c, uTone.z, uTone.w);

  // Grade. Split tone: highlights take the gain tint, shadows the lift tint.
  float l = luma(c);
  c *= 1.0 + (uGain - 1.0) * l;
  c += uLift * ((1.0 - l) * (1.0 - l));
  // Saturation; vibrance only reaches muted colours, so neon keeps its hue and does not clip.
  l = luma(c);
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float sat = (mx - mn) / max(mx, 1e-3);
  c = mix(vec3(l), c, uLook.x + uLook2.y * (1.0 - sat));
  // Filmic contrast: an S-curve through (0, 0), the pivot and (1, 1), applied as one scale so hue and saturation are
  // kept. It is driven by the brightest channel, not luminance: a pure blue or red neon is "bright" and must not be
  // pulled down with the shadows.
  float p = uLook2.x;
  float v = clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0);
  float lo = step(v, p);
  float x = clamp(mix((1.0 - v) / (1.0 - p), v / p, lo), 1e-4, 1.0);
  float y = pow(x, uLook.y);
  c *= mix(1.0 - (1.0 - p) * y, p * y, lo) / max(v, 1e-4);

  // Fall: the danger red closes in from the edges (the desaturation is folded into uLook.x).
  c += uFall * (r2 * r2 + 0.06);

  c *= 1.0 - uLook.z * smoothstep(uLook.w, 1.0, r2);
  c = max(c, 0.0);

#ifdef HIGH
  // Film grain: white noise through a bilinear filter, a new offset every frame, quieter in the highlights.
  float grain = textureLod(uNoiseTex, gl_FragCoord.xy * uGrain.xy + uGrain.zw, 0.0).g - 0.5;
  c += grain * uFx.y * (1.0 - 0.65 * min(luma(c), 1.0));
#endif
  c += triDither(gl_FragCoord.xy) * (uFx.z / 255.0);
  fragColor = vec4(c, 1.0);
}
`;
