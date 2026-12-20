/**
 * GLSL of the sky dome (see sky.ts). One full-screen pass; what a day does not
 * need is compiled out with defines instead of branched over:
 *
 *   W_CLEAR | W_RAIN | W_FOG | W_SNOW   the weather
 *   BODY_SUN | BODY_MOON                the celestial body
 *   AURORA                              aurora ribbons (some palettes, clear nights)
 *   LOW                                 'low' quality: fewer star layers, one cloud fetch, no meteor / bolt branch
 *
 * Spaces: `vSky` is the sky plane (world-like units, y down, barely scrolling:
 * the horizon, clouds, aurora and the sun/moon live there); `vCss` is CSS px
 * plus a tiny camera drift (stars: constant size on screen whatever the zoom).
 */

export const SKY_VS = /* glsl */ `
out vec2 vSky;
out vec2 vCss;
uniform vec4 uRect;
uniform vec4 uCss;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vec2 q = vec2(p.x, 1.0 - p.y);
  vSky = mix(uRect.xy, uRect.zw, q);
  vCss = q * uCss.xy + uCss.zw;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const SKY_FS = /* glsl */ `
#include <frame>
#include <noise>
#include <sdf>
#include <dither>
#include <scene_out>
in vec2 vSky;
in vec2 vCss;
out vec4 fragColor;

uniform sampler2D uNoise;
/** Zenith, horizon sky, colour below the horizon line (the day's haze). */
uniform vec3 uTop;
uniform vec3 uBottom;
uniform vec3 uBelow;
/** Horizon glow colour; x = tight band amount, y = band height, z = wide veil amount, w = veil height. */
uniform vec3 uGlow;
uniform vec4 uGlowP;
/** x = horizon y (sky plane), y = gradient height, z = star amount, w = sky-plane units per device px. */
uniform vec4 uSky;
/** Clouds: unlit core colour, lit edge colour; x = coverage threshold, y = softness, z = opacity, w = drift speed. */
uniform vec3 uCloudDark;
uniform vec3 uCloudLit;
uniform vec4 uCloudP;
/** Nebula tints (clear nights). */
uniform vec3 uNebA;
uniform vec3 uNebB;
/** Sun / moon: xy = centre (sky plane), z = radius, w = how solid the disc is (1 clear .. 0 hidden by weather). */
uniform vec4 uBody;
/** Glow colour around the body; x = wide scatter, y = tight halo, z = halo ring (moon), w = sink line softness. */
uniform vec3 uBodyGlow;
uniform vec4 uBodyP;
#ifdef BODY_SUN
uniform vec3 uSun0;
uniform vec3 uSun1;
uniform vec3 uSun2;
/** x = where the stripes start (-1 top .. 1 bottom), y = stripes per radius, z = gap growth, w = disc brightness. */
uniform vec4 uSunP;
#endif
#ifdef BODY_MOON
uniform vec3 uMoonCol;
/** Light direction on the sphere (z towards the viewer). */
uniform vec3 uMoonDir;
/** x = lit brightness, y = earthshine, z, w = maria texture offset. */
uniform vec4 uMoonP;
uniform vec3 uCrater[5];
#endif
#ifdef AURORA
uniform vec3 uAur0;
uniform vec3 uAur1;
/** x = lower edge y, y = wave amplitude, z = intensity, w = seed. */
uniform vec4 uAurora;
#endif
#ifdef W_RAIN
/** x = flash 0..1, y = strike x (sky plane), z = bolt 0..1, w = bolt seed. */
uniform vec4 uFlash;
uniform vec3 uFlashCol;
/** Bolt: x = unused, y = top y, z = bottom y, w = sideways reach. */
uniform vec4 uBolt;
#endif
#ifdef W_CLEAR
/** Shooting star: head xy, tail xy (CSS px); uMeteorA = brightness. */
uniform vec4 uMeteor;
uniform float uMeteorA;
#endif

/** One star per grid cell: returns brightness at this pixel; \`cell\` px grid, \`keep\` = share of cells without a star. */
float starField(vec2 css, float cell, float keep, float radius, out float rnd) {
  vec2 q = css / cell;
  vec2 id = floor(q);
  rnd = hash21(id);
  if (rnd < keep) return 0.0;
  vec2 at = id + 0.18 + 0.64 * hash22(id + 7.31);
  float d = length(q - at) * cell;
  return 1.0 - smoothstep(radius * 0.35, radius, d);
}

void main() {
  float time = uClock.x;
  float px = uSky.w;
  // Height above the horizon line in sky units (negative below it).
  float up = uSky.x - vSky.y;
  float g = 1.0 - exp(-max(up, 0.0) / uSky.y);
  vec3 c = mix(uBottom, uTop, g);

  // ---- clouds / weather noise (shared by several effects below)
  vec2 cu = vSky * vec2(0.00021, 0.00085) + vec2(time * uCloudP.w, 0.0);
  float n1 = texture(uNoise, cu).r;
#ifdef LOW
  float n2 = n1;
#else
  float n2 = texture(uNoise, cu * vec2(2.9, 2.3) + vec2(n1 * 0.11 - time * uCloudP.w * 0.6, 0.37)).g;
#endif
  float dens = n1 * 0.68 + n2 * 0.32;

  // ---- stars (crisp nights only)
#if defined(W_CLEAR)
  float starVis = uSky.z * smoothstep(0.12, 0.75, g);
  if (starVis > 0.004) {
    float r;
    vec3 s = vec3(0.0);
    float a = starField(vCss, 17.0, 0.5, 1.15, r);
    s += a * (0.07 + 0.3 * r * r);
    float b = starField(vCss * 1.0 + 31.7, 53.0, 0.52, 1.5, r);
    float tw = 0.7 + 0.3 * sin(time * (1.3 + 4.0 * r) + r * 70.0);
    s += b * tw * (0.3 + 0.55 * r) * mix(vec3(0.72, 0.84, 1.0), vec3(1.0, 0.9, 0.76), fract(r * 13.7));
#ifndef LOW
    // The few bright ones: hot core, soft halo, a small four-point glint.
    vec2 q = (vCss + 71.3) / 181.0;
    vec2 id = floor(q);
    float h = hash21(id);
    if (h > 0.58) {
      vec2 dv = (q - id - 0.2 - 0.6 * hash22(id + 3.1)) * 181.0;
      float d = length(dv);
      float pulse = 0.75 + 0.25 * sin(time * (0.8 + 2.4 * h) + h * 40.0);
      float core = 1.0 - smoothstep(0.5, 2.0, d);
      float halo = exp(-d * 0.42) * 0.3;
      vec2 ad = abs(dv);
      float glint = (exp(-ad.x * 0.2 - ad.y * 2.6) + exp(-ad.y * 0.2 - ad.x * 2.6)) * 0.3;
      vec3 tint = mix(vec3(0.7, 0.86, 1.0), vec3(1.0, 0.88, 0.72), fract(h * 9.3));
      s += tint * (core * 1.7 + halo + glint) * pulse * (0.55 + 0.45 * fract(h * 5.1));
    }
#endif
    c += s * starVis;
  }
#endif

  // ---- nebula: faint palette-tinted veils high in the sky
#if defined(W_CLEAR) && !defined(LOW)
  {
    vec4 nb = texture(uNoise, vSky * vec2(0.00047, 0.00071) + vec2(-time * 0.0007, 0.19));
    float m = smoothstep(0.46, 0.86, nb.g * 0.75 + nb.a * 0.25) * smoothstep(0.25, 0.95, g);
    c += mix(uNebA, uNebB, smoothstep(0.3, 0.7, nb.r)) * m;
  }
#endif

  // ---- aurora ribbons
#ifdef AURORA
  for (int k = 0; k < 2; k++) {
    float fk = float(k);
    float x = vSky.x * 0.0011 + fk * 1.73 + uAurora.w;
    float base = uAurora.x - fk * 130.0 + uAurora.y * (sin(x * 2.3 + time * 0.06) + 0.5 * sin(x * 5.3 - time * 0.09 + fk * 2.0));
    float h = base - vSky.y;
    float curtain = h > 0.0 ? exp(-h / (250.0 - 70.0 * fk)) : exp(h / 16.0);
    float rays = texture(uNoise, vec2(x * 0.83 + time * 0.0035, 0.31 + fk * 0.37 + h * 0.00012)).b;
    rays = 0.3 + 0.7 * smoothstep(0.22, 0.8, rays);
    float along = 0.5 + 0.5 * sin(x * 1.37 + time * 0.045 + fk * 2.4);
    vec3 ac = mix(uAur0, uAur1, clamp(h / 280.0, 0.0, 1.0));
    c += ac * (curtain * rays * (0.35 + 0.65 * along) * uAurora.z * (1.0 - 0.3 * fk));
  }
#endif

  // ---- sun / moon
  vec2 bp = vSky - uBody.xy;
  float bd = length(bp);
  float R = uBody.z;
  // Light scattered in the air around it, then the tight halo.
  c += uBodyGlow * (exp(-bd / (R * 3.6)) * uBodyP.x + exp(-max(bd - R, 0.0) / (R * 0.5)) * uBodyP.y);
#ifdef BODY_MOON
  {
    float ring = (bd - R * 3.0) / (R * 0.2);
    c += uBodyGlow * (exp(-ring * ring) * uBodyP.z);
  }
#endif
  if (bd < R + 2.0 * px && uBody.w > 0.0) {
    float disc = sdCover(bd - R, px) * uBody.w;
#ifdef BODY_SUN
    float v = bp.y / R;
    vec3 sc = mix(uSun0, uSun1, smoothstep(-1.0, 0.05, v));
    sc = mix(sc, uSun2, smoothstep(-0.05, 0.95, v)) * uSunP.w;
#ifndef HDR
    // Without a float target nothing above 1 survives: keep the disc inside the display range so its gradient shows.
    sc *= 0.84;
#endif
    // Synthwave stripes: gaps that widen towards the bottom, drifting slowly down.
    float sv = v - uSunP.x;
    float k = sv * uSunP.y - time * 0.02;
    float gap = clamp(sv * uSunP.z, 0.0, 0.66);
    float hk = abs(fract(k) - 0.5);
    float aa = px / R * uSunP.y;
    float cut = smoothstep(0.5 - gap * 0.5 - aa, 0.5 - gap * 0.5 + aa, hk) * step(0.0, sv);
    // The lower limb sinks into the horizon haze.
    float sink = 1.0 - smoothstep(-uBodyP.w, uBodyP.w * 0.35, -up) * 0.85;
    c = mix(c, sc, disc * (1.0 - cut) * sink);
#endif
#ifdef BODY_MOON
    vec2 n = bp / R;
    float z = sqrt(max(1.0 - dot(n, n), 0.0));
    vec4 mt = texture(uNoise, n * (0.2 + 0.05 * (1.0 - z)) + uMoonP.zw);
    float albedo = 0.66 + 0.34 * smoothstep(0.3, 0.72, mt.r) - 0.1 * smoothstep(0.5, 0.85, mt.b);
    for (int i = 0; i < 5; i++) {
      float dd = length(n - uCrater[i].xy) / uCrater[i].z;
      float rim = smoothstep(0.72, 1.0, dd) * (1.0 - smoothstep(1.0, 1.28, dd));
      albedo += rim * 0.13 - (1.0 - smoothstep(0.0, 0.95, dd)) * 0.11;
    }
    float lit = smoothstep(-0.08, 0.2, dot(vec3(n, z), uMoonDir));
    vec3 mc = uMoonCol * albedo * (0.62 + 0.38 * z) * (lit * uMoonP.x + uMoonP.y);
#ifndef HDR
    mc *= 0.72;
#endif
    // The unlit part still hides the stars behind it: it takes the sky colour, a touch brighter.
    c = mix(c, mix(uBottom, uTop, g) * 1.05 + mc, disc);
#endif
  }

  // ---- shooting star
#if defined(W_CLEAR) && !defined(LOW)
  if (uMeteorA > 0.0) {
    vec2 pa = vCss - uMeteor.zw;
    vec2 ba = uMeteor.xy - uMeteor.zw;
    float hh = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-3), 0.0, 1.0);
    float d = length(pa - ba * hh);
    c += vec3(0.85, 0.93, 1.0) * (uMeteorA * hh * hh * (1.0 - smoothstep(0.4, 1.6, d)) * 2.2 + uMeteorA * hh * exp(-d * 0.35) * 0.18);
  }
#endif

  // ---- clouds
#if defined(W_CLEAR)
  {
    // Thin streaks low in the sky; translucent edges catch the city glow, cores stay dark.
    float band = smoothstep(-40.0, 120.0, up) * (1.0 - smoothstep(380.0, 900.0, up));
    float cl = smoothstep(uCloudP.x, uCloudP.x + uCloudP.y, dens) * band;
    vec3 cc = mix(uCloudLit, uCloudDark, smoothstep(0.15, 0.85, cl));
    c = mix(c, cc, cl * uCloudP.z);
  }
#elif defined(W_RAIN)
  {
    // A heavy deck: dark tops, bellies lit from below by the city, brighter towards the horizon.
    float low = exp(-max(up, 0.0) / 520.0);
    float belly = smoothstep(0.3, 0.78, dens);
    vec3 deck = mix(uCloudDark, uCloudLit, belly * (0.25 + 0.75 * low));
    c = mix(c, deck, uCloudP.z);
    // Sheet lightning: the flash lights the deck from inside, strongest around the strike.
    float lx = (vSky.x - uFlash.y) / 820.0;
    float reach = 0.22 + 0.78 * exp(-lx * lx);
    float inside = 0.25 + 1.35 * dens * dens;
    c += uFlashCol * (uFlash.x * reach * inside * (0.4 + 0.4 * smoothstep(-60.0, 300.0, up)));
#ifndef LOW
    if (uFlash.z > 0.0 && vSky.y > uBolt.y && vSky.y < uBolt.z) {
      float y01 = (vSky.y - uBolt.y) / (uBolt.z - uBolt.y);
      float wob = (texture(uNoise, vec2(vSky.y * 0.0019 + uFlash.w, uFlash.w * 3.1)).b - 0.5) * uBolt.w * (0.25 + y01)
        + (texture(uNoise, vec2(vSky.y * 0.007, uFlash.w * 7.7)).a - 0.5) * 30.0;
      float dx = abs(vSky.x - (uFlash.y + wob));
      float w = max(2.4, px * 1.6);
      float fade = smoothstep(0.0, 0.08, y01) * (1.0 - 0.45 * y01);
      float core = (1.0 - smoothstep(w * 0.4, w, dx)) * 3.2 + exp(-dx / 46.0) * 0.4;
      // A fork that leaves the channel halfway down.
      float fy = clamp((y01 - 0.38) / 0.4, 0.0, 1.0);
      float dx2 = abs(vSky.x - (uFlash.y + wob * 1.3 + fy * uBolt.w * 0.9));
      core += (1.0 - smoothstep(w * 0.3, w * 0.8, dx2)) * 1.3 * step(0.38, y01) * (1.0 - fy);
      c += uFlashCol * (core * fade * uFlash.z);
    }
#endif
  }
#else
  {
    // Fog / snow: a milky, slowly rolling overcast.
    float m = (dens - 0.5) * uCloudP.z;
    c = mix(c, m > 0.0 ? uCloudLit : uCloudDark, min(abs(m), 1.0));
  }
#endif

  // ---- horizon: the city's glow in the air, and the haze below the horizon line
  c += uGlow * (exp(-abs(up) / uGlowP.y) * uGlowP.x + exp(-max(up, 0.0) / uGlowP.w) * uGlowP.z);
  c = mix(c, uBelow, smoothstep(0.0, 260.0, -up));

#ifndef HDR
  c = max(dither8(c, gl_FragCoord.xy, 1.0), 0.0);
#endif
  fragColor = sceneOut(vec4(c, 1.0));
}
`;
