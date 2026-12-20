/**
 * Shared GLSL snippets, pulled into a shader with `#include <name>` (see
 * shader.ts). Each chunk is included at most once per shader stage, and chunks
 * may include other chunks. `VERTEX` / `FRAGMENT` and (when the scene target is
 * float) `HDR` are defined for every shader.
 *
 *   frame      the per-frame uniform block: views, target size, camera, clock, ambient, fog
 *   view       toClip / worldToClip / screenToClip, and fragUv / fragWorld in fragment shaders
 *   light      sceneLight() / lit(): ambient + this frame's light buffer at the fragment
 *   noise      hash11 / hash21 / hash22 / vnoise / fbm
 *   sdf        sdCircle / sdBox / sdRoundBox / sdSegment / sdCover / sdGlow
 *   tone       toneCurve (the display curve) and luma
 *   dither     ign (interleaved gradient noise) and dither8
 *   scene_out  sceneOut(): what every scene-pass fragment shader must return through
 *   batch_frag batchColor(): the sprite batch's shape/texture/light evaluation, for custom batch programs
 */

const frame = /* glsl */ `
layout(std140) uniform Frame {
  /** Play plane: clip.xy = world.xy * uWorld.xy + uWorld.zw. */
  vec4 uWorld;
  /** CSS px (origin top-left, y down): clip.xy = css.xy * uScreen.xy + uScreen.zw. */
  vec4 uScreen;
  /** xy = scene target size in device px, zw = 1 / size. */
  vec4 uTarget;
  /** xy = camera world position, z = zoom (CSS px per world unit), w = device px per world unit. */
  vec4 uCamera;
  /** x = time in s (wraps every 2 h), y = dt in s, z = smoothed player speed 0..1, w = 1 on 'high' quality, 0 on 'low'. */
  vec4 uClock;
  /** Visible play-plane rectangle: x0, y0, x1, y1 (world units, y down). */
  vec4 uVisible;
  /** rgb = ambient light colour. */
  vec4 uAmbient;
  /** rgb = fog colour of the day's weather, a = fog density 0..1. */
  vec4 uFog;
};
`;

const view = /* glsl */ `
#include <frame>
/** Apply a view transform (xy scale, zw offset) as produced by View. */
vec4 toClip(vec2 p, vec4 v) { return vec4(p * v.xy + v.zw, 0.0, 1.0); }
vec4 worldToClip(vec2 p) { return toClip(p, uWorld); }
vec4 screenToClip(vec2 css) { return toClip(css, uScreen); }
#ifdef FRAGMENT
/** 0..1 over the scene target, origin bottom-left. */
vec2 fragUv() { return gl_FragCoord.xy * uTarget.zw; }
/** Play-plane world position under this fragment. */
vec2 fragWorld() { return (fragUv() * 2.0 - 1.0 - uWorld.zw) / uWorld.xy; }
#endif
`;

const light = /* glsl */ `
#include <frame>
uniform sampler2D uLightTex;
/** Ambient + all lights of this frame at a target uv (0..1). */
vec3 sceneLightAt(vec2 uv) { return texture(uLightTex, uv).rgb * LIGHT_RANGE; }
#ifdef FRAGMENT
vec3 sceneLight() { return sceneLightAt(gl_FragCoord.xy * uTarget.zw); }
/** Albedo under the scene light; amount 0 = unlit (emissive), 1 = fully lit. */
vec3 lit(vec3 albedo, float amount) { return albedo * mix(vec3(1.0), sceneLight(), amount); }
#endif
`;

const noise = /* glsl */ `
float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}
float hash21(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
vec2 hash22(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy);
}
/** Value noise, 0..1, one cell per unit. */
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
/** 4 octaves of value noise, 0..~0.94. */
float fbm(vec2 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + 17.1;
    a *= 0.5;
  }
  return s;
}
`;

const sdf = /* glsl */ `
float sdCircle(vec2 p, float r) { return length(p) - r; }
float sdBox(vec2 p, vec2 halfSize) {
  vec2 d = abs(p) - halfSize;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}
float sdRoundBox(vec2 p, vec2 halfSize, float r) { return sdBox(p, halfSize - r) - r; }
float sdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
}
/** Coverage of a signed distance: 1 inside, 0 outside, over a ramp w wide centred on the edge (w = one pixel in the distance's units anti-aliases). */
float sdCover(float d, float w) { return clamp(0.5 - d / w, 0.0, 1.0); }
/** Soft quadratic falloff reaching 0 at distance r outside the shape. */
float sdGlow(float d, float r) {
  float g = clamp(1.0 - d / r, 0.0, 1.0);
  return g * g;
}
`;

const tone = /* glsl */ `
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
/**
 * Display curve. Identity up to knee, exponential shoulder towards 1 above it.
 * Energy above 1 spills into the other channels first, so a saturated colour
 * driven hot rolls off to white instead of clipping to a flat primary.
 */
vec3 toneCurve(vec3 c, float knee, float spill) {
  vec3 over = max(c - 1.0, 0.0);
  c += (over.r + over.g + over.b - over) * spill;
  float span = 1.0 - knee;
  return min(c, knee) + span * (1.0 - exp(-max(c - knee, 0.0) / span));
}
`;

const dither = /* glsl */ `
/** Interleaved gradient noise: 0..1, stable per pixel, no texture. */
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
/** Triangular dither of +-amount 8-bit steps: breaks up banding in dark gradients. */
vec3 dither8(vec3 c, vec2 fragCoord, float amount) {
  float u = ign(fragCoord) * 2.0 - 1.0;
  return c + sign(u) * (1.0 - sqrt(1.0 - abs(u))) * (amount / 255.0);
}
`;

const sceneOut = /* glsl */ `
#include <tone>
/**
 * Final colour of a scene-pass fragment (premultiplied, may exceed 1).
 * With a float scene target it is stored as is; on the RGBA8 fallback nothing
 * above 1 survives, so hot colours take the display curve here instead.
 */
#ifdef HDR
vec4 sceneOut(vec4 c) { return c; }
#else
vec4 sceneOut(vec4 c) { return vec4(toneCurve(c.rgb, 0.8, 0.25), c.a); }
#endif
`;

const batchFrag = /* glsl */ `
#include <light>
in vec2 vUv;
in vec4 vColor;
in vec2 vShape;
flat in vec2 vMode;
uniform sampler2D uTex;
/** The batch's standard result: premultiplied colour * texture or shape coverage, lit when asked. */
vec4 batchColor() {
  vec4 c = vColor;
  int shape = int(vMode.x + 0.5);
  vec2 dx = dFdx(vUv);
  vec2 dy = dFdy(vUv);
  if (shape == 0) {
    c *= textureGrad(uTex, vUv, dx, dy);
  } else if (shape == 4) {
    float d = length(vUv);
    c *= clamp((1.0 - d) / vShape.y, 0.0, 1.0) * clamp((d - vShape.x) / vShape.y, 0.0, 1.0);
  } else if (shape >= 2) {
    float d = length(vec2(max(abs(vUv.x) - vShape.x, 0.0), vUv.y));
    c *= shape == 2 ? clamp((1.0 - d) / vShape.y, 0.0, 1.0) : pow(max(1.0 - d, 0.0), vShape.y);
  }
  if (vMode.y > 0.0) c.rgb *= mix(vec3(1.0), sceneLight(), vMode.y);
  return c;
}
`;

export const CHUNKS: Record<string, string> = {
  frame,
  view,
  light,
  noise,
  sdf,
  tone,
  dither,
  scene_out: sceneOut,
  batch_frag: batchFrag,
};

/** Vertex stage for a full-screen pass drawn with `GLState.drawFullscreen()`; `vUv` is 0..1, origin bottom-left. */
export const FULLSCREEN_VS = /* glsl */ `
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/**
 * The sprite batch's vertex stage. A custom batch program pairs it with its
 * own fragment stage (which usually starts from `#include <batch_frag>`).
 */
export const BATCH_VS = /* glsl */ `
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec4 aMode;
layout(location = 4) in float aGain;
layout(location = 5) in vec2 aShape;
uniform vec4 uView;
out vec2 vUv;
out vec4 vColor;
out vec2 vShape;
flat out vec2 vMode;
void main() {
  vec4 c = aColor.bgra;
  // Premultiplied; "additive" removes the alpha that would occlude what is behind.
  vColor = vec4(c.rgb * (aGain * c.a), c.a * (1.0 - aMode.x));
  vUv = aUv;
  vShape = aShape;
  vMode = vec2(aMode.z * 255.0, aMode.y);
  gl_Position = vec4(aPos * uView.xy + uView.zw, 0.0, 1.0);
}
`;

export const BATCH_FS = /* glsl */ `
#include <batch_frag>
#include <scene_out>
out vec4 fragColor;
void main() {
  fragColor = sceneOut(batchColor());
}
`;
