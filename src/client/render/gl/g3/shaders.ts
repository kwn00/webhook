/**
 * GLSL of the 3D scene: one PBR uber-shader for static instances and the
 * skinned courier, plus its depth-only variant for the shadow map.
 *
 * Lighting happens in linear light; the result is written in display space
 * (gamma 2.2, unclamped), which is what the scene target, the 2D layers drawn
 * on top of it and the bloom expect.
 */
import { MATERIALS, MATERIAL_SPEC, SLOTS } from "./materials";
import { GRID_H, GRID_W, MAX_PER_CELL } from "./lights";
import { POS_SCALE, UV_SCALE } from "./pack";

export const MAX_BONES = 32;

const glf = (v: number): string => (Number.isInteger(v) ? `${v}.0` : `${v}`);
const matTable = MATERIALS.map((m) => `vec2(${glf(1 / MATERIAL_SPEC[m].size)}, ${glf(MATERIAL_SPEC[m].metal)})`).join(", ");

/** Per-frame values of the 3D scene (std140, see SceneBlock in scene.ts). */
export const SCENE3 = /* glsl */ `
layout(std140) uniform Scene3 {
  vec4 uProj;    // play plane clip scale (xy) and offset (zw), relative to the camera centre
  vec4 uCam3;    // camera centre xy, eye distance, time
  vec4 uEye3;    // eye offset xy, depth A, depth B
  vec4 uKeyDir;  // unit vector towards the key light, w = shadow strength
  vec4 uKeyCol;  // linear rgb, w = wetness 0..1
  vec4 uRimDir;  // towards the moon or sun behind the city, w = rain 0..1
  vec4 uRimCol;  // linear rgb, w = lightning 0..1
  vec4 uSkyCol;  // ambient from above, w = exposure
  vec4 uHorCol;  // ambient from the horizon, w = lit window share
  vec4 uGndCol;  // ambient from below, w = street y
  vec4 uFogCol;  // linear rgb low, w = density per unit of depth
  vec4 uFogHi;   // linear rgb high, w = ground haze density
  vec4 uGrid;    // light grid origin xy, 1 / cell, lights per cell
  vec4 uSlots[${SLOTS}]; // linear rgb per colour slot
  mat4 uShadow;  // world (relative to the camera centre) -> shadow uv and depth
};
vec4 project3(vec3 rel) {
  float d = uCam3.z - rel.z;
  return vec4(
    uProj.x * (uCam3.z * rel.x - uEye3.x * rel.z) + uProj.z * d,
    uProj.y * (uCam3.z * rel.y - uEye3.y * rel.z) + uProj.w * d,
    uEye3.z * d + uEye3.w,
    d);
}
vec3 qrot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
`;

/** Shared by the colour and shadow passes. SKIN: bones instead of instances. DEPTH: shadow map. */
export const MESH_VS = /* glsl */ `
${SCENE3}
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec4 aMat;
layout(location = 4) in vec4 aColor;
#ifdef SKIN
layout(location = 10) in vec4 aBones;
layout(location = 11) in vec4 aWeights;
/** Per bone: rotation quaternion, then translation xyz (relative to the camera centre) + uniform scale. */
uniform vec4 uBones[${MAX_BONES * 2}];
uniform vec4 uSkinTint;
uniform vec4 uSkinGlow;
#else
layout(location = 5) in vec4 iPos;    // xyz, seed 0..1
layout(location = 6) in vec4 iRot;    // quaternion
layout(location = 7) in vec4 iScale;  // xyz, w = glow gain
layout(location = 8) in vec4 iTint;
layout(location = 9) in vec4 iGlow;   // rgb, a = flicker
#endif
#ifdef OUTLINE
/** Contour width in world units. */
uniform float uWidth;
#endif
#ifdef DEPTH
uniform mat4 uShadowClip;
#else
out vec3 vRel;       // position relative to the camera centre
out vec3 vObj;       // object-space position with scale applied (texture space)
out vec3 vObjN;
out vec4 vRot;
out vec3 vN;
out vec2 vUv;
out vec4 vColor;
flat out vec4 vMat;
flat out vec4 vTint;
flat out vec4 vGlow;
flat out float vSeed;
#endif
void main() {
  vec3 p = aPos * ${glf(POS_SCALE)};
#ifdef SKIN
  ivec4 b = ivec4(aBones + 0.5) * 2;
  vec4 w = aWeights / max(dot(aWeights, vec4(1.0)), 1e-3);
  vec4 q0 = uBones[b.x], q1 = uBones[b.y], q2 = uBones[b.z], q3 = uBones[b.w];
  vec4 t0 = uBones[b.x + 1], t1 = uBones[b.y + 1], t2 = uBones[b.z + 1], t3 = uBones[b.w + 1];
  vec3 rel = w.x * (qrot(q0, p) * t0.w + t0.xyz) + w.y * (qrot(q1, p) * t1.w + t1.xyz)
           + w.z * (qrot(q2, p) * t2.w + t2.xyz) + w.w * (qrot(q3, p) * t3.w + t3.xyz);
  vec4 q = q0 * w.x + q1 * (dot(q0, q1) < 0.0 ? -w.y : w.y) + q2 * (dot(q0, q2) < 0.0 ? -w.z : w.z) + q3 * (dot(q0, q3) < 0.0 ? -w.w : w.w);
  q = normalize(q);
#ifdef OUTLINE
  rel += qrot(q, normalize(aNormal.xyz)) * uWidth;
#endif
#else
  vec3 rel = qrot(iRot, p * iScale.xyz) + iPos.xyz - vec3(uCam3.xy, 0.0);
#endif
#ifdef DEPTH
  gl_Position = uShadowClip * vec4(rel, 1.0);
#else
  gl_Position = project3(rel);
#ifdef OUTLINE
  // Same place on screen, but as deep as the far side of the body: only the silhouette is left, no lines along folds.
  vec4 back = project3(rel - vec3(0.0, 0.0, 26.0));
  gl_Position.z = back.z / back.w * gl_Position.w;
#endif
  vRel = rel;
  vUv = aUv * ${glf(UV_SCALE)};
  vColor = aColor;
  vMat = aMat;
#ifdef SKIN
  vObj = p;
  vObjN = aNormal.xyz;
  vRot = q;
  vN = qrot(q, aNormal.xyz);
  vTint = uSkinTint;
  vGlow = uSkinGlow;
  vSeed = 0.37;
#else
  vObj = p * iScale.xyz;
  vObjN = normalize(aNormal.xyz / max(abs(iScale.xyz), 1e-3) * sign(iScale.xyz));
  vRot = iRot;
  vN = qrot(iRot, vObjN);
  vTint = vec4(pow(iTint.rgb, vec3(2.2)), iTint.a);
  float flick = 1.0;
  if (iGlow.a > 0.01) {
    float n = sin(uCam3.w * (19.0 + iPos.w * 27.0) + iPos.w * 91.0) * sin(uCam3.w * (2.3 + iPos.w * 4.0) + iPos.w * 37.0);
    flick = n > 1.0 - 0.3 * iGlow.a ? 0.25 : 1.0;
  }
  vGlow = vec4(pow(iGlow.rgb, vec3(2.2)), iScale.w * flick);
  vSeed = iPos.w;
#endif
#endif
}
`;

/** The courier's contour: the body once more, a little fatter and seen from the inside, in one hot colour. */
export const OUTLINE_FS = /* glsl */ `
#include <frame>
uniform vec4 uSkinGlow;
out vec4 fragColor;
void main() { fragColor = vec4(uSkinGlow.rgb * uSkinGlow.a, 1.0); }
`;

export const DEPTH_FS = /* glsl */ `
void main() {}
`;

/**
 * Colour pass. Quality defines:
 *   HIGH     normal maps, shadow map, interiors with parallax, rain ripples, env reflections
 *   (none)   'low': base colour, fewer lights, flat windows
 */
export const MESH_FS = /* glsl */ `
#include <frame>
#include <noise>
${SCENE3}
precision highp sampler2DArray;
precision highp sampler2DShadow;
precision highp usampler2D;
uniform sampler2DArray uMatA;   // albedo (display), a = height
uniform sampler2DArray uMatB;   // normal xy, roughness, ao
uniform sampler2DShadow uShadowTex;
uniform sampler2D uEnvTex;      // equirect: r sky light, g neon a, b neon b, a windows
uniform sampler2D uLightData;
uniform usampler2D uLightGrid;
uniform sampler2D uAtlas;       // signs, posters, screens
uniform sampler2D uRooms;       // 4x4 pre-projected room interiors

in vec3 vRel;
in vec3 vObj;
in vec3 vObjN;
in vec4 vRot;
in vec3 vN;
in vec2 vUv;
in vec4 vColor;
flat in vec4 vMat;
flat in vec4 vTint;
flat in vec4 vGlow;
flat in float vSeed;
#ifdef SKIN
uniform float uDither;          // 1: ghosts by screen door (no multisampling)
#endif
out vec4 fragColor;

const vec2 MAT[${MATERIALS.length}] = vec2[](${matTable});
const float PI = 3.14159265;

vec3 lin(vec3 c) { return c * c * (c * 0.305306011 + 0.682171111) + c * 0.012522878; }

/** What a mirror pointing along r sees, blurred by roughness. */
vec3 envLight(vec3 r, float rough) {
  vec2 uv = vec2(atan(r.x, -r.z) * 0.15915494 + 0.5, acos(clamp(-r.y, -1.0, 1.0)) * 0.31830989);
  vec4 e = textureLod(uEnvTex, uv, rough * 6.0);
  return e.r * mix(uHorCol.rgb, uSkyCol.rgb, clamp(-r.y * 1.4, 0.0, 1.0)) * 3.2
    + e.g * uSlots[3].rgb * 1.6 + e.b * uSlots[4].rgb * 1.6 + e.a * uSlots[7].rgb * 1.3;
}

float shadowAt(vec3 rel, float nol) {
#ifdef HIGH
  vec4 s = uShadow * vec4(rel, 1.0);
  if (s.x < 0.01 || s.x > 0.99 || s.y < 0.01 || s.y > 0.99 || s.z > 1.0) return 1.0;
  float bias = 0.0012 + 0.0025 * (1.0 - nol);
  float px = 1.25 / float(textureSize(uShadowTex, 0).x);
  float a = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  vec2 c = vec2(cos(a), sin(a)) * px;
  float z = s.z - bias;
  float l = texture(uShadowTex, vec3(s.xy, z)) * 0.2;
  l += texture(uShadowTex, vec3(s.xy + c * 1.4, z)) * 0.2;
  l += texture(uShadowTex, vec3(s.xy - c * 1.4, z)) * 0.2;
  l += texture(uShadowTex, vec3(s.xy + vec2(-c.y, c.x) * 2.2, z)) * 0.2;
  l += texture(uShadowTex, vec3(s.xy - vec2(-c.y, c.x) * 2.2, z)) * 0.2;
  return mix(1.0, l, uKeyDir.w);
#else
  return 1.0;
#endif
}

/** GGX specular * NoL for a light direction (l unit). */
vec3 specular(vec3 n, vec3 v, vec3 l, float nov, float a2, vec3 f0) {
  vec3 h = normalize(l + v);
  float noh = max(dot(n, h), 0.0);
  float nol = max(dot(n, l), 0.0);
  float d = noh * noh * (a2 - 1.0) + 1.0;
  float ndf = a2 / (PI * d * d);
  float vis = 0.5 / (mix(2.0 * nol * nov, nol + nov, sqrt(a2)) + 1e-3);
  float f = pow(clamp(1.0 - dot(v, h), 0.0, 1.0), 5.0);
  return (f0 + (1.0 - f0) * f) * min(ndf * vis * nol, 8.0);
}

#ifdef HIGH
/** Rain rings on a horizontal surface: normal tilt in xz. */
vec2 ripples(vec2 p, float t) {
  vec2 n = vec2(0.0);
  for (int i = 0; i < 2; i++) {
    float k = float(i);
    vec2 q = p * (1.0 + k * 0.7) + k * 17.3;
    vec2 c = floor(q);
    vec2 h = hash22(c + k * 31.0);
    float life = fract(t * (0.9 + 0.3 * k) + h.x * 7.0);
    vec2 d = fract(q) - 0.25 - 0.5 * h;
    float r = length(d);
    float w = sin(clamp((r - life * 0.42) * 60.0, -PI, PI)) * (1.0 - life) * smoothstep(0.45, 0.2, r);
    n += d / max(r, 1e-3) * w;
  }
  return n;
}
#endif

vec3 fogged(vec3 c, vec3 rel) {
  float depth = max(0.0, -rel.z);
  float y = rel.y + uCam3.y;
  float up = clamp((uGndCol.w - y) / 900.0, 0.0, 1.0);
  // The street canyon holds its own haze: it lifts the course off the block behind it.
  float canyon = 0.34 * smoothstep(285.0, 600.0, depth);
  float f = 1.0 - exp(-depth * uFogCol.w) * (1.0 - canyon);
  float ground = exp(-max(0.0, uGndCol.w - y) / 150.0) * (1.0 - exp(-(depth + 90.0) * uFogHi.w));
  vec3 fog = mix(uFogCol.rgb, uFogHi.rgb, up);
  return mix(c, fog, clamp(f + ground * (1.0 - f), 0.0, 1.0));
}

void main() {
  int layer = int(vMat.x + 0.5);
  int kind = int(vMat.y + 0.5);
  int slot = int(vMat.z + 0.5);
  float strength = vMat.w / 255.0;
  vec3 n = normalize(vN);
  vec3 v = normalize(vec3(uEye3.xy, uCam3.z) - vRel);
  vec4 q = normalize(vRot);
  vec3 vc = lin(vColor.rgb);
  float ao = vColor.a;
  vec3 slotCol = slot == 0 ? vc : slot == 1 ? vTint.rgb : slot == 2 ? vGlow.rgb : uSlots[slot].rgb;

  vec3 albedo = vc;
  float rough = 0.6;
  float metal = 0.0;
  vec3 emission = vec3(0.0);
  float wet = 0.0;
  float puddle = 0.0;

  if (kind == 0) {
    vec2 spec = MAT[layer];
    vec3 an = abs(vObjN);
    vec3 tp = vObj * spec.x + vSeed * vec3(7.31, 3.77, 5.13);
    vec2 uv;
    vec3 tu;
    vec3 tv;
    if (an.y > an.x && an.y > an.z) { uv = tp.xz; tu = vec3(1.0, 0.0, 0.0); tv = vec3(0.0, 0.0, 1.0); }
    else if (an.x > an.z) { uv = tp.zy; tu = vec3(0.0, 0.0, 1.0); tv = vec3(0.0, 1.0, 0.0); }
    else { uv = tp.xy; tu = vec3(1.0, 0.0, 0.0); tv = vec3(0.0, 1.0, 0.0); }
    vec4 ta = texture(uMatA, vec3(uv, float(layer)));
    vec4 tb = texture(uMatB, vec3(uv, float(layer)));
    albedo = lin(ta.rgb) * vc * 2.0 * (slot == 1 ? vTint.rgb * 1.0 : vec3(1.0));
    if (slot > 2 && strength < 0.004) albedo *= uSlots[slot].rgb;
    rough = tb.b;
    metal = spec.y;
    ao *= tb.a;
#ifdef HIGH
    vec2 nm = tb.rg * 2.0 - 1.0;
    n = normalize(n + qrot(q, tu * nm.x + tv * nm.y) * 0.9);
#endif
    // Wet: darker, glossier; upward faces collect water in the low spots.
    float up = clamp(-n.y, 0.0, 1.0);
    wet = uKeyCol.w * (0.35 + 0.65 * up) * (1.0 - 0.6 * metal);
    puddle = up > 0.9 ? smoothstep(0.62 - 0.3 * uKeyCol.w, 0.3 - 0.3 * uKeyCol.w + 0.12, ta.a) * uKeyCol.w : 0.0;
    albedo *= 1.0 - 0.45 * wet;
    rough = mix(rough, rough * 0.38 + 0.05, wet);
    if (puddle > 0.01) {
      rough = mix(rough, 0.045, puddle);
      vec3 flatN = vec3(0.0, -1.0, 0.0);
#ifdef HIGH
      if (uRimDir.w > 0.05) {
        vec2 rp = ripples((vRel.xz + uCam3.xy * vec2(1.0, 0.0)) / 26.0, uCam3.w) * 0.16 * uRimDir.w;
        flatN = normalize(vec3(rp.x, -1.0, rp.y));
      }
#endif
      n = normalize(mix(n, flatN, puddle));
    }
    if (strength > 0.004) {
      emission = slotCol * strength * 18.0 * vGlow.a;
      albedo *= 0.25;
    }
  } else if (kind == 1) {
    // A room behind glass.
    // The pane number inside its module travels in the red of the vertex colour.
    float ws = vSeed + floor(vColor.r * 16.0) * 1.37;
    float h1 = hash21(vec2(ws * 91.7, 3.1));
    float h2 = hash21(vec2(ws * 47.3, 11.9));
    float h3 = hash21(vec2(ws * 13.9, 27.7));
    bool on = h1 < uHorCol.w;
    vec3 an = abs(vObjN);
    vec3 tu = an.x > 0.5 ? vec3(0.0, 0.0, -sign(vObjN.x)) : vec3(1.0, 0.0, 0.0);
    vec3 dirO = -v;
    vec3 tw = qrot(q, tu);
    vec3 bw = qrot(q, vec3(0.0, 1.0, 0.0));
    vec3 d3 = vec3(dot(dirO, tw), dot(dirO, bw), dot(dirO, -n));
    vec2 roomUv = clamp(vUv, 0.0, 1.0);
    vec2 cell = vec2(floor(h2 * 3.999), floor(h3 * 3.999));
    vec2 iuv = roomUv;
#ifdef HIGH
    vec3 pos = vec3(roomUv * 2.0 - 1.0, -1.0);
    vec3 dd = vec3(d3.xy, max(d3.z, 0.05));
    vec3 id = 1.0 / (dd + vec3(equal(dd, vec3(0.0))) * 1e-4);
    vec3 k = abs(id) - pos * id;
    float km = min(min(k.x, k.y), k.z);
    pos += km * dd;
    float interp = clamp(pos.z * 0.5 + 0.5, 0.0, 1.0);
    float realZ = interp + 1.0;
    interp = (1.0 - 1.0 / realZ) * 2.0;
    iuv = pos.xy * mix(1.0, 0.5, interp) * 0.5 + 0.5;
#endif
    vec3 room = lin(texture(uRooms, (cell + clamp(iuv, 0.01, 0.99)) * 0.25).rgb);
    float warm = h2 * 0.8 + 0.1;
    vec3 tint = mix(uSlots[7].rgb, vec3(0.75, 0.9, 1.0), step(0.72, h3)) * (h3 > 0.93 ? mix(vec3(1.0), uSlots[4].rgb * 2.0, 0.8) : vec3(1.0));
    // Blinds and curtains.
    float blind = h1 * 7.0 < 2.2 ? smoothstep(0.0, 0.02, warm + 0.15 - roomUv.y) : 0.0;
    vec3 cloth = vec3(0.32, 0.29, 0.26) * (0.75 + 0.25 * sin(roomUv.y * 90.0));
    float level = 1.0;
    if (h2 > 0.9) level = 0.75 + 0.25 * sin(uCam3.w * 9.0 + h1 * 40.0) * sin(uCam3.w * 3.7);
    emission = on ? mix(room * 2.4, cloth, blind) * tint * level * 1.5 : room * 0.05 * uHorCol.rgb;
    albedo = vec3(0.012);
    rough = 0.06 + 0.1 * wet;
    metal = 0.0;
    ao = 1.0;
    // Rolled glass is never flat: break up the reflections pane by pane.
    n = normalize(n + (vec3(h1, h2, h3) - 0.5) * 0.045);
  } else if (kind == 2) {
    vec4 t = texture(uAtlas, vUv);
    vec3 c = lin(t.rgb);
    albedo = c * (1.0 - strength);
    vec3 tintE = slot == 0 ? vec3(1.0) : slotCol;
    emission = c * tintE * strength * 9.0 * vGlow.a;
    rough = 0.42;
  } else if (kind == 3) {
    // LED screen: atlas strip scrolling behind an LED grid.
    vec2 uv = vUv;
    float row = floor(vSeed * 7.999);
    float reel = uv.x * vTint.a * 4.0;
    vec2 a = vec2(fract(reel + uCam3.w * (0.03 + 0.05 * fract(vSeed * 13.0))), (row + clamp(uv.y, 0.02, 0.98)) / 8.0 * 0.5 + 0.5);
    // Derivatives of the unwrapped coordinate: the wrap must not pick a blurred mip.
    vec2 g0 = vec2(reel, uv.y / 16.0);
    vec3 c = lin(textureGrad(uAtlas, a, dFdx(g0), dFdy(g0)).rgb);
    float g = mix(1.0, (0.55 + 0.45 * sin(uv.y * 420.0)), clamp(1.6 - fwidth(uv.y) * 260.0, 0.0, 1.0));
    float glitch = step(0.985, hash21(vec2(floor(uCam3.w * 11.0), floor(uv.y * 14.0) + vSeed * 50.0)));
    c = mix(c, c.brg * 1.6, glitch);
    emission = c * g * strength * 5.5 * vGlow.a;
    albedo = vec3(0.01);
    rough = 0.2;
  } else {
    // Distant facade: window cells in object space, with an average that takes over before they alias.
    vec3 fan = abs(vObjN);
    vec2 cs = vec2(24.0 + 16.0 * fract(vSeed * 7.7), 30.0 + 14.0 * fract(vSeed * 3.3));
    vec2 fuv = vec2(fan.x > fan.z ? vObj.z : vObj.x, vObj.y) / cs;
    float side = fan.y > 0.5 ? 0.0 : 1.0;
    vec2 cell = floor(fuv);
    vec2 f = fract(fuv);
    vec2 fw = fwidth(fuv);
    float h = hash21(cell + floor(vSeed * 511.0));
    float floorH = hash21(vec2(cell.y, floor(vSeed * 97.0) + 5.0));
    float share = uHorCol.w * (0.35 + 0.9 * floorH);
    float onW = step(h, share);
    float box = smoothstep(0.14 - fw.x, 0.14 + fw.x, f.x) * smoothstep(0.86 + fw.x, 0.86 - fw.x, f.x)
              * smoothstep(0.2 - fw.y, 0.2 + fw.y, f.y) * smoothstep(0.8 + fw.y, 0.8 - fw.y, f.y);
    float detail = clamp(1.4 - max(fw.x, fw.y) * 1.8, 0.0, 1.0);
    float glow = mix(share * 0.43, onW * box, detail) * side;
    vec3 wc = mix(uSlots[7].rgb, vec3(0.6, 0.85, 1.0), step(0.7, fract(h * 17.0)));
    wc = mix(wc, uSlots[4].rgb, step(0.965, fract(h * 31.0)));
    emission = wc * glow * (0.5 + 0.9 * fract(h * 7.0)) * strength * 3.0;
    albedo = vc * mix(0.6, 1.0, 1.0 - box) * vTint.rgb * 2.0;
    rough = mix(0.7, 0.15, box);
  }

  vec3 rel = vRel;
  vec3 world = vec3(rel.xy + uCam3.xy, rel.z);
  float nov = clamp(dot(n, v), 1e-3, 1.0);
  float alpha = max(rough * rough, 0.002);
  float a2 = alpha * alpha;
  vec3 f0 = mix(vec3(0.04), albedo, metal);
  vec3 diff = albedo * (1.0 - metal);

  // Ambient: sky above, city glow around, street light below.
  float upK = -n.y;
  vec3 amb = mix(uHorCol.rgb, upK > 0.0 ? uSkyCol.rgb : uGndCol.rgb, abs(upK));
  vec3 color = diff * amb * ao;

  // Key light with shadows.
  float nol = max(dot(n, uKeyDir.xyz), 0.0);
  float sh = nol > 0.0 ? shadowAt(rel + normalize(vN) * 1.5, nol) : 0.0;
  color += (diff * nol + specular(n, v, uKeyDir.xyz, nov, a2, f0) * PI) * uKeyCol.rgb * sh * (0.4 + 0.6 * ao);

  // Rim from the moon or sun behind the city.
  float nor = max(dot(n, uRimDir.xyz), 0.0);
  // (Roofs face it at a grazing angle: held back there, or every wet roof turns white.)
  float graze = 1.0 - 0.72 * smoothstep(0.75, 0.98, upK);
  color += (diff * nor + specular(n, v, uRimDir.xyz, nov, max(a2, 0.01), f0) * PI) * uRimCol.rgb * ao * ao * graze;
  color += diff * uRimCol.w * vec3(0.7, 0.8, 1.0) * (0.35 + 0.65 * max(upK, 0.0));

  // Local lights from the grid.
  if (rel.z > -760.0) {
    ivec2 gc = ivec2(floor((world.xy - uGrid.xy) * uGrid.z));
    if (gc.x >= 0 && gc.y >= 0 && gc.x < ${GRID_W} && gc.y < ${GRID_H}) {
      int cap = int(uGrid.w);
      for (int i = 0; i < cap; i++) {
        uint id = texelFetch(uLightGrid, ivec2(gc.x * ${MAX_PER_CELL} + i, gc.y), 0).r;
        if (id == 255u) break;
        vec4 la = texelFetch(uLightData, ivec2(0, int(id)), 0);
        vec4 lb = texelFetch(uLightData, ivec2(1, int(id)), 0);
        vec3 lc = texelFetch(uLightData, ivec2(2, int(id)), 0).rgb;
        vec3 p = la.xyz;
        vec3 sp = p;
        if (lb.w > 0.5) {
          vec3 ab = lb.xyz - la.xyz;
          float len2 = dot(ab, ab);
          p = la.xyz + ab * clamp(dot(world - la.xyz, ab) / len2, 0.0, 1.0);
          // Representative point for the reflection of a tube.
          vec3 r = reflect(-v, n);
          vec3 l0 = la.xyz - world;
          float rab = dot(r, ab);
          float ts = clamp((dot(r, l0) * rab - dot(l0, ab)) / max(len2 - rab * rab, 1.0), 0.0, 1.0);
          sp = la.xyz + ab * ts;
        }
        vec3 ld = p - world;
        float d2 = dot(ld, ld);
        float r2 = la.w * la.w;
        float w = clamp(1.0 - d2 * d2 / (r2 * r2), 0.0, 1.0);
        if (w <= 0.0) continue;
        float att = w * w / (1.0 + d2 / 2600.0);
        vec3 l = ld / sqrt(d2 + 1e-3);
        float nl = dot(n, l);
        float wrap = clamp(nl * 0.85 + 0.15, 0.0, 1.0);
        color += diff * lc * att * wrap * (0.35 + 0.65 * ao);
        vec3 sl = normalize(sp - world);
        color += specular(n, v, sl, nov, max(a2, 0.0008), f0) * lc * att * (0.35 + 0.65 * ao);
      }
    }
  }

  // Reflections of the surrounding city.
#ifdef HIGH
  vec3 r = reflect(-v, n);
  vec3 fr = f0 + (max(vec3(1.0 - rough), f0) - f0) * pow(1.0 - nov, 5.0);
  color += envLight(r, rough) * fr * mix(ao, 1.0, puddle);
#else
  color += amb * f0 * ao;
#endif

  float opacity = 1.0;
#ifdef SKIN
  float edge = pow(1.0 - nov, 2.2);
  if (vTint.a < 1.0) {
    // Ghost: a hologram of a courier. Its own light, scanlines, a bright contour, partly see-through.
    float scan = 0.72 + 0.28 * sin(world.y * 2.6 - uCam3.w * 7.0);
    float body = 0.1 + 0.35 * dot(albedo, vec3(0.33)) + 0.35 * max(-n.y, 0.0);
    color = vTint.rgb * (body * scan + edge * 2.6) + emission * vGlow.rgb;
    opacity = clamp(vTint.a * (0.35 + 0.35 * scan + edge), 0.0, 1.0);
    // Without a multisampled target there is no alpha to coverage: a screen-door pattern instead.
    if (uDither > 0.5 && fract(gl_FragCoord.x * 0.5 + floor(gl_FragCoord.y) * 0.25) > opacity) discard;
    emission = vec3(0.0);
  } else {
    // The courier's rim: light from the city behind, strongest from above, in the runner's own colour.
    // A fill keeps the suit readable in the darkest alley.
    color = color * 1.2 + albedo * 0.2;
    color += mix(vGlow.rgb, vec3(1.0), 0.4) * edge * (vTint.a - 1.0) * (0.35 + 0.65 * upK) * 1.3;
  }
#endif
  color = color + emission;
  color = fogged(color, rel) * uSkyCol.w;
  fragColor = vec4(pow(max(color, 0.0), vec3(0.4545)), opacity);
}
`;

/**
 * Splits a material sheet into the two array textures. The sheet is 3 x 2 squares: albedo, normal x, normal y over
 * roughness, height, ao; everything but the albedo is grey, so that lossy compression (half-resolution colour) cannot mix it.
 */
export const MATERIAL_FS = /* glsl */ `
uniform sampler2D uSrc;
uniform float uPart;
in vec2 vUv;
out vec4 fragColor;
void main() {
  // Inside the borders, where colour from the next square bleeds in.
  vec2 e = 1.5 / vec2(textureSize(uSrc, 0));
  vec2 cell = vec2(1.0 / 3.0, 0.5);
  vec2 uv = clamp(vUv * cell, e, cell - e);
  vec2 g = clamp(vUv * cell, e / 3.0, cell - e / 3.0);
  if (uPart < 0.5) fragColor = vec4(texture(uSrc, uv).rgb, texture(uSrc, g + cell).r);
  else fragColor = vec4(texture(uSrc, g + vec2(cell.x, 0.0)).r, texture(uSrc, g + vec2(2.0 * cell.x, 0.0)).r, texture(uSrc, g + vec2(0.0, cell.y)).r, texture(uSrc, g + vec2(2.0 * cell.x, cell.y)).r);
}
`;

/**
 * The reflection environment as four masks in an equirect map (u: heading,
 * 0.5 = away from the viewer; v: 0 straight up): r sky light, g / b neon of
 * the two palette colours, a window light. Tinted per palette by envLight().
 */
export const ENV_FS = /* glsl */ `
#include <noise>
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 uv = vUv;
  float cols = 34.0;
  float c = floor(uv.x * cols);
  float fx = fract(uv.x * cols);
  // Roof line of the canyon around the viewer.
  float roof = 0.36 + 0.1 * hash11(c + 3.0) - 0.06 * smoothstep(0.7, 1.0, hash11(c + 41.0));
  float gap = step(0.86, hash11(c * 1.7 + 9.0));
  roof = mix(roof, 0.49, gap);
  float body = smoothstep(roof - 0.004, roof + 0.004, uv.y);
  float ground = smoothstep(0.52, 0.56, uv.y);
  float sky = (1.0 - body) * (0.16 + 0.84 * smoothstep(0.1, 0.5, uv.y));
  vec2 w = vec2(uv.x * cols * 7.0, uv.y * 110.0);
  float on = step(0.6, hash21(floor(w)));
  vec2 fw = fract(w);
  float win = on * step(0.18, fw.x) * step(fw.x, 0.8) * step(0.25, fw.y) * step(fw.y, 0.8) * body * (1.0 - ground) * (1.0 - gap);
  float na = 0.0;
  float nb = 0.0;
  // Vertical signs, roof tubes and storefront bands.
  float h = hash11(c + 77.0);
  float vs = step(abs(fx - 0.25), 0.09) * step(roof + 0.02, uv.y) * step(uv.y, roof + 0.02 + 0.09 * hash11(c + 5.0));
  if (h < 0.3) na += vs; else if (h < 0.6) nb += vs;
  float tube = smoothstep(0.006, 0.0, abs(uv.y - roof - 0.004)) * (1.0 - gap);
  na += tube * step(0.45, hash11(c + 21.0)) * 0.9;
  float shop = smoothstep(0.012, 0.0, abs(uv.y - 0.5));
  nb += shop * step(0.4, hash11(floor(uv.x * cols * 2.0) + 12.0)) * 0.8;
  float street = ground * 0.12 * (0.5 + hash21(floor(uv * vec2(60.0, 30.0))));
  fragColor = vec4(sky + body * (1.0 - ground) * 0.05, clamp(na + street * 0.6, 0.0, 1.0), clamp(nb + street, 0.0, 1.0), clamp(win * 0.8, 0.0, 1.0));
}
`;
