/**
 * The "holo" program of the course props: everything made of projected light
 * (boost hoops, checkpoint beams, the finish curtain, drone scan cones) is one
 * instanced quad each, shaped in the fragment stage. One program and one
 * instance buffer, so a pass costs a single draw however many props show.
 *
 * Instance record (HOLO_FLOATS floats):
 *
 *   0..3    centre x, y (world); half-extent vector of the quad's local x axis
 *   4..7    half height (across the axis), kind, p0, p1
 *   8..11   r, g, b (already multiplied by the HDR gain), intensity
 *   12..15  p2, p3, p4, p5
 *
 * Local space: `vUv` runs -1..1 over the quad, +x along the axis, +y to its
 * right (down for an axis pointing along +x). Parameters per kind:
 *
 *   HOLO_RING     p0 collapse (0 idle .. 1 imploded, residue only), p1 seed, p2 hoop radius
 *   HOLO_BEAM     p0 passed 0/1, p1 flash 0..1, p2 seed
 *   HOLO_CURTAIN  p0 dissolve 0..1, p1 flash 0..1
 *   HOLO_CONE     p0 width at the source (fraction of the far width), p1 seed
 *
 * Everything is additive light: large areas stay under the bloom threshold
 * and only thin cores are hot (see README "Colour, HDR, blending").
 */

export const HOLO_RING = 0;
export const HOLO_BEAM = 1;
export const HOLO_CURTAIN = 2;
export const HOLO_CONE = 3;

export const HOLO_FLOATS = 16;
export const HOLO_BYTES = HOLO_FLOATS * 4;

export const HOLO_VS = /* glsl */ `
#include <frame>
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aPosAxis;
layout(location = 2) in vec4 aShape;
layout(location = 3) in vec4 aColor;
layout(location = 4) in vec4 aExtra;
out vec2 vUv;
flat out vec4 vColor;
/** kind, p0, p1, half length. */
flat out vec4 vA;
/** p2, p3, p4, half height. */
flat out vec4 vB;
void main() {
  vec2 c = aCorner * 2.0 - 1.0;
  vec2 axis = aPosAxis.zw;
  float len = max(length(axis), 1e-5);
  vec2 nrm = vec2(-axis.y, axis.x) / len;
  vec2 p = aPosAxis.xy + axis * c.x + nrm * (aShape.x * c.y);
  vUv = c;
  vColor = aColor;
  vA = vec4(aShape.y, aShape.z, aShape.w, len);
  vB = vec4(aExtra.xyz, aShape.x);
  gl_Position = vec4(p * uWorld.xy + uWorld.zw, 0.0, 1.0);
}
`;

export const HOLO_FS = /* glsl */ `
#include <frame>
#include <noise>
#include <scene_out>
in vec2 vUv;
flat in vec4 vColor;
flat in vec4 vA;
flat in vec4 vB;
out vec4 fragColor;

const float TAU = 6.2831853;

/** Coverage of a band of half width w around d = 0, anti-aliased over one device pixel (px = world units per pixel). */
float band(float d, float w, float px) {
  // Thinner than a pixel: keep a pixel of width and fade instead of breaking up.
  float k = min(1.0, (2.0 * w) / px);
  float hw = max(w, px * 0.5);
  return clamp((hw - abs(d)) / px + 0.5, 0.0, 1.0) * k;
}

/** Boost hoop: hot rim, counter-rotating segment rings, plasma film, chevrons, orbiting motes. */
vec3 ring(vec2 p, float collapse, float seed, float R, float px) {
  float t = uClock.x + seed * 61.0;
  float r0 = length(p);

  // What stays once the hoop is spent: a faint dashed outline where it was.
  float da = fract(atan(p.y, p.x) / TAU * 30.0);
  float dashes = smoothstep(0.4, 0.5, da) * smoothstep(1.0, 0.9, da);
  float ghost = band(r0 - R, 0.7, px) * dashes * 0.34 + exp(-abs(r0 - R) * 0.14) * 0.035;
  if (collapse >= 1.0) return vec3(ghost);

  // Imploding: the whole figure shrinks towards the centre, flares white, then is gone.
  float u = collapse;
  float s = 1.0 - 0.9 * u * u;
  p /= s;
  float live = (1.0 - u) * (1.0 - u);
  // The rim flares as it lets go; the film and the marks inside it are gone at once.
  float flare = u > 0.0 ? 1.0 + 0.8 * exp(-u * 6.0) : 1.0;
  float calm = u > 0.0 ? 0.0 : 1.0;
  float r = length(p);
  float a = atan(p.y, p.x);
  float pxs = px / s;

  // Rim: a hot tube with a soft halo.
  float d = r - R;
  float rim = band(d, 1.7, pxs);
  float halo = exp(-d * d / 34.0) * 0.34 + exp(-abs(d) * 0.1) * 0.11;

  // Segmented outer ring turning one way, long inner arcs the other.
  float sa = fract(a / TAU * 14.0 + t * 0.55);
  float segs = smoothstep(0.0, 0.06, sa - 0.3) * smoothstep(0.0, 0.06, 1.0 - sa);
  float outer = band(r - (R + 9.5), 1.15, pxs) * segs;
  float ia = fract(a / TAU * 3.0 - t * 0.21);
  float inner = band(r - (R - 8.0), 0.6, pxs) * smoothstep(0.0, 0.03, ia - 0.38) * smoothstep(0.0, 0.03, 1.0 - ia);

  // Plasma film stretched over the hoop: thin in the middle, thick at the rim, streaming inward.
  float inside = smoothstep(R - 1.0, R - 6.0, r);
  float q = r / R;
  vec2 dir = p / max(r, 1e-3);
  float flow = vnoise(dir * 3.2 + vec2(q * 2.4 + t * 0.9, t * 0.23));
  float cloud = vnoise(p * 0.045 + vec2(-t * 0.31, t * 0.19));
  float film = inside * (0.05 + 0.13 * q * q * q * q + 0.2 * flow * flow * q * q + 0.07 * cloud);

  // Chevrons: three ">" marks that light up in a chase, pointing down the course.
  float chev = 0.0;
  float ay = abs(p.y);
  float span = smoothstep(15.5, 13.5, ay);
  for (int k = 0; k < 3; k++) {
    float fk = float(k);
    float cx = -15.0 + fk * 13.0;
    float dd = (p.x - (cx + 11.0 - ay * 0.86)) * 0.76;
    float wave = 0.25 + 0.75 * pow(0.5 + 0.5 * sin(t * 5.2 - fk * 1.25), 3.0);
    chev += band(dd, 1.5, pxs) * span * wave;
  }

  // Motes riding the rim.
  float motes = 0.0;
  for (int k = 0; k < 3; k++) {
    float fk = float(k);
    float ma = t * 1.9 + fk * 2.0944 + seed * 9.0;
    vec2 mp = (R + 3.0 * sin(t * 2.7 + fk * 2.1)) * vec2(cos(ma), sin(ma));
    float md = length(p - mp);
    motes += exp(-md * md * 0.2) * 2.4 + exp(-md * 0.34) * 0.22;
  }

  float glow = rim * 3.1 * flare + halo * (0.6 + 0.4 * flare) + outer * 1.5 + inner * 0.9 + (film + chev * 1.5 + motes) * calm;
  return vec3(glow * live) + vec3(ghost * smoothstep(0.35, 1.0, u));
}

/** Checkpoint gate: a soft-edged sheet of light with rails, rising scan lines and data motes. Returns (body, hot core). */
vec2 beam(vec2 uv, float done, float flash, float seed, float halfW, float halfH, float px) {
  float t = uClock.x + seed * 13.0;
  float x = uv.x * halfW;
  float ax = abs(x);
  // Height above the roof, and the fade towards the top of the beam.
  float h = (1.0 - uv.y) * halfH;
  float v = clamp(h / (2.0 * halfH), 0.0, 1.0);
  float fade = (1.0 - v) * (1.0 - v);
  fade *= fade * (1.0 - smoothstep(0.9, 1.0, v));
  float w = mix(30.0, 22.0, done) + flash * 26.0;

  float sheet = smoothstep(w, w * 0.15, ax);
  sheet *= sheet;
  float rails = band(ax - w * 0.72, 0.55, px) * (0.55 + 0.45 * sheet);

  // Scan lines climbing the gate, each with a tail below it.
  float speed = mix(1.0, 0.45, done);
  float sl = fract(h / 120.0 - t * speed);
  float scan = pow(sl, 7.0) * 1.6 + pow(fract(h / 46.0 - t * speed * 1.7 + 0.37), 14.0) * 0.7;
  // Fine hologram raster; faded out where it would be finer than two pixels.
  float raster = 1.0 - 0.3 * clamp(4.5 / px * 0.25 - 0.5, 0.0, 1.0) * step(0.5, fract(h / 4.5));

  // Data motes streaming up in columns.
  float col = floor(x / 6.0);
  float rise = 90.0 + 170.0 * hash11(col * 7.3 + seed * 91.0);
  float row = (h - t * rise) / 13.0;
  float rnd = hash21(vec2(col, floor(row)) + seed * 17.0);
  vec2 cf = vec2(fract(x / 6.0), fract(row));
  float cellMask = smoothstep(0.0, 0.2, cf.x) * smoothstep(1.0, 0.8, cf.x) * smoothstep(0.0, 0.12, cf.y) * smoothstep(1.0, 0.6, cf.y);
  float motes = step(0.955, rnd) * cellMask * smoothstep(w * 0.95, w * 0.5, ax) * (1.0 - 0.75 * done);

  float body = (sheet * (0.4 + 0.45 * scan) * raster + rails * 0.8 + motes * 0.95) * fade * mix(1.0, 0.6, done);
  body *= 1.0 + flash * 0.8;
  float core = exp(-ax * ax / max(1.4, px * px * 0.7)) * fade * (0.75 + 0.25 * sin(h * 0.05 - t * 9.0)) * (1.0 + flash);
  return vec2(body, core);
}

/** Finish curtain: a swaying checkered hologram. Returns (coloured light, white light). */
vec2 curtain(vec2 uv, float dissolve, float flash, float halfW, float halfH, float px) {
  float t = uClock.x;
  float x = uv.x * halfW;
  float y = (uv.y + 1.0) * halfH;
  // The cloth sways: more freedom towards the bottom, where it hangs loose.
  float loose = 0.3 + 0.7 * y / (2.0 * halfH);
  vec2 q = vec2(x + (sin(y * 0.032 + t * 1.9) * 6.0 + sin(y * 0.011 - t * 1.1) * 5.0) * loose, y + sin(x * 0.028 + t * 1.5) * 4.0 * loose);
  float size = 25.0;
  vec2 g = q / size;
  vec2 ci = floor(g);
  vec2 cf = fract(g);
  float chk = mod(ci.x + ci.y, 2.0);
  float aa = px / size;
  float tile = smoothstep(0.0, aa + 0.04, min(min(cf.x, 1.0 - cf.x), min(cf.y, 1.0 - cf.y)));

  // After the finish the cells wink out in random order.
  float gone = step(hash21(ci + 3.7), dissolve * 1.15 - 0.05);
  float shimmer = 0.82 + 0.18 * sin(t * 3.0 + hash21(ci) * TAU);
  float sweep = pow(max(0.0, sin((x * 0.55 + y) * 0.011 - t * 2.4)), 10.0);
  float raster = 1.0 - 0.22 * clamp(5.0 / px * 0.25 - 0.5, 0.0, 1.0) * step(0.5, fract(y / 5.0));

  float edge = smoothstep(1.0, 0.9, abs(uv.x)) * smoothstep(-1.0, -0.94, uv.y) * mix(1.0, 0.55, smoothstep(0.2, 1.0, uv.y));
  float k = tile * shimmer * raster * edge * (1.0 - gone) * (1.0 + flash * 0.5);
  float lit = mix(0.07, 0.46, chk) + sweep * 0.35;
  return vec2(k * lit * (1.0 - 0.6 * chk), k * lit * chk * 0.6);
}

/** Drone scan cone: a soft wedge of light with bands running away from the lens. */
float cone(vec2 uv, float w0, float seed) {
  float t = uClock.x + seed * 29.0;
  float s = uv.x * 0.5 + 0.5;
  float w = mix(w0, 1.0, s);
  float y = uv.y / w;
  float across = max(1.0 - y * y, 0.0);
  across *= sqrt(across);
  float along = (1.0 - s) * (1.0 - s) * smoothstep(0.0, 0.05, s);
  float bands = 0.72 + 0.28 * sin(s * 30.0 - t * 5.0);
  // Energy spreads as the cone widens.
  return across * along * bands * mix(1.0, 0.45, s);
}

void main() {
  int kind = int(vA.x + 0.5);
  float px = 1.0 / uCamera.w;
  vec3 rgb;
  if (kind == 0) {
    vec3 g = ring(vUv * vA.w, vA.y, vA.z, vB.x, px);
    rgb = vColor.rgb * g;
  } else if (kind == 1) {
    vec2 b = beam(vUv, vA.y, vA.z, vB.x, vA.w, vB.w, px);
    rgb = vColor.rgb * (b.x + b.y * 2.6);
  } else if (kind == 2) {
    vec2 c = curtain(vUv, vA.y, vA.z, vA.w, vB.w, px);
    rgb = vColor.rgb * c.x + vec3(c.y);
  } else {
    rgb = vColor.rgb * cone(vUv, vA.y, vA.z);
  }
  fragColor = sceneOut(vec4(rgb * vColor.a, 0.0));
}
`;
