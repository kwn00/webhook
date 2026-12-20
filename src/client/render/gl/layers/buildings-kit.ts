/**
 * The static-instance "kit" behind the Buildings and Structures layers: one
 * instanced program that draws everything small and static on the play plane
 * (atlas sprites, lit windows, anti-aliased boxes/lines, soft glows) from a
 * buffer written once per level. A layer owns a `KitWriter` while it builds a
 * level, uploads the result into a `Mesh` and then draws sub-ranges.
 *
 * Instance record (KIT_STRIDE bytes):
 *
 *   f32  x, y, roofY          origin (top-left of the quad) and the roof line it parallaxes about
 *   f32  ux, uy, vx, vy       the quad's two edge vectors (so quads can be rotated / sheared)
 *   f32  d0, d1               roof depth at the quad's bottom / top edge (0 = on the play plane)
 *   u16  u0, v0, u1, v1       atlas uv (normalized)
 *   u8   tint r, g, b, lit    surface colour as seen under ambient light alone, and how much the scene light applies
 *   u8   emis r, g, b, gain   emissive colour, gain / 8
 *   u8   mode, flick, seed, extra
 *
 * Modes:
 *   SPRITE  atlas sprite painted with the channel convention below
 *   WINDOW  a lit window pane: procedural interior, blinds/curtains, soft halo
 *   BOX     solid box with analytic anti-aliasing (thin lines fade instead of breaking up) and a gradient
 *   GLOW    additive soft glow filling the quad (lamps, beacons, halos)
 *
 * Sprite channel convention (Canvas-painted, premultiplied):
 *   B  albedo value: multiplied by the instance tint and the scene light
 *   R  emissive mask: multiplied by the instance emissive colour (neon tubes, lamps)
 *   G  sheen: glints with the light around it (stronger when the level is wet)
 *   A  coverage
 * Paint albedo first with `chB`, then add emissive / sheen with
 * `globalCompositeOperation = "lighter"` and `chR` / `chG`.
 *
 * Roof parallax: an instance with depth d is displaced by
 * `(roofY - cameraY) * d` upward, which is what a point lying `d` deep on a
 * roof at `roofY` does under the camera (see buildings.ts, "top face").
 *
 * Flicker: `flick` picks one of FLICKER_CHANNELS brightness values computed
 * in JS every frame (`updateFlicker`), so a sign and the light it registers
 * stay in step.
 */
import type { Region } from "../core/atlas";

export const KIT_STRIDE = 56;

export const KitMode = { SPRITE: 0, WINDOW: 1, BOX: 2, GLOW: 3 } as const;

/** BOX gradient shapes (`seed` byte of a BOX instance). 1-4 scale the colour by `k` across the box; FADE_UP / FADE_ALONG scale its coverage towards the top / the far end. */
export const BoxGrad = { NONE: 0, VERTICAL: 1, HORIZONTAL: 2, ROUND_U: 3, ROUND_V: 4, FADE_UP: 5, FADE_ALONG: 6 } as const;

export const FLICKER_CHANNELS = 16;
/** Channel 0 is always 1. 1..7 neon buzz, 8..11 beacon blinks (phase shifted), 12..15 dying tubes. */
export const FLICK_STEADY = 0;
export const FLICK_BUZZ = 1;
export const FLICK_BUZZ_COUNT = 7;
export const FLICK_BEACON = 8;
export const FLICK_BEACON_COUNT = 4;
export const FLICK_BROKEN = 12;
export const FLICK_BROKEN_COUNT = 4;

/** Vertex attribute layout for `Mesh` (`instances.attribs`). GL enums are passed in so this file needs no context. */
export function kitAttribs(gl: WebGL2RenderingContext) {
  return [
    { loc: 1, size: 3, offset: 0 },
    { loc: 2, size: 4, offset: 12 },
    { loc: 3, size: 2, offset: 28 },
    { loc: 4, size: 4, offset: 36, type: gl.UNSIGNED_SHORT, normalized: true },
    { loc: 5, size: 4, offset: 44, type: gl.UNSIGNED_BYTE, normalized: true },
    { loc: 6, size: 4, offset: 48, type: gl.UNSIGNED_BYTE, normalized: true },
    { loc: 7, size: 4, offset: 52, type: gl.UNSIGNED_BYTE, normalized: true },
  ];
}

export const KIT_VS = /* glsl */ `
#include <frame>
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 aPos;
layout(location = 2) in vec4 aAxes;
layout(location = 3) in vec2 aDepth;
layout(location = 4) in vec4 aUv;
layout(location = 5) in vec4 aTint;
layout(location = 6) in vec4 aEmis;
layout(location = 7) in vec4 aParam;
uniform vec4 uView;
uniform vec4 uFlick[4];
/** x = emissive multiplier, y = window halo size (world units), z = wetness, w = fade towards the fog colour. */
uniform vec4 uKit;
/** Baked atlas height / current atlas height: the shared atlas may grow (downwards) after these uvs were written. */
uniform float uVScale;
out vec2 vUv;
out vec2 vCorner;
/** BOX: px from the box centre. WINDOW: world units from the pane's top-left. */
out vec2 vLocal;
/** BOX: half size in px. WINDOW: pane size in world units. */
flat out vec2 vExtent;
flat out vec4 vTint;
flat out vec4 vEmis;
/** mode, coverage scale, seed (0..1), extra (0..255). */
flat out vec4 vParam;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

void main() {
  int mode = int(aParam.x * 255.0 + 0.5);
  int ch = int(aParam.y * 255.0 + 0.5);
  float flick = uFlick[ch >> 2][ch & 3];
  float seed = aParam.z;
  float extra = aParam.w * 255.0;
  vec2 c = aCorner;
  vec2 q = c;
  float cover = 1.0;
  float glow = flick;
  vLocal = vec2(0.0);
  vExtent = vec2(0.0);
  float pxPerUnit = abs(uView.x) * uTarget.x * 0.5;
  if (mode == 2) {
    // Grow by half a pixel on every side; the fragment stage turns the distance to the true edge into coverage.
    vec2 sizePx = max(vec2(length(aAxes.xy), length(aAxes.zw)) * pxPerUnit, vec2(1e-4));
    q = (c - 0.5) * ((sizePx + 1.0) / sizePx) + 0.5;
    vLocal = (c - 0.5) * (sizePx + 1.0);
    vExtent = sizePx * 0.5;
  } else if (mode == 1) {
    vec2 size = vec2(aAxes.x, aAxes.w);
    float m = uKit.y;
    vLocal = c * (size + 2.0 * m) - m;
    vExtent = size;
    q = vLocal / size;
    // Windows live: some switch on and off over seconds, some flicker like a TV.
    int anim = int(extra) >> 3;
    float t = uClock.x;
    if (anim == 1) {
      float period = 9.0 + seed * 14.0;
      float ph = t / period + seed * 37.0;
      float on = step(0.42, hash11(floor(ph) + seed * 113.0));
      float edge = fract(ph);
      // A short stutter right after switching.
      float stutter = edge < 0.012 ? step(0.5, hash11(floor(t * 30.0) + seed * 7.0)) : 1.0;
      glow *= on * stutter;
    } else if (anim == 2) {
      float k = floor(t * 9.0);
      float a = hash11(k + seed * 51.0);
      float b = hash11(k + 1.0 + seed * 51.0);
      glow *= 0.55 + 0.45 * mix(a, b, fract(t * 9.0));
    }
  }
  vec2 p = aPos.xy + aAxes.xy * q.x + aAxes.zw * q.y;
  p.y -= (aPos.z - uCamera.y) * mix(aDepth.y, aDepth.x, c.y);
  vUv = mix(aUv.xy, aUv.zw, c) * vec2(1.0, uVScale);
  vCorner = c;
  vTint = aTint;
  vEmis = vec4(aEmis.rgb * (aEmis.a * 8.0 * glow * uKit.x), glow);
  vParam = vec4(float(mode), cover, seed, extra);
  gl_Position = vec4(p * uView.xy + uView.zw, 0.0, 1.0);
}
`;

export const KIT_FS = /* glsl */ `
#include <light>
#include <scene_out>
in vec2 vUv;
in vec2 vCorner;
in vec2 vLocal;
flat in vec2 vExtent;
flat in vec4 vTint;
flat in vec4 vEmis;
flat in vec4 vParam;
uniform sampler2D uAtlas;
uniform vec4 uKit;
uniform vec3 uFogColor;
out vec4 fragColor;

void main() {
  int mode = int(vParam.x + 0.5);
  vec4 s = texture(uAtlas, vUv);
  vec4 o;
  if (mode == 0) {
    vec3 light = sceneLight();
    vec3 shade = mix(vec3(1.0), light / max(uAmbient.rgb, vec3(0.04)), vTint.a);
    vec3 glint = max(light - uAmbient.rgb, 0.0);
    vec3 c = vTint.rgb * s.b * shade + vEmis.rgb * s.r + s.g * (vTint.rgb * shade * 0.6 + glint * (0.25 + 0.75 * uKit.z));
    c = mix(c, uFogColor * s.a, uKit.w);
    o = vec4(c, s.a);
  } else if (mode == 1) {
    vec2 size = vExtent;
    vec2 n = vLocal / size;
    vec2 dd = max(max(-vLocal, vLocal - size), 0.0);
    float dOut = length(dd);
    float cov = clamp(1.0 - dOut * uCamera.w, 0.0, 1.0);
    float seed = vParam.z;
    int style = int(vParam.w + 0.5) & 7;
    // Interior: brighter under the ceiling light, dimmer into the corners.
    float v = 0.62 + 0.5 * (1.0 - n.y);
    v *= 1.0 - 0.3 * abs(n.x - 0.5);
    // No two rooms are lit alike.
    v *= 0.72 + 0.5 * fract(seed * 13.7);
    if (style == 1) {
      // Blinds, lowered part of the way.
      float lowered = 0.35 + 0.65 * fract(seed * 7.31);
      float rows = n.y * 9.0;
      float w = fwidth(rows);
      float slat = smoothstep(0.0, 0.2 + w, fract(rows)) * smoothstep(1.0, 0.8 - w, fract(rows));
      slat = mix(slat, 0.7, clamp(w * 1.5 - 0.3, 0.0, 1.0));
      v *= mix(1.0, 0.42 + 0.58 * slat, step(n.y, lowered));
    } else if (style == 2) {
      // Curtains drawn part of the way from both sides.
      float open = 0.1 + 0.32 * fract(seed * 5.17);
      float cx = abs(n.x - 0.5);
      float drape = smoothstep(open - 0.03, open + 0.03, cx);
      v *= mix(1.0, 0.5 + 0.12 * sin(n.x * 60.0), drape);
    } else if (style == 3) {
      // Office: a ceiling strip light over a dimmer room.
      v = 0.5 + 0.75 * smoothstep(0.3, 0.2, n.y) * smoothstep(0.06, 0.1, n.y);
    } else if (style == 4) {
      // A dark shape in the room: furniture, a plant, someone at the window.
      float bump = 0.72 - 0.2 * smoothstep(0.22, 0.0, abs(n.x - (0.25 + 0.5 * fract(seed * 3.7))));
      v *= 1.0 - 0.6 * smoothstep(bump, bump + 0.05, n.y);
    }
    // Mullion and transom.
    if ((int(vParam.w + 0.5) & 4) == 0 && size.x > 14.0) {
      float mx = abs(vLocal.x - size.x * 0.5);
      v *= 1.0 - 0.75 * clamp(1.0 - (mx - 0.6) * uCamera.w, 0.0, 1.0);
    }
    float halo = max(1.0 - dOut / max(uKit.y, 1e-3), 0.0);
    halo = halo * halo * 0.3 * (1.0 - cov);
    float lit = smoothstep(0.0, 0.2, vEmis.a);
    o = vec4(vEmis.rgb * (v * cov + halo), cov * lit);
  } else if (mode == 2) {
    vec2 d = vExtent - abs(vLocal);
    vec2 lim = min(vec2(1.0), 2.0 * vExtent);
    float cov = clamp(d.x + 0.5, 0.0, lim.x) * clamp(d.y + 0.5, 0.0, lim.y);
    int grad = int(vParam.z * 255.0 + 0.5);
    float k = vParam.w / 127.0;
    float g = 1.0;
    if (grad == 1) g = mix(1.0, k, vCorner.y);
    else if (grad == 2) g = mix(1.0, k, vCorner.x);
    else if (grad == 3) g = mix(k, 1.0, 1.0 - abs(vCorner.x * 2.0 - 1.0));
    else if (grad == 4) g = mix(k, 1.0, 1.0 - abs(vCorner.y * 2.0 - 1.0));
    // Fades change the coverage instead: cables that vanish into the dark above.
    else if (grad == 5) cov *= mix(k, 1.0, vCorner.y);
    else if (grad == 6) cov *= mix(1.0, k, vCorner.x);
    vec3 c = vTint.rgb * g * mix(vec3(1.0), sceneLight() / max(uAmbient.rgb, vec3(0.04)), vTint.a) + vEmis.rgb;
    c = mix(c, uFogColor, uKit.w);
    o = vec4(c, 1.0) * cov;
  } else {
    float d = length(vCorner * 2.0 - 1.0);
    float g = pow(max(1.0 - d, 0.0), max(vParam.w / 32.0, 0.25));
    o = vec4(vEmis.rgb * g, 0.0);
  }
  fragColor = sceneOut(o);
}
`;

/** CSS colour with only the blue channel set: albedo value 0..1. */
export function chB(v: number, a = 1): string {
  return `rgba(0,0,${Math.round(clamp01(v) * 255)},${a})`;
}

/** CSS colour with only the red channel set: emissive mask 0..1 (paint with "lighter" over albedo). */
export function chR(v: number, a = 1): string {
  return `rgba(${Math.round(clamp01(v) * 255)},0,0,${a})`;
}

/** CSS colour with only the green channel set: sheen 0..1 (paint with "lighter" over albedo). */
export function chG(v: number, a = 1): string {
  return `rgba(0,${Math.round(clamp01(v) * 255)},0,${a})`;
}

/** Albedo value plus sheen in one colour (opaque surfaces that glint a little). */
export function chBG(v: number, sheen: number, a = 1): string {
  return `rgba(0,${Math.round(clamp01(sheen) * 255)},${Math.round(clamp01(v) * 255)},${a})`;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function byte(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
}

/**
 * Growable instance buffer. Used at `setLevel` only (it allocates); the
 * finished bytes go to a `Mesh` and the writer can be dropped or reused.
 */
export class KitWriter {
  count = 0;
  /** Roof parallax applied to the following instances: roof line and depth at the quad's bottom / top. */
  private roofY = 0;
  private d0 = 0;
  private d1 = 0;
  private buf: ArrayBuffer;
  private f32: Float32Array;
  private u16: Uint16Array;
  private u8: Uint8Array;
  private capacity: number;
  /** The atlas' white texel, for modes that take no sprite. */
  private wu = 0;
  private wv = 0;

  constructor(capacity = 2048) {
    this.capacity = capacity;
    this.buf = new ArrayBuffer(capacity * KIT_STRIDE);
    this.f32 = new Float32Array(this.buf);
    this.u16 = new Uint16Array(this.buf);
    this.u8 = new Uint8Array(this.buf);
  }

  reset(white: Region): void {
    this.count = 0;
    this.roofY = this.d0 = this.d1 = 0;
    this.wu = (white.u0 + white.u1) * 0.5;
    this.wv = (white.v0 + white.v1) * 0.5;
  }

  /** The following instances lie on a roof at `roofY`, `d0` deep at their bottom edge and `d1` at their top edge. */
  depth(roofY: number, d0: number, d1 = d0): void {
    this.roofY = roofY;
    this.d0 = d0;
    this.d1 = d1;
  }

  /** Back to the play plane. */
  flat(): void {
    this.roofY = this.d0 = this.d1 = 0;
  }

  /** The written bytes (a view; upload it before writing more). */
  bytes(): Uint8Array {
    return new Uint8Array(this.buf, 0, this.count * KIT_STRIDE);
  }

  private grow(): void {
    const next = new ArrayBuffer(this.capacity * 2 * KIT_STRIDE);
    new Uint8Array(next).set(this.u8);
    this.capacity *= 2;
    this.buf = next;
    this.f32 = new Float32Array(next);
    this.u16 = new Uint16Array(next);
    this.u8 = new Uint8Array(next);
  }

  /** One raw record. Colours are 0xRRGGBB; `lit` 0..1; `gain` 0..8; `flick` a flicker channel; `seed` and `extra` bytes. */
  put(
    x: number,
    y: number,
    ux: number,
    uy: number,
    vx: number,
    vy: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    tint: number,
    lit: number,
    emis: number,
    gain: number,
    mode: number,
    flick: number,
    seed: number,
    extra: number,
  ): void {
    if (this.count === this.capacity) this.grow();
    const i = this.count++;
    const f = this.f32;
    const o = i * (KIT_STRIDE / 4);
    f[o] = x;
    f[o + 1] = y;
    f[o + 2] = this.roofY;
    f[o + 3] = ux;
    f[o + 4] = uy;
    f[o + 5] = vx;
    f[o + 6] = vy;
    f[o + 7] = this.d0;
    f[o + 8] = this.d1;
    const s = i * (KIT_STRIDE / 2) + 18;
    const u = this.u16;
    u[s] = Math.round(clamp01(u0) * 65535);
    u[s + 1] = Math.round(clamp01(v0) * 65535);
    u[s + 2] = Math.round(clamp01(u1) * 65535);
    u[s + 3] = Math.round(clamp01(v1) * 65535);
    const b = this.u8;
    const k = i * KIT_STRIDE + 44;
    b[k] = (tint >> 16) & 255;
    b[k + 1] = (tint >> 8) & 255;
    b[k + 2] = tint & 255;
    b[k + 3] = byte(lit);
    b[k + 4] = (emis >> 16) & 255;
    b[k + 5] = (emis >> 8) & 255;
    b[k + 6] = emis & 255;
    b[k + 7] = byte(gain / 8);
    b[k + 8] = mode;
    b[k + 9] = flick & 255;
    b[k + 10] = seed & 255;
    b[k + 11] = extra & 255;
  }

  /** Atlas sprite with its top-left at (x, y). Negative `w` mirrors it. */
  sprite(r: Region, x: number, y: number, w: number, h: number, tint: number, lit = 1, emis = 0, gain = 0, flick = 0): void {
    if (w < 0) this.put(x - w, y, w, 0, 0, h, r.u0, r.v0, r.u1, r.v1, tint, lit, emis, gain, KitMode.SPRITE, flick, 0, 0);
    else this.put(x, y, w, 0, 0, h, r.u0, r.v0, r.u1, r.v1, tint, lit, emis, gain, KitMode.SPRITE, flick, 0, 0);
  }

  /** Sprite at its painted size, bottom-centre at (x, y), scaled. */
  stand(r: Region, x: number, y: number, scale: number, tint: number, lit = 1, emis = 0, gain = 0, flick = 0, mirror = false): void {
    const w = r.w * scale;
    const h = r.h * scale;
    this.sprite(r, mirror ? x + w * 0.5 : x - w * 0.5, y - h, mirror ? -w : w, h, tint, lit, emis, gain, flick);
  }

  /** Solid anti-aliased box. `grad` is a BoxGrad, `k` the brightness at the gradient's far end (0..2). */
  box(x: number, y: number, w: number, h: number, tint: number, lit = 1, grad = 0, k = 1, emis = 0, gain = 0, flick = 0): void {
    this.put(x, y, w, 0, 0, h, this.wu, this.wv, this.wu, this.wv, tint, lit, emis, gain, KitMode.BOX, flick, grad, Math.round(k * 127));
  }

  /** Anti-aliased line from (x0, y0) to (x1, y1), `width` wide (butt ends). */
  line(x0: number, y0: number, x1: number, y1: number, width: number, tint: number, lit = 1, emis = 0, gain = 0, flick = 0): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-4) return;
    const nx = (-dy / len) * width;
    const ny = (dx / len) * width;
    this.put(x0 - nx * 0.5, y0 - ny * 0.5, dx, dy, nx, ny, this.wu, this.wv, this.wu, this.wv, tint, lit, emis, gain, KitMode.BOX, flick, 0, 127);
  }

  /** Lit window pane. `style` 0..7 (see KIT_FS), `anim` 0 steady, 1 switches on/off, 2 TV flicker. */
  window(x: number, y: number, w: number, h: number, color: number, gain: number, style: number, anim: number, seed: number): void {
    this.put(x, y, w, 0, 0, h, this.wu, this.wv, this.wu, this.wv, 0, 0, color, gain, KitMode.WINDOW, 0, seed, (style & 7) | (anim << 3));
  }

  /** Additive soft glow centred on (x, y). `falloff` 1 linear .. 4 tight core. */
  glow(x: number, y: number, rx: number, ry: number, color: number, gain: number, flick = 0, falloff = 2): void {
    this.put(x - rx, y - ry, rx * 2, 0, 0, ry * 2, this.wu, this.wv, this.wu, this.wv, 0, 0, color, gain, KitMode.GLOW, flick, 0, Math.round(falloff * 32));
  }
}

function fract(x: number): number {
  return x - Math.floor(x);
}

/** Cheap stable hash of a number, 0..1. */
function hash(n: number): number {
  return fract(Math.sin(n * 127.1 + 311.7) * 43758.5453);
}

/**
 * Fill `out` (FLICKER_CHANNELS floats) with this frame's flicker levels.
 * `t` in seconds. No allocation.
 */
export function updateFlicker(out: Float32Array, t: number): void {
  out[FLICK_STEADY] = 1;
  // Neon buzz: steady, with a short burst of dips every few seconds and a faint mains shimmer.
  for (let i = 0; i < FLICK_BUZZ_COUNT; i++) {
    const slot = Math.floor(t * 0.9 + i * 0.37);
    const burst = hash(slot * 7.13 + i * 31.7) > 0.82;
    let v = 0.94 + 0.06 * Math.sin(t * 43 + i * 2.1);
    if (burst) {
      const f = hash(Math.floor(t * 22) + i * 17.3);
      if (f > 0.55) v *= 0.35 + 0.3 * hash(f * 91);
    }
    out[FLICK_BUZZ + i] = v;
  }
  // Beacons: a short flash, then a quick decay, once every 1.3 s.
  for (let i = 0; i < FLICK_BEACON_COUNT; i++) {
    const ph = fract(t / 1.3 + i / FLICK_BEACON_COUNT + 0.11 * i);
    out[FLICK_BEACON + i] = ph < 0.1 ? 1 : ph < 0.3 ? (0.3 - ph) / 0.2 : 0.04;
  }
  // Dying tubes: mostly dark, stuttering back on.
  for (let i = 0; i < FLICK_BROKEN_COUNT; i++) {
    const slot = Math.floor(t * 0.6 + i * 0.61);
    const awake = hash(slot * 3.7 + i * 53.1) > 0.45;
    let v = 0.12;
    if (awake) v = hash(Math.floor(t * 17) + i * 29.9) > 0.3 ? 1 : 0.2;
    out[FLICK_BROKEN + i] = v;
  }
}
