/**
 * Foreground: what passes between the lens and the city (FRONT pass, `high`
 * quality only).
 *
 * Very sparse, dark, out-of-focus silhouettes on parallax 1.3-1.8: cable
 * bundles with a few dim bulbs, a gantry corner, antenna tips, a roof-edge box
 * with whips, steam wisps. Roughly one per 1.5 screens of travel, seeded by the
 * day, so the same course always has the same ones in the same places.
 *
 * They never hide gameplay:
 *   - cables and gantries hang from the top edge, antennas and steam rise from
 *     the bottom edge; the middle of the screen stays empty;
 *   - every fragment fades out near the player, the hook point, the aim's hit
 *     point and the next three drones ahead (in the fragment shader, so a long
 *     cable opens a hole exactly where it matters and keeps the rest);
 *   - colours are darker than anything on the play plane and the lights are
 *     dim, so nothing here reads as a platform or a target.
 *
 * Elements are anchored to a screen edge and slide sideways with their
 * parallax; vertically they follow the camera with the same parallax from the
 * moment they come into view, clamped so the cut edge never shows.
 *
 * Cost: one draw call (a custom batch program over the layer's own 0.6 MB R8
 * sheet), 1-12 quads while something is in view, nothing otherwise.
 */
import type { Level } from "@/game/level";
import { Rng } from "@/game/rng";
import type { Quality } from "../../../types";
import type { Region } from "../core/atlas";
import { BATCH_VS } from "../core/chunks";
import type { Program } from "../core/shader";
import { Texture } from "../core/texture";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import { type GLTheme, mixHex } from "../theme";
import { foregroundSheet, SHEET_H, SHEET_W, type SheetSprite, SPRITES } from "./foreground-sheet";

const FS = /* glsl */ `
#include <batch_frag>
#include <scene_out>
out vec4 fragColor;
/** Places to keep clear: xy = device px (origin bottom-left), z = radius where it is fully clear, w = 1 / width of the fade. */
uniform vec4 uClear[${6}];
void main() {
  vec4 c = batchColor();
  // The sheet is a one-channel coverage mask.
  if (int(vMode.x + 0.5) == 0) c = vColor * texture(uTex, vUv).r;
  float fade = 1.0;
  for (int i = 0; i < 6; i++) {
    vec4 p = uClear[i];
    fade *= clamp((distance(gl_FragCoord.xy, p.xy) - p.z) * p.w, 0.0, 1.0);
  }
  fragColor = sceneOut(c * (fade * fade * (3.0 - 2.0 * fade)));
}
`;

const CLEAR_POINTS = 6;
const MAX_ELEMENTS = 40;
/** Floats per element: camera x where it is centred, type, parallax, flip, seed, reference camera y, seen last frame. */
const STRIDE = 7;

const CABLE_A = 0;
const CABLE_B = 1;
const GANTRY = 2;
const ANTENNA = 3;
const MASTS = 4;
const STEAM = 5;

const SHEET: readonly SheetSprite[] = [SPRITES.cableA, SPRITES.cableB, SPRITES.gantry, SPRITES.antenna, SPRITES.masts, SPRITES.puffA, SPRITES.puffB];
/** Element type -> hangs from the top edge (true) or rises from the bottom one. */
const FROM_TOP: readonly boolean[] = [true, true, true, false, false, false];
/** Parallax range per type. */
const PARALLAX: readonly number[] = [1.3, 1.45, 1.3, 1.45, 1.6, 1.8, 1.5, 1.7, 1.45, 1.6, 1.35, 1.5];
const PUFFS = 5;

function region(tex: Texture, s: SheetSprite): Region {
  return { tex, u0: s.x / SHEET_W, v0: s.y / SHEET_H, u1: (s.x + s.w) / SHEET_W, v1: (s.y + s.h) / SHEET_H, w: s.w, h: s.h };
}

function fract(v: number): number {
  return v - Math.floor(v);
}

export class Foreground implements Layer {
  private program: Program | null = null;
  private tex: Texture | null = null;
  private regions: Region[] = [];
  private quality: Quality = "high";

  private readonly elements = new Float32Array(MAX_ELEMENTS * STRIDE);
  private count = 0;
  private readonly clear = new Float32Array(CLEAR_POINTS * 4);

  private dark = 0x000000;
  /** Silhouette opacity: lower on bright foggy or snowy days, where a dark shape would shout. */
  private opacity = 0.84;
  private bulb = 0xffc890;
  private beacon = 0xffffff;
  private steam = 0xffffff;

  init(rc: RenderCtx): void {
    this.quality = rc.quality;
    this.program = rc.programs.create("foreground", BATCH_VS, FS);
    const data = foregroundSheet();
    if (data) {
      const tex = Texture.fromData(rc.st, SHEET_W, SHEET_H, data, { format: "r8", mipmaps: true });
      this.tex = tex;
      this.regions = SHEET.map((s) => region(tex, s));
    }
  }

  setQuality(q: Quality): void {
    this.quality = q;
  }

  setLevel(level: Level, theme: GLTheme): void {
    // Darker than any building, with a breath of the day's air in it so it is not a hole in the picture.
    this.dark = mixHex(mixHex(theme.building.hex, 0x000000, 0.62), theme.haze.hex, 0.05);
    this.opacity = level.weather === "fog" ? 0.66 : level.weather === "snow" ? 0.72 : 0.84;
    this.bulb = mixHex(0xffc98e, theme.windows[0].hex, 0.3);
    this.beacon = mixHex(theme.haze.hex, 0xffffff, 0.7);
    this.steam = mixHex(theme.fog.hex, 0xffffff, 0.4);

    const rng = new Rng(level.seed ^ 0xf04e6);
    const e = this.elements;
    let n = 0;
    let last = -1;
    // The first screen stays clean; then about one element per 1.5 screens of camera travel.
    let x = level.start.x + rng.range(1500, 2300);
    while (x < level.finishX - 500 && n < MAX_ELEMENTS) {
      const roll = rng.next();
      let type = roll < 0.18 ? CABLE_A : roll < 0.36 ? CABLE_B : roll < 0.52 ? GANTRY : roll < 0.68 ? ANTENNA : roll < 0.83 ? MASTS : STEAM;
      if (type === last) type = (type + 1 + Math.floor(rng.next() * 4)) % 6;
      last = type;
      const o = n * STRIDE;
      e[o] = x;
      e[o + 1] = type;
      e[o + 2] = rng.range(PARALLAX[type * 2], PARALLAX[type * 2 + 1]);
      e[o + 3] = rng.chance(0.5) ? 1 : -1;
      e[o + 4] = rng.next();
      e[o + 5] = 0;
      e[o + 6] = 0;
      n++;
      x += rng.range(1500, 2300);
    }
    this.count = n;
  }

  /** One place the foreground must stay out of, in CSS px; `inner` is fully clear, fading back in up to `outer`. */
  private keepClear(f: FrameCtx, i: number, sx: number, sy: number, inner: number, outer: number): void {
    const v = f.view;
    const c = this.clear;
    const o = i * 4;
    c[o] = sx * v.dpr;
    c[o + 1] = v.pixelH - sy * v.dpr;
    c[o + 2] = inner * v.dpr;
    c[o + 3] = 1 / Math.max(1, (outer - inner) * v.dpr);
  }

  private clearPoints(f: FrameCtx): void {
    const v = f.view;
    const p = f.frame.player;
    const base = Math.min(v.cssW, v.cssH);
    const c = this.clear;
    // Unused slots sit far away with a zero radius: they fade nothing.
    for (let i = 0; i < CLEAR_POINTS; i++) {
      c[i * 4] = -1e6;
      c[i * 4 + 1] = -1e6;
      c[i * 4 + 2] = 0;
      c[i * 4 + 3] = 1;
    }
    this.keepClear(f, 0, v.sx(p.x), v.sy(p.y), base * 0.17, base * 0.44);
    const r0 = base * 0.085;
    const r1 = base * 0.24;
    if (p.hooked) this.keepClear(f, 1, v.sx(p.hookX), v.sy(p.hookY), r0, r1);
    const aim = f.frame.aim;
    if (aim && aim.hit) this.keepClear(f, 2, v.sx(aim.hx), v.sy(aim.hy), r0, r1);
    // The next drones ahead (anchors are sorted by x).
    const anchors = f.level.anchors;
    let lo = 0;
    let hi = anchors.length;
    const from = p.x - 80;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (anchors[mid].x < from) lo = mid + 1;
      else hi = mid;
    }
    for (let k = 0; k < 3 && lo + k < anchors.length; k++) {
      const a = anchors[lo + k];
      this.keepClear(f, 3 + k, v.sx(a.x), v.sy(a.y), r0, r1);
    }
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass !== Pass.FRONT || this.quality !== "high") return;
    const prog = this.program;
    const tex = this.tex;
    if (!prog || !tex || this.count === 0) return;
    const v = f.view;
    const b = f.batch;
    const t = f.t;
    const e = this.elements;
    const unit = Math.max(0.6, Math.min(1.5, v.cssH / 720));
    const half = v.cssW * 0.5;
    let begun = false;

    for (let i = 0; i < this.count; i++) {
      const o = i * STRIDE;
      const par = e[o + 2];
      const type = e[o + 1];
      // CSS px per sheet px: closer things are larger.
      const k = (type === GANTRY ? 1.7 : 2) * unit * (par / 1.45);
      const s = SHEET[type];
      const w = (type === STEAM ? 520 : s.w) * k;
      const sx = half + (e[o] - v.camX) * v.zoom * par + v.shakeX * par;
      if (sx + w * 0.5 < -40 || sx - w * 0.5 > v.cssW + 40) {
        e[o + 6] = 0;
        continue;
      }
      // Vertical parallax starts where the element came into view.
      if (e[o + 6] === 0) {
        e[o + 6] = 1;
        e[o + 5] = v.camY;
      }
      if (!begun) {
        begun = true;
        this.clearPoints(f);
        b.setView(v.screen);
        b.setProgram(prog);
        prog.u4fv("uClear", this.clear);
        b.setTexture(tex);
      }
      const flip = e[o + 3];
      const seed = e[o + 4];
      const top = FROM_TOP[type];
      const h = s.h * k;
      const hidden = s.hidden * k;
      let dy = -(v.camY - e[o + 5]) * v.zoom * (par - 1) * 0.9 + v.shakeY * par;
      if (top) dy = Math.max(-0.28 * h, Math.min(0.6 * hidden, dy));
      else dy = Math.max(-0.6 * hidden, Math.min(0.28 * h, dy));

      if (type === STEAM) {
        this.drawSteam(f, sx, dy, k, seed);
        continue;
      }
      // Cables swing a little in the wind.
      const sway = type <= CABLE_B ? Math.sin(t * 0.8 + seed * 40) * 1.6 * k : 0;
      const y0 = (top ? -hidden : v.cssH - (h - hidden)) + dy + sway;
      b.mode(1, 0, 0);
      b.spriteRot(this.regions[type], sx, y0 + h * 0.5, w * flip, h, 0, this.dark, this.opacity);

      const lights = s.lights;
      if (type <= CABLE_B) {
        // Dim warm bulbs; one of them is on its way out.
        const dead = Math.floor(seed * 16) % (lights.length >> 1);
        for (let j = 0; j < lights.length; j += 2) {
          const lx = sx + flip * (lights[j] - s.w * 0.5) * k;
          const ly = y0 + lights[j + 1] * k;
          let a = 0.86 + 0.14 * Math.sin(t * (2.1 + j) + seed * 50);
          if (j >> 1 === dead) a *= (Math.imul(Math.floor(t * 13) + j, 0x9e3779b1) >>> 0) % 7 < 3 ? 0.18 : 0.75;
          b.mode(1.05, 1, 0);
          b.glow(lx, ly, 17 * k, this.bulb, 0.26 * a, 2);
          b.mode(1.8, 1, 0);
          b.glow(lx, ly, 4.6 * k, this.bulb, 0.8 * a, 1.6);
        }
      } else if (lights.length > 0) {
        // A slow beacon on the tip.
        const beat = Math.max(0, Math.sin(t * 2.2 + seed * 30));
        const a = beat * beat * beat;
        const lx = sx + flip * (lights[0] - s.w * 0.5) * k;
        const ly = y0 + lights[1] * k;
        b.mode(1, 1, 0);
        b.glow(lx, ly, 16 * k, this.beacon, 0.16 * a, 2);
        b.mode(1.6, 1, 0);
        b.glow(lx, ly, 3.6 * k, this.beacon, 0.7 * a, 1.6);
      }
    }
    if (begun) b.setProgram(null);
  }

  /** A few torn puffs rising from below the picture, leaning with the wind. */
  private drawSteam(f: FrameCtx, sx: number, dy: number, k: number, seed: number): void {
    const b = f.batch;
    const v = f.view;
    const t = f.t;
    const lean = Math.max(-90, Math.min(90, f.env.wind * 0.3)) * k;
    b.mode(1, 0, 0);
    for (let j = 0; j < PUFFS; j++) {
      const ph = fract(t * 0.075 + j / PUFFS + seed);
      const spread = fract(seed * 7.3 + j * 0.37) - 0.5;
      const x = sx + spread * 190 * k + lean * ph * ph;
      const y = v.cssH + 40 * k - ph * 0.4 * v.cssH + dy;
      const size = (120 + 190 * ph) * k;
      const a = 0.5 * Math.min(1, ph * 4) * (1 - ph) * Math.sqrt(1 - ph);
      const spin = seed * 6 + j * 1.7 + t * 0.1 * (j % 2 === 0 ? 1 : -1);
      b.spriteRot(this.regions[5 + (j % 2)], x, y, size, size * 0.9, spin, this.steam, a);
    }
  }

  dispose(): void {
    this.tex?.dispose();
    this.program?.dispose();
    this.tex = null;
    this.program = null;
    this.regions = [];
    this.count = 0;
  }
}
