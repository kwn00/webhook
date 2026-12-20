/**
 * Facade surfaces of the Buildings layer: the instanced program that draws
 * every large opaque wall (play-plane facades, their roof top faces, the dim
 * back buildings) and the small tiling material textures it samples.
 *
 * Materials are greyscale pairs (value, gloss) painted once per context with
 * Canvas 2D and packed two to a texture, so they cost 4 MB in total and never
 * depend on the day: the palette comes in as two lit albedo colours (value 0
 * and value 1), which keeps every facade inside the "darkest shapes on the
 * play plane" range whatever the palette. Gloss marks glass and wet patches:
 * it picks up a faint sky gradient and the coloured light around it.
 *
 * A material is a grid of modules (one window bay x one storey); a tile
 * holds `cols x rows` of them with painted variation. The builder stretches
 * the module width so a whole number fits each building, and places the lit
 * window instances exactly on the painted openings (`MatSpec.win`).
 */
import { Rng } from "@/game/rng";
import type { GLState } from "../core/context";
import { Texture } from "../core/texture";

export const Mat = { GLASS: 0, CONCRETE: 1, BRICK: 2, CORRUGATED: 3, ROOF: 4, TOWER: 5 } as const;

export interface MatSpec {
  /** Module size in world units. */
  modW: number;
  modH: number;
  /** Modules per tile. */
  cols: number;
  rows: number;
  /** Window opening inside a module (fractions of the module): x0, y0, x1, y1. */
  win: readonly [number, number, number, number];
  /** Per tile module (row-major): 1 = has a window opening. */
  open: Uint8Array;
}

const TILE = 512;

function spec(modW: number, modH: number, cols: number, rows: number, win: readonly [number, number, number, number]): MatSpec {
  return { modW, modH, cols, rows, win, open: new Uint8Array(cols * rows).fill(1) };
}

/** Indexed by `Mat`. ROOF has no modules (it tiles 256 x 256 world units). */
export const MATS: readonly MatSpec[] = [
  spec(30, 56, 6, 4, [1.7 / 30, 1.6 / 56, 28.3 / 30, 39.4 / 56]),
  spec(46, 56, 4, 4, [10 / 46, 9 / 56, 36 / 46, 41 / 56]),
  spec(40, 54, 4, 4, [9 / 40, 9 / 54, 31 / 40, 40.5 / 54]),
  spec(60, 60, 3, 4, [9 / 60, 8 / 60, 51 / 60, 21 / 60]),
  spec(256, 256, 1, 1, [0, 0, 1, 1]),
  spec(20, 60, 8, 4, [3.6 / 20, 2 / 60, 18.4 / 20, 55 / 60]),
];
// Corrugated sheds: a few modules carry a louvre instead of a window.
MATS[Mat.CORRUGATED].open[1] = 0;
MATS[Mat.CORRUGATED].open[6] = 0;
MATS[Mat.CORRUGATED].open[11] = 0;

/** Floats per facade instance: x, y, w, h, uv scale x/y, uv offset x/y, roof depth, cornice height, then 4 bytes. */
export const FACADE_STRIDE = 44;

export function facadeAttribs(gl: WebGL2RenderingContext) {
  return [
    { loc: 1, size: 4, offset: 0 },
    { loc: 2, size: 4, offset: 16 },
    { loc: 3, size: 2, offset: 32 },
    { loc: 4, size: 4, offset: 40, type: gl.UNSIGNED_BYTE, normalized: true },
  ];
}

/** Growable facade instance buffer (setLevel only). */
export class FacadeWriter {
  count = 0;
  private buf = new ArrayBuffer(256 * FACADE_STRIDE);
  private f32 = new Float32Array(this.buf);
  private u8 = new Uint8Array(this.buf);
  private capacity = 256;

  reset(): void {
    this.count = 0;
  }

  bytes(): Uint8Array {
    return new Uint8Array(this.buf, 0, this.count * FACADE_STRIDE);
  }

  /**
   * A wall: rect in world (or plane) units, material, uv = local * (su, sv) + (ou, ov).
   * `cornice` is the plain band under the roof line; `shade` 0..1 varies the brightness per building.
   */
  wall(x: number, y: number, w: number, h: number, mat: number, su: number, sv: number, ou: number, ov: number, cornice: number, seed: number, shade: number): void {
    this.put(x, y, w, h, su, sv, ou, ov, 0, cornice, mat, seed, 0, shade);
  }

  /** A roof top face: its front edge is the roof line (x .. x + w at y), `depth` how far back it reaches (parallax per unit of camera height). */
  roof(x: number, y: number, w: number, depth: number, su: number, sv: number, ou: number, ov: number, seed: number, shade: number): void {
    this.put(x, y, w, 0, su, sv, ou, ov, depth, 0, Mat.ROOF, seed, 1, shade);
  }

  private put(
    x: number,
    y: number,
    w: number,
    h: number,
    su: number,
    sv: number,
    ou: number,
    ov: number,
    depth: number,
    cornice: number,
    mat: number,
    seed: number,
    flags: number,
    shade: number,
  ): void {
    if (this.count === this.capacity) {
      const next = new ArrayBuffer(this.capacity * 2 * FACADE_STRIDE);
      new Uint8Array(next).set(this.u8);
      this.capacity *= 2;
      this.buf = next;
      this.f32 = new Float32Array(next);
      this.u8 = new Uint8Array(next);
    }
    const i = this.count++;
    const f = this.f32;
    const o = i * (FACADE_STRIDE / 4);
    f[o] = x;
    f[o + 1] = y;
    f[o + 2] = w;
    f[o + 3] = h;
    f[o + 4] = su;
    f[o + 5] = sv;
    f[o + 6] = ou;
    f[o + 7] = ov;
    f[o + 8] = depth;
    f[o + 9] = cornice;
    const b = this.u8;
    const k = i * FACADE_STRIDE + 40;
    b[k] = mat;
    b[k + 1] = seed & 255;
    b[k + 2] = flags;
    b[k + 3] = Math.max(0, Math.min(255, Math.round(shade * 255)));
  }
}

export const FACADE_VS = /* glsl */ `
#include <frame>
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aRect;
layout(location = 2) in vec4 aUvT;
layout(location = 3) in vec2 aExt;
layout(location = 4) in vec4 aMat;
uniform vec4 uView;
out vec2 vLocal;
out vec2 vUv;
out float vWorldY;
flat out vec2 vSize;
flat out vec4 vMat;
flat out vec2 vExt;
void main() {
  vec2 c = aCorner;
  vec2 size = aRect.zw;
  vec2 local = c * size;
  vec2 p = aRect.xy + local;
  if (aExt.x > 0.0) {
    // Top face: from the roof line back to depth aExt.x. Seen from below it has no height at all.
    float d = max((aRect.y - uCamera.y) * aExt.x, 0.0);
    float t = 1.0 - c.y;
    p.y = aRect.y - d * t;
    local.y = t;
    size.y = d;
  }
  vLocal = local;
  vUv = local * aUvT.xy + aUvT.zw;
  vWorldY = p.y;
  vSize = size;
  vMat = vec4(floor(aMat.x * 255.0 + 0.5), aMat.y, aMat.z * 255.0, aMat.w);
  vExt = aExt;
  gl_Position = vec4(p * uView.xy + uView.zw, 0.0, 1.0);
}
`;

export const FACADE_FS = /* glsl */ `
#include <light>
#include <scene_out>
in vec2 vLocal;
in vec2 vUv;
in float vWorldY;
flat in vec2 vSize;
flat in vec4 vMat;
flat in vec2 vExt;
uniform sampler2D uMatA;
uniform sampler2D uMatB;
uniform sampler2D uMatC;
/** Lit albedo at material value 0 and 1. */
uniform vec3 uDark;
uniform vec3 uLight;
/** What glass mirrors: the sky high up and the glowing air near the street. */
uniform vec3 uSkyHi;
uniform vec3 uSkyLo;
uniform vec3 uHaze;
uniform vec3 uFogColor;
/** x = fade towards the fog colour (back plane), y = wetness, z = street y, w = contrast of the material (back plane < 1). */
uniform vec4 uFx;
out vec4 fragColor;
void main() {
  int m = int(vMat.x + 0.5);
  vec2 dx = dFdx(vUv);
  vec2 dy = dFdy(vUv);
  vec4 t;
  if (m < 2) t = textureGrad(uMatA, vUv, dx, dy);
  else if (m < 4) t = textureGrad(uMatB, vUv, dx, dy);
  else t = textureGrad(uMatC, vUv, dx, dy);
  vec2 vg = (m & 1) == 1 ? t.ba : t.rg;
  float val = vg.x;
  float gloss = vg.y;
  vec3 light = sceneLight();
  vec3 spill = max(light - uAmbient.rgb, 0.0);
  float shade = 0.82 + 0.36 * vMat.w;
  vec3 c;
  if (vExt.x > 0.0) {
    // Roof top face: a little lighter than the walls (it faces the sky), fading with depth.
    float depth = vLocal.y;
    float v = val * (1.0 - 0.3 * depth) + 0.3;
    // Back parapet and the shadow it throws forward.
    v += 0.3 * smoothstep(0.9, 0.93, depth) - 0.22 * smoothstep(0.78, 0.9, depth) * (1.0 - step(0.9, depth));
    // The front lip under the neon.
    v -= 0.16 * smoothstep(0.1, 0.0, depth);
    float side = min(vLocal.x, vSize.x - vLocal.x);
    v += 0.2 * smoothstep(5.0, 3.0, side) - 0.2 * smoothstep(9.0, 5.0, side) * step(5.0, side);
    c = mix(uDark, uLight, clamp(v, 0.0, 1.0)) * shade * light;
    // A roof faces the sky: it takes some of its colour, and mirrors it where water stands.
    c += uSkyLo * (0.07 + 0.05 * depth);
    float wet = gloss * (0.2 + 0.8 * uFx.y);
    c += wet * (spill * 0.3 + uSkyLo * 0.22 * uFx.y);
    // Never brighter than a dim surface: the neon line in front of it has to win.
    c = min(c, vec3(0.5));
    c = mix(c, uFogColor, 0.08 * depth + uFx.x);
  } else {
    float y = vLocal.y;
    float cap = vExt.y;
    float under = step(cap, y);
    // Cornice: a plain band with a lit top lip and a shadow line where the wall starts.
    float band = 0.4 + 0.16 * smoothstep(cap * 0.55, 0.0, y) - 0.2 * smoothstep(cap - 3.0, cap, y);
    val = mix(band, mix(0.36, val, uFx.w), under);
    gloss *= under;
    val *= 1.0 - 0.45 * under * smoothstep(cap + 7.0, cap, y);
    // Volume: a thin rim on the left edge, a soft shade on the right.
    float xl = vLocal.x;
    float xr = vSize.x - vLocal.x;
    val += 0.16 * smoothstep(3.5, 0.0, xl) - 0.14 * smoothstep(16.0, 0.0, xr);
    vec3 alb = mix(uDark, uLight, clamp(val, 0.0, 1.0)) * shade;
    // Lighter under the roof edge, sinking into shadow further down.
    alb *= 0.78 + 0.5 * exp(-y / 210.0);
    c = alb * light;
    // Walls stay dark whatever shines on them: neon tints a wall, it never turns it into a bright slab
    // (play-plane solids are the darkest shapes on screen). A soft knee: untouched below ~0.29, 0.5 at 1.
    float peak = max(c.r, max(c.g, c.b));
    c *= min(1.0, (0.2 + 0.3 * peak) / max(peak, 1e-3));
    float h = clamp((vWorldY - 520.0) / 980.0, 0.0, 1.0);
    vec3 sky = mix(uSkyHi, uSkyLo, h * h);
    // Glass mirrors the sky in broad diagonal sheets.
    float sheet = sin((vLocal.x * 0.9 + vLocal.y) * 0.019 + vMat.y * 40.0);
    c += gloss * (sky * (0.3 + 0.4 * smoothstep(0.35, 1.0, sheet)) + spill * 0.24);
    // The street's haze climbs the lowest storeys; below the street everything sinks into the dark.
    float hz = smoothstep(uFx.z - 420.0, uFx.z + 30.0, vWorldY);
    c = mix(c, uHaze, hz * hz * 0.34);
    c *= 1.0 - 0.85 * smoothstep(uFx.z + 10.0, uFx.z + 280.0, vWorldY);
    c = mix(c, uFogColor, uFx.x);
  }
  fragColor = sceneOut(vec4(c, 1.0));
}
`;

// ---------------------------------------------------------------- material painting

/** Value + gloss canvases of one tile, painted in the material's world units with wrap-around. */
class Tile {
  readonly gv: CanvasRenderingContext2D;
  readonly gg: CanvasRenderingContext2D;
  private readonly cv: HTMLCanvasElement;
  private readonly cg: HTMLCanvasElement;
  readonly sx: number;
  readonly sy: number;

  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.cv = document.createElement("canvas");
    this.cg = document.createElement("canvas");
    this.cv.width = this.cg.width = TILE;
    this.cv.height = this.cg.height = TILE;
    const gv = this.cv.getContext("2d", { willReadFrequently: true });
    const gg = this.cg.getContext("2d", { willReadFrequently: true });
    if (!gv || !gg) throw new Error("2D canvas unavailable");
    this.gv = gv;
    this.gg = gg;
    this.sx = TILE / w;
    this.sy = TILE / h;
    gv.setTransform(this.sx, 0, 0, this.sy, 0, 0);
    gg.setTransform(this.sx, 0, 0, this.sy, 0, 0);
  }

  private static grey(v: number, a: number): string {
    const k = Math.round(Math.max(0, Math.min(1, v)) * 255);
    return `rgba(${k},${k},${k},${a})`;
  }

  /** Fill a rect with a value (and a gloss when given; gloss < 0 leaves the gloss alone). Wraps around the tile edges. */
  rect(x: number, y: number, w: number, h: number, v: number, gloss = -1, alpha = 1): void {
    this.gv.fillStyle = Tile.grey(v, alpha);
    if (gloss >= 0) this.gg.fillStyle = Tile.grey(gloss, alpha);
    for (let oy = -this.h; oy <= this.h; oy += this.h) {
      if (y + oy + h <= 0 || y + oy >= this.h) continue;
      for (let ox = -this.w; ox <= this.w; ox += this.w) {
        if (x + ox + w <= 0 || x + ox >= this.w) continue;
        this.gv.fillRect(x + ox, y + oy, w, h);
        if (gloss >= 0) this.gg.fillRect(x + ox, y + oy, w, h);
      }
    }
  }

  /** Vertical value gradient (v0 at y, v1 at y + h), with alpha per end. No wrap: keep it inside the tile. */
  fade(x: number, y: number, w: number, h: number, v0: number, a0: number, v1: number, a1: number): void {
    const g = this.gv.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, Tile.grey(v0, a0));
    g.addColorStop(1, Tile.grey(v1, a1));
    this.gv.fillStyle = g;
    this.gv.fillRect(x, y, w, h);
  }

  /** Soft ellipse in the value and/or gloss canvas (wrapping). */
  blob(x: number, y: number, rx: number, ry: number, v: number, vAlpha: number, gloss: number, gAlpha: number): void {
    for (let oy = -this.h; oy <= this.h; oy += this.h) {
      for (let ox = -this.w; ox <= this.w; ox += this.w) {
        const cx = x + ox;
        const cy = y + oy;
        if (cx + rx < 0 || cx - rx > this.w || cy + ry < 0 || cy - ry > this.h) continue;
        for (const [g, val, a] of [
          [this.gv, v, vAlpha],
          [this.gg, gloss, gAlpha],
        ] as const) {
          if (a <= 0) continue;
          g.save();
          g.translate(cx, cy);
          g.scale(rx, ry);
          const grad = g.createRadialGradient(0, 0, 0, 0, 0, 1);
          grad.addColorStop(0, Tile.grey(val, a));
          grad.addColorStop(0.7, Tile.grey(val, a * 0.85));
          grad.addColorStop(1, Tile.grey(val, 0));
          g.fillStyle = grad;
          g.fillRect(-1, -1, 2, 2);
          g.restore();
        }
      }
    }
  }

  /** Read both canvases back: one byte per texel each. */
  read(): { v: Uint8ClampedArray; g: Uint8ClampedArray } {
    const dv = this.gv.getImageData(0, 0, TILE, TILE).data;
    const dg = this.gg.getImageData(0, 0, TILE, TILE).data;
    const v = new Uint8ClampedArray(TILE * TILE);
    const g = new Uint8ClampedArray(TILE * TILE);
    for (let i = 0, j = 0; i < v.length; i++, j += 4) {
      v[i] = dv[j];
      g[i] = dg[j];
    }
    this.cv.width = this.cv.height = 0;
    this.cg.width = this.cg.height = 0;
    return { v, g };
  }
}

const NOISE = 256;

/** Tileable 3-octave value noise, NOISE x NOISE, 0..1. */
function makeNoise(seed: number): Float32Array {
  const rng = new Rng(seed);
  const out = new Float32Array(NOISE * NOISE);
  let amp = 0.5;
  let total = 0;
  for (let cells = 8; cells <= 32; cells *= 2) {
    const lattice = new Float32Array(cells * cells);
    for (let i = 0; i < lattice.length; i++) lattice[i] = rng.next();
    const step = NOISE / cells;
    for (let y = 0; y < NOISE; y++) {
      const fy = y / step;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      const r0 = (y0 % cells) * cells;
      const r1 = ((y0 + 1) % cells) * cells;
      for (let x = 0; x < NOISE; x++) {
        const fx = x / step;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const c0 = x0 % cells;
        const c1 = (x0 + 1) % cells;
        const a = lattice[r0 + c0] + (lattice[r0 + c1] - lattice[r0 + c0]) * sx;
        const b = lattice[r1 + c0] + (lattice[r1 + c1] - lattice[r1 + c0]) * sx;
        out[y * NOISE + x] += (a + (b - a) * sy) * amp;
      }
    }
    total += amp;
    amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

/**
 * Weather a painted tile: multiply the value by broad blotches (`blotch`
 * amplitude), vertical streaks (`streak`) and fine grain (`grain`). Glass
 * (gloss above 0.5) is left clean.
 */
function weather(v: Uint8ClampedArray, g: Uint8ClampedArray, noise: Float32Array, rng: Rng, blotch: number, streak: number, grain: number): void {
  const ox = rng.int(0, 255);
  const oy = rng.int(0, 255);
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const i = y * TILE + x;
      if (g[i] > 128) continue;
      // TILE = 2 * NOISE, so half-rate lookups tile exactly.
      const n = noise[(((y >> 1) + oy) & 255) * NOISE + (((x >> 1) + ox) & 255)];
      const s = noise[(((y >> 4) + oy) & 255) * NOISE + ((x * 2 + ox) & 255)];
      const f = noise[((y * 3 + ox) & 255) * NOISE + ((x * 3 + oy) & 255)];
      v[i] = v[i] * (1 + blotch * (n - 0.5) * 2 + streak * (s - 0.5) * 2 + grain * (f - 0.5) * 2);
    }
  }
}

function paintGlass(rng: Rng): Tile {
  const s = MATS[Mat.GLASS];
  const t = new Tile(s.cols * s.modW, s.rows * s.modH);
  t.rect(0, 0, t.w, t.h, 0.1, 0.8);
  for (let j = 0; j < s.rows; j++) {
    for (let i = 0; i < s.cols; i++) {
      const x = i * s.modW;
      const y = j * s.modH;
      // Vision glass: every pane mirrors a little differently.
      t.rect(x, y, s.modW, 41, 0.06 + 0.08 * rng.next(), 0.5 + 0.5 * rng.next());
      if (rng.chance(0.14)) {
        // Blinds left half-down behind the glass.
        const bh = rng.range(8, 30);
        t.rect(x + 1.5, y + 1.5, s.modW - 3, bh, 0.22, 0.25);
        for (let by = y + 3; by < y + bh; by += 2.4) t.rect(x + 1.5, by, s.modW - 3, 0.7, 0.13, 0.25);
      }
      // Spandrel panel between the floors.
      const sp = 0.2 + 0.06 * rng.next();
      t.rect(x, y + 41, s.modW, 15, sp, 0.3);
      t.rect(x, y + 41, s.modW, 1.1, 0.52, 0.2);
      t.rect(x, y + 55, s.modW, 1, 0.08, 0.2);
      t.rect(x + 3, y + 47.5, s.modW - 6, 0.7, sp - 0.07, 0.3);
    }
  }
  for (let i = 0; i < s.cols; i++) {
    const x = i * s.modW;
    // Mullions: a light aluminium fin with a shadow on its right.
    t.rect(x - 1.1, 0, 2.2, t.h, 0.56, 0.3);
    t.rect(x - 1.1, 0, 0.7, t.h, 0.8, 0.5);
    t.rect(x + 1.1, 0, 1.1, t.h, 0.03, 0.4);
  }
  return t;
}

function paintConcrete(rng: Rng): Tile {
  const s = MATS[Mat.CONCRETE];
  const t = new Tile(s.cols * s.modW, s.rows * s.modH);
  t.rect(0, 0, t.w, t.h, 0.36, 0.04);
  for (let j = 0; j < s.rows; j++) {
    for (let i = 0; i < s.cols; i++) {
      const x = i * s.modW;
      const y = j * s.modH;
      // Each precast panel is cast a slightly different grey.
      t.rect(x, y, s.modW, s.modH, 0.32 + 0.08 * rng.next(), 0.04);
      const ox = x + 10;
      const oy = y + 9;
      const ow = 26;
      const oh = 32;
      // Water runs down from the sill.
      if (rng.chance(0.6)) {
        const n = rng.int(1, 3);
        for (let k = 0; k < n; k++) {
          const sw = rng.range(2, 6);
          const sxp = ox - 2 + rng.range(0, ow + 4 - sw);
          const len = rng.range(7, 13);
          t.fade(sxp, oy + oh + 4, sw, len, 0.16, 0.75, 0.2, 0);
        }
      }
      // Recessed opening: dark reveal, glass, the shadow of the lintel, a pale sill.
      t.rect(ox - 2, oy - 2, ow + 4, oh + 4, 0.17, 0.05);
      t.rect(ox, oy, ow, oh, 0.06 + 0.05 * rng.next(), 0.6 + 0.4 * rng.next());
      t.rect(ox, oy, ow, 3.2, 0.02, 0.35);
      t.rect(ox + ow / 2 - 0.6, oy, 1.2, oh, 0.2, 0.1);
      t.rect(ox, oy + oh * 0.36, ow, 1, 0.19, 0.1);
      t.rect(ox - 4, oy + oh + 2, ow + 8, 2.4, 0.66, 0.12);
      t.rect(ox - 4, oy + oh + 4.4, ow + 8, 1.3, 0.14, 0.04);
      // Form-tie holes.
      for (const [hx, hy] of [
        [4, 5],
        [s.modW - 5, 5],
        [4, s.modH - 9],
        [s.modW - 5, s.modH - 9],
      ]) {
        t.rect(x + hx, y + hy, 1.3, 1.3, 0.2, 0.04);
      }
    }
  }
  // Panel joints, lit on one side.
  for (let i = 0; i < s.cols; i++) {
    t.rect(i * s.modW - 0.7, 0, 1.4, t.h, 0.15, 0.04);
    t.rect(i * s.modW + 0.7, 0, 0.8, t.h, 0.48, 0.04);
  }
  for (let j = 0; j < s.rows; j++) {
    t.rect(0, j * s.modH - 1, t.w, 2, 0.17, 0.04);
    t.rect(0, j * s.modH - 2.1, t.w, 1.1, 0.5, 0.04);
  }
  return t;
}

function paintBrick(rng: Rng): Tile {
  const s = MATS[Mat.BRICK];
  const t = new Tile(s.cols * s.modW, s.rows * s.modH);
  t.rect(0, 0, t.w, t.h, 0.17, 0.02);
  const course = 4.5;
  const brick = 10;
  const courses = Math.round(t.h / course);
  for (let c = 0; c < courses; c++) {
    const off = c % 2 === 0 ? 0 : brick / 2;
    for (let b = 0; b < t.w / brick; b++) {
      const r = rng.next();
      const v = r < 0.08 ? 0.22 : r > 0.93 ? 0.5 : 0.3 + 0.13 * rng.next();
      t.rect(b * brick + off + 0.45, c * course + 0.45, brick - 0.9, course - 0.9, v, 0.02);
    }
  }
  for (let j = 0; j < s.rows; j++) {
    const y = j * s.modH;
    // Stone string course at every floor.
    t.rect(0, y + s.modH - 4.5, t.w, 4.5, 0.52, 0.06);
    t.rect(0, y + s.modH - 4.5, t.w, 0.9, 0.7, 0.06);
    t.rect(0, y + s.modH - 0.2, t.w, 1.3, 0.08, 0.02);
    for (let i = 0; i < s.cols; i++) {
      const x = i * s.modW;
      const ox = x + 9;
      const oy = y + 9;
      const ow = 22;
      const oh = 31.5;
      t.rect(ox - 1.6, oy - 1.6, ow + 3.2, oh + 3.2, 0.12, 0.03);
      t.rect(ox, oy, ow, oh, 0.06 + 0.05 * rng.next(), 0.6 + 0.4 * rng.next());
      t.rect(ox, oy, ow, 2.6, 0.02, 0.35);
      // Sash bars.
      t.rect(ox + ow / 2 - 0.55, oy, 1.1, oh, 0.2, 0.1);
      t.rect(ox, oy + oh * 0.42, ow, 1.1, 0.2, 0.1);
      // Lintel and sill.
      t.rect(ox - 3, oy - 6.1, ow + 6, 4.5, 0.58, 0.06);
      t.rect(ox - 3, oy - 6.1, ow + 6, 0.9, 0.76, 0.06);
      t.rect(ox - 3, oy + oh + 1.6, ow + 6, 2.9, 0.62, 0.08);
      t.rect(ox - 3, oy + oh + 4.5, ow + 6, 1.2, 0.08, 0.02);
    }
  }
  return t;
}

function paintCorrugated(rng: Rng): Tile {
  const s = MATS[Mat.CORRUGATED];
  const t = new Tile(s.cols * s.modW, s.rows * s.modH);
  t.rect(0, 0, t.w, t.h, 0.3, 0.06);
  // Ribs every 5 units: lit crest, dark valley.
  for (let x = 0; x < t.w; x += 5) {
    t.rect(x, 0, 1.3, t.h, 0.19, 0.04);
    t.rect(x + 1.3, 0, 1.2, t.h, 0.27, 0.06);
    t.rect(x + 2.5, 0, 1.4, t.h, 0.42, 0.14);
    t.rect(x + 3.9, 0, 1.1, t.h, 0.33, 0.08);
  }
  for (let j = 0; j < s.rows; j++) {
    const y = j * s.modH;
    // Sheet overlap with a row of fixings.
    t.rect(0, y + s.modH - 2, t.w, 2, 0.11, 0.04);
    t.rect(0, y + s.modH - 3.1, t.w, 1.1, 0.5, 0.2);
    for (let x = 2.5; x < t.w; x += 10) t.rect(x, y + s.modH - 6, 1.5, 1.5, 0.6, 0.3);
    for (let i = 0; i < s.cols; i++) {
      const x = i * s.modW;
      if (s.open[j * s.cols + i]) {
        // Clerestory slit window.
        const ox = x + 9;
        const oy = y + 8;
        t.rect(ox - 2, oy - 2, 46, 17, 0.13, 0.05);
        t.rect(ox, oy, 42, 13, 0.06 + 0.04 * rng.next(), 0.6 + 0.4 * rng.next());
        t.rect(ox, oy, 42, 2, 0.02, 0.3);
        t.rect(ox + 13.5, oy, 1, 13, 0.17, 0.1);
        t.rect(ox + 27.5, oy, 1, 13, 0.17, 0.1);
        t.rect(ox - 3, oy + 15, 48, 1.6, 0.55, 0.2);
      } else {
        // Louvre panel.
        t.rect(x + 14, y + 9, 32, 22, 0.12, 0.05);
        for (let ly = y + 11; ly < y + 29; ly += 3.4) {
          t.rect(x + 16, ly, 28, 1.5, 0.4, 0.2);
          t.rect(x + 16, ly + 1.5, 28, 1, 0.05, 0.05);
        }
      }
      // A patched sheet now and then.
      if (rng.chance(0.3)) {
        const px = x + rng.range(4, 30);
        const py = y + rng.range(28, 44);
        t.rect(px, py, rng.range(12, 22), rng.range(8, 12), 0.22 + 0.2 * rng.next(), 0.05, 0.55);
      }
    }
  }
  return t;
}

function paintTower(rng: Rng): Tile {
  const s = MATS[Mat.TOWER];
  const t = new Tile(s.cols * s.modW, s.rows * s.modH);
  t.rect(0, 0, t.w, t.h, 0.07, 0.9);
  for (let j = 0; j < s.rows; j++) {
    for (let i = 0; i < s.cols; i++) {
      const x = i * s.modW;
      const y = j * s.modH;
      t.rect(x, y, s.modW, s.modH, 0.04 + 0.07 * rng.next(), 0.55 + 0.45 * rng.next());
    }
    // Floor edge.
    t.rect(0, j * s.modH + 57, t.w, 3, 0.2, 0.3);
    t.rect(0, j * s.modH + 57, t.w, 0.8, 0.42, 0.3);
  }
  for (let i = 0; i < s.cols; i++) {
    const x = i * s.modW;
    // Vertical fins.
    t.rect(x - 1.7, 0, 3.4, t.h, 0.46, 0.3);
    t.rect(x - 1.7, 0, 0.9, t.h, 0.78, 0.5);
    t.rect(x + 1.7, 0, 1.4, t.h, 0.02, 0.5);
  }
  return t;
}

function paintRoof(rng: Rng): Tile {
  const t = new Tile(256, 256);
  t.rect(0, 0, 256, 256, 0.4, 0.05);
  // Membrane sheets.
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) t.rect(i * 64, j * 64, 64, 64, 0.36 + 0.09 * rng.next(), 0.05);
  }
  for (let i = 0; i < 12; i++) t.blob(rng.range(0, 256), rng.range(0, 256), rng.range(18, 50), rng.range(14, 40), 0.24, 0.5, 0, 0);
  for (let i = 0; i < 4; i++) {
    t.rect(i * 64 - 0.8, 0, 1.6, 256, 0.22, 0.05);
    t.rect(0, i * 64 - 1.5, 256, 3, 0.22, 0.05);
  }
  // Standing water: flat, wide, glossy.
  for (let i = 0; i < 9; i++) {
    const x = rng.range(0, 256);
    const y = rng.range(0, 256);
    const rx = rng.range(22, 56);
    const ry = rng.range(14, 30);
    t.blob(x, y, rx, ry, 0.2, 0.7, 1, 1);
  }
  return t;
}

/** The three material textures: A = glass | concrete, B = brick | corrugated, C = roof | tower (each value, gloss). */
export interface Materials {
  a: Texture;
  b: Texture;
  c: Texture;
}

function pack(st: GLState, p0: { v: Uint8ClampedArray; g: Uint8ClampedArray }, p1: { v: Uint8ClampedArray; g: Uint8ClampedArray }): Texture {
  const data = new Uint8Array(TILE * TILE * 4);
  for (let i = 0, o = 0; i < TILE * TILE; i++, o += 4) {
    data[o] = p0.v[i];
    data[o + 1] = p0.g[i];
    data[o + 2] = p1.v[i];
    data[o + 3] = p1.g[i];
  }
  return Texture.fromData(st, TILE, TILE, data, { wrap: "repeat", mipmaps: true });
}

/** Paint and upload the facade materials (call from `init`; the same on every day). */
export function createMaterials(st: GLState): Materials {
  const rng = new Rng(0x6ac1e5);
  const noise = makeNoise(0x51a7);
  const done = (t: Tile, blotch: number, streak: number, grain: number) => {
    const p = t.read();
    weather(p.v, p.g, noise, rng, blotch, streak, grain);
    return p;
  };
  const glass = done(paintGlass(rng), 0.08, 0.05, 0.03);
  const concrete = done(paintConcrete(rng), 0.2, 0.14, 0.07);
  const brick = done(paintBrick(rng), 0.18, 0.1, 0.06);
  const corrugated = done(paintCorrugated(rng), 0.12, 0.26, 0.05);
  const roof = done(paintRoof(rng), 0.2, 0.0, 0.16);
  const tower = done(paintTower(rng), 0.05, 0.04, 0.02);
  return { a: pack(st, glass, concrete), b: pack(st, brick, corrugated), c: pack(st, roof, tower) };
}

export function disposeMaterials(m: Materials | null): void {
  if (!m) return;
  m.a.dispose();
  m.b.dispose();
  m.c.dispose();
}
