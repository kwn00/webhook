/**
 * GPU side of the particle system: the instanced program that draws every
 * particle shape, and the small cloud texture soft puffs are cut from.
 *
 * One unit quad per particle (see particles-pool.ts for the record). The
 * vertex stage orients and sizes it and samples the light buffer once per
 * particle (lit puffs take the colour of the neon they drift through); the
 * fragment stage evaluates the shape:
 *
 *   0 glow    soft dot, p0 = falloff exponent
 *   1 streak  capsule along the axis, soft across; p0 = 0 comet (bright head, tail fading to p1) / 1 fading at both ends
 *   2 puff    cloud texture (p0 = variant 0..3) inside a soft disc
 *   3 box     anti-aliased quad; p0 = 1 cuts it to a triangle (shards)
 *   4 ring    anti-aliased band between radius p0 and 1 of the (possibly squashed) quad
 */
import type { GLState } from "../core/context";
import { Texture } from "../core/texture";

export const PARTICLE_VS = /* glsl */ `
#include <light>
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aPosAxis;
layout(location = 2) in vec4 aParams;
layout(location = 3) in vec4 aColor;
layout(location = 4) in vec4 aMode;
uniform vec4 uView;
out vec2 vUv;
flat out vec4 vColor;
flat out vec4 vShape;
void main() {
  vec2 c = aCorner * 2.0 - 1.0;
  vec2 axis = aPosAxis.zw;
  float len = length(axis);
  vec2 dir = len > 1e-5 ? axis / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float hw = aParams.x;
  float shape = floor(aMode.x * 255.0 + 0.5);
  float halfLen = 0.0;
  vec2 ext = vec2(len, hw);
  vec2 uv = c;
  if (shape == 1.0) {
    // Round caps: the quad reaches one half-width past both ends; uv is in half-widths.
    halfLen = len / max(hw, 1e-5);
    ext.x = len + hw;
    uv.x = c.x * (halfLen + 1.0);
  }
  vec2 p = aPosAxis.xy + dir * (c.x * ext.x) + nrm * (c.y * ext.y);
  vec4 clip = vec4(p * uView.xy + uView.zw, 0.0, 1.0);
  vec4 col = aColor.bgra;
  vec3 rgb = col.rgb * aParams.y;
  if (aMode.z > 0.0) {
    // Lit: the colour as authored where only ambient light reaches, brighter and tinted near lights.
    vec2 at = (aPosAxis.xy * uView.xy + uView.zw) * 0.5 + 0.5;
    vec3 l = sceneLightAt(at) / max(uAmbient.rgb, vec3(0.05));
    rgb *= mix(vec3(1.0), min(l, vec3(3.5)), aMode.z);
  }
  vColor = vec4(rgb * col.a, col.a * (1.0 - aMode.y));
  vShape = vec4(shape, aParams.z, aParams.w, halfLen);
  vUv = uv;
  gl_Position = clip;
}
`;

export const PARTICLE_FS = /* glsl */ `
#include <scene_out>
in vec2 vUv;
flat in vec4 vColor;
flat in vec4 vShape;
uniform sampler2D uPuff;
out vec4 fragColor;
void main() {
  int shape = int(vShape.x + 0.5);
  float cov;
  if (shape == 0) {
    cov = pow(max(1.0 - length(vUv), 0.0), vShape.y);
  } else if (shape == 1) {
    float d = length(vec2(max(abs(vUv.x) - vShape.w, 0.0), vUv.y));
    float across = max(1.0 - d, 0.0);
    across *= sqrt(across);
    float t = clamp(vUv.x / (vShape.w + 1.0) * 0.5 + 0.5, 0.0, 1.0);
    float along = vShape.y > 0.5 ? 4.0 * t * (1.0 - t) : mix(vShape.z, 1.0, t * t);
    cov = across * along;
  } else if (shape == 2) {
    vec4 tx = texture(uPuff, vUv * 0.5 + 0.5);
    float v = vShape.y;
    float m = v < 0.5 ? tx.r : v < 1.5 ? tx.g : v < 2.5 ? tx.b : tx.a;
    cov = m * (1.0 - smoothstep(0.72, 1.0, length(vUv)));
  } else if (shape == 3) {
    vec2 fw = max(fwidth(vUv), vec2(1e-4));
    vec2 e = clamp((1.0 - abs(vUv)) / fw, 0.0, 1.0);
    cov = e.x * e.y;
    if (vShape.y > 0.5) cov *= clamp(0.5 - (vUv.x * 0.8 + vUv.y) / (fw.x + fw.y), 0.0, 1.0);
  } else {
    float d = length(vUv);
    float fw = max(fwidth(d), 1e-4);
    float band = clamp((1.0 - d) / fw, 0.0, 1.0) * clamp((d - vShape.y) / fw, 0.0, 1.0);
    // A faint fill inside the ring gives it body without hiding what it surrounds.
    cov = band + 0.1 * clamp(1.0 - d, 0.0, 1.0) * smoothstep(0.0, vShape.y + 1e-3, d);
  }
  fragColor = sceneOut(vColor * cov);
}
`;

export const PUFF_SIZE = 128;

function lattice(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function valueNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = lattice(ix, iy, seed);
  const b = lattice(ix + 1, iy, seed);
  const c = lattice(ix, iy + 1, seed);
  const d = lattice(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x: number, y: number, seed: number): number {
  let amp = 0.5;
  let sum = 0;
  for (let o = 0; o < 4; o++) {
    sum += amp * valueNoise(x, y, seed + o * 17);
    x = x * 2.03 + 11.7;
    y = y * 2.03 + 5.3;
    amp *= 0.5;
  }
  return sum;
}

/**
 * Four different cloud puffs, one per colour channel: billowy noise, warped a
 * little, fading to nothing well inside the edge. Baked once so the fragment
 * shader pays one texture fetch per smoke/dust pixel instead of octaves of
 * noise.
 */
export function createPuffTexture(st: GLState): Texture {
  const n = PUFF_SIZE;
  const data = new Uint8Array(n * n * 4);
  for (let ch = 0; ch < 4; ch++) {
    const seed = 11 + ch * 101;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = ((i + 0.5) / n) * 2 - 1;
        const y = ((j + 0.5) / n) * 2 - 1;
        // Warp the lookup so the outline is lumpy rather than a disc.
        const wx = x + (fbm(x * 1.7 + 3, y * 1.7, seed + 50) - 0.47) * 0.5;
        const wy = y + (fbm(x * 1.7, y * 1.7 + 7, seed + 90) - 0.47) * 0.5;
        const r = Math.sqrt(wx * wx + wy * wy);
        const body = Math.max(0, 1 - r * r * 1.25);
        const billow = fbm(x * 2.6 + 9, y * 2.6 + 4, seed);
        const v = body * Math.sqrt(body) * (0.3 + 1.35 * billow);
        data[(j * n + i) * 4 + ch] = Math.max(0, Math.min(255, Math.round(v * 255)));
      }
    }
  }
  return Texture.fromData(st, n, n, data, { mipmaps: true });
}
