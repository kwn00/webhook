/**
 * GLSL of the backdrop (see backdrop.ts).
 *
 * PLANE: one skyline plane. A quad over the visible part of the plane samples
 * the baked strip (backdrop-bake.ts: R coverage, G shade, B window light,
 * A window colour pick) and outputs, premultiplied, the silhouette plus the
 * mist that hangs between this plane and whatever is behind it. One draw, one
 * or two texture fetches per pixel.
 *
 * MEGA: megastructures as instanced tapered slabs, shaped in the fragment
 * shader so their edges stay crisp at any resolution without a texture.
 *
 * `LOW` drops the mist noise, the window life and the megastructure lights.
 */

export const PLANE_VS = /* glsl */ `
layout(location = 0) in vec2 aCorner;
uniform vec4 uView;
uniform vec4 uRect;
out vec2 vP;
void main() {
  vP = mix(uRect.xy, uRect.zw, aCorner);
  gl_Position = vec4(vP * uView.xy + uView.zw, 0.0, 1.0);
}
`;

/**
 * uP: [0] 1 / tile width, strip top y, 1 / strip height, texels per plane unit
 *     [1] body rgb, lowest v            [2] rim rgb, highest v
 *     [3] mist rgb, mist density        [4] window colour 0, window gain
 *     [5] window colour 1, mist top y   [6] window colour 2, 1 / mist height
 *     [7] haze start y, 1 / haze height, haze amount, lightning rim
 * uDyn: lightning 0..1, device px per plane unit, mist drift (plane units), unused
 */
export const PLANE_FS = /* glsl */ `
#include <frame>
#include <noise>
#include <scene_out>
in vec2 vP;
out vec4 fragColor;
uniform sampler2D uTex;
uniform sampler2D uNoise;
uniform vec4 uP[8];
uniform vec4 uDyn;
uniform vec3 uFlashCol;
void main() {
  vec2 uv = vec2(vP.x * uP[0].x, clamp((vP.y - uP[0].y) * uP[0].z, uP[1].w, uP[2].w));
  vec4 t = texture(uTex, uv);
  // The strip is usually magnified a little: steepen the coverage ramp so roof lines stay crisp instead of bilinear-soft.
  float e = clamp(0.5 * uP[0].w / uDyn.y, 0.2, 0.5);
  float cov = clamp((t.r - 0.5) / (2.0 * e) + 0.5, 0.0, 1.0);
  float shade = t.g / max(t.r, 0.3);
  vec3 body = mix(uP[1].rgb, uP[2].rgb, shade);
  // Lightning comes from behind: faces stay dark, only the sky-lit rims catch it.
  body += uFlashCol * (uDyn.x * uP[7].w * (0.06 + shade * shade));

  float w = t.b;
#ifndef LOW
  // Life: rooms switch off and on now and then, a rare one buzzes.
  vec2 cell = floor(vP / vec2(13.0, 17.0));
  float h = hash21(cell);
  float cyc = fract(h * 9.0 + uClock.x * (0.004 + 0.009 * h));
  w *= 1.0 - 0.8 * (smoothstep(0.84, 0.846, cyc) - smoothstep(0.994, 1.0, cyc));
  if (h > 0.985) w *= 0.55 + 0.45 * sin(uClock.x * 29.0 + h * 90.0);
#endif
  vec3 wc = t.a < 0.25 ? uP[4].rgb : (t.a < 0.75 ? uP[5].rgb : uP[6].rgb);

  // Height haze: the lower a floor, the more air (and weather) in front of it.
  float hz = clamp((vP.y - uP[7].x) * uP[7].y, 0.0, 1.0);
  hz = hz * (2.0 - hz) * uP[7].z;
  vec3 c = mix(body + wc * (w * uP[4].w), uP[3].rgb, hz);

  // Mist between this plane and the one behind it, thickening downwards and drifting.
  float m = clamp((vP.y - uP[5].w) * uP[6].w, 0.0, 1.0);
  m = m * m * (3.0 - 2.0 * m) * uP[3].w;
#ifndef LOW
  float n = texture(uNoise, vec2(vP.x + uDyn.z, vP.y * 2.4) * 0.00042).r;
  m *= 0.55 + 0.9 * n;
#endif
  m = min(m, 0.94) * (1.0 - cov);
  vec3 mist = uP[3].rgb + uFlashCol * (uDyn.x * 0.1);
  fragColor = sceneOut(vec4(c * cov + mist * m, cov + m));
}
`;

/** Instance: aA = centre x, top y, bottom y, seed; aB = half width at the top, at the bottom, fade length at the top, shade. */
export const MEGA_VS = /* glsl */ `
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aA;
layout(location = 2) in vec4 aB;
uniform vec4 uView;
out vec2 vP;
flat out vec4 vA;
flat out vec4 vB;
void main() {
  float hw = max(aB.x, aB.y) + 3.0;
  vP = vec2(aA.x + (aCorner.x * 2.0 - 1.0) * hw, mix(aA.y, aA.z, aCorner.y));
  vA = aA;
  vB = aB;
  gl_Position = vec4(vP * uView.xy + uView.zw, 0.0, 1.0);
}
`;

/** uDyn: lightning 0..1, plane units per device px, light amount, opacity. */
export const MEGA_FS = /* glsl */ `
#include <frame>
#include <noise>
#include <sdf>
#include <scene_out>
in vec2 vP;
flat in vec4 vA;
flat in vec4 vB;
out vec4 fragColor;
uniform vec3 uBody;
uniform vec3 uRim;
uniform vec3 uLight;
uniform vec4 uDyn;
void main() {
  float v = clamp((vP.y - vA.y) / (vA.z - vA.y), 0.0, 1.0);
  float hw = mix(vB.x, vB.y, v);
  float dx = vP.x - vA.x;
  float cov = sdCover(abs(dx) - hw, uDyn.y);
  // Tops dissolve into the cloud.
  float fade = smoothstep(0.0, 1.0, (vP.y - vA.y) / max(vB.z, 1.0));
  float side = dx / max(hw, 1.0);
  // Form: the sun/moon side catches light, the other sinks into the haze; ribs break up the face.
  float rib = step(0.5, fract(dx / 26.0 + vA.w * 7.0));
  float sh = vB.w + 0.34 * smoothstep(0.62, 1.0, side) + 0.03 * rib - 0.1 * (1.0 - smoothstep(-1.0, -0.4, side));
  // Floor bands: thin dark lines every few dozen units give the slab its scale.
  sh -= 0.035 * step(0.86, fract(vP.y / 44.0 + vA.w * 3.0));
  vec3 c = mix(uBody, uRim, clamp(sh, 0.0, 1.0));
  c += uRim * (uDyn.x * 0.22);
#ifndef LOW
  // Sparse lights: a few lit cells and dashed deck lines every couple of hundred units.
  vec2 g = vec2(dx, vP.y) / vec2(9.0, 13.0);
  vec2 id = floor(g);
  float h = hash21(id + vA.w * 113.0);
  vec2 q = abs(fract(g) - 0.5);
  float cellLight = step(0.964, h) * (1.0 - smoothstep(0.14, 0.32, max(q.x, q.y * 1.2)));
  float deckY = abs(fract(vP.y / 170.0 + vA.w) - 0.5) * 170.0;
  float deck = (1.0 - smoothstep(0.5, 1.7, deckY)) * step(0.4, fract(h * 3.0 + id.x * 0.37));
  c += uLight * ((cellLight * (0.45 + 0.55 * fract(h * 41.0)) + deck * 0.2) * uDyn.z * smoothstep(0.0, 0.4, v));
#endif
  float a = cov * fade * uDyn.w;
  fragColor = sceneOut(vec4(c * a, a));
}
`;
