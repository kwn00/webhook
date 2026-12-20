/**
 * Buildings and towers: everything the player lands on, in three depths.
 *
 *   BACK   a seeded row of dim, fogged back buildings on a parallax plane
 *          right behind the play plane (no neon, never collidable)
 *   WORLD  roof top faces (pseudo-3D: they open up when the camera is above a
 *          roof) -> rooftop props standing at depth on them -> the facades,
 *          exactly on the collision rects -> windows, wall details, vertical
 *          neon signs -> the primary neon roof line and ledge-zip zone
 *
 * Everything but the neon edge is static: two instanced meshes written once
 * per level (`FacadeWriter` for the big opaque surfaces, `KitWriter` for the
 * small things), drawn as contiguous sub-ranges of the visible buildings. The
 * roof line and ledge zone are batch quads so their cores stay a constant
 * width in screen px at any zoom.
 */
import { LEDGE_GRAB, STREET_Y } from "@/game/constants";
import type { Level, Solid } from "@/game/level";
import { Rng } from "@/game/rng";
import type { Quality } from "../../../types";
import type { Region } from "../core/atlas";
import { Blend } from "../core/context";
import { Mesh } from "../core/mesh";
import type { Program } from "../core/shader";
import { type FrameCtx, type Layer, ParticleKind, Pass, type RenderCtx } from "../frame";
import { type GLTheme, type Rgb, mixHex } from "../theme";
import { FACADE_FS, FACADE_STRIDE, FACADE_VS, FacadeWriter, MATS, Mat, type Materials, createMaterials, disposeMaterials, facadeAttribs } from "./buildings-facade";
import {
  BoxGrad,
  FLICKER_CHANNELS,
  FLICK_BEACON,
  FLICK_BEACON_COUNT,
  FLICK_BROKEN,
  FLICK_BROKEN_COUNT,
  FLICK_BUZZ,
  FLICK_BUZZ_COUNT,
  KIT_FS,
  KIT_STRIDE,
  KIT_VS,
  KitWriter,
  kitAttribs,
  updateFlicker,
} from "./buildings-kit";
import { type BuildingSprites, SIGN_W, paintBuildingSprites } from "./buildings-sprites";

/** How far a roof's top face recedes: parallax per unit of camera height above the roof. */
const ROOF_DEPTH = 0.16;
/** Parallax factor of the back-building plane, and the camera height at which its units match the world's. */
const BACK_F = 0.86;
const BACK_REF_Y = 1000;
/** Back buildings sink this far into the air colour: clearly lighter and flatter than the play plane in front of them. */
const BACK_FADE = 0.74;
/** Aviation / obstruction lights: orange-red, clearly not the street's danger red. */
const AVIATION = 0xff5a2e;
/** Upper part of the ledge zone drawn at full brightness. */
const GRAB_BRIGHT = LEDGE_GRAB * 0.42;
/** Plain band under the roof line, per material. */
const CORNICE = [10, 16, 18, 12, 0, 22];
const SIGN_STRIDE = 8;
const BEACON_STRIDE = 6;
const VENT_STRIDE = 4;

function fract(x: number): number {
  return x - Math.floor(x);
}

export class Buildings implements Layer {
  private rc: RenderCtx | null = null;
  private facadeProg: Program | null = null;
  private kitProg: Program | null = null;
  private mats: Materials | null = null;
  private facadeMesh: Mesh | null = null;
  private kitMesh: Mesh | null = null;
  private low = false;

  /** Play-plane buildings sorted by x: x, y, w, h. */
  private rects = new Float32Array(0);
  private count = 0;
  /** Kit instance ranges per building (count + 1 entries each). */
  private propStart = new Int32Array(1);
  private detStart = new Int32Array(1);
  /** Facade instance layout: [back walls | roofs | walls]. */
  private roofBase = 0;
  private wallBase = 0;
  /** Back plane: x0, x1 per back building (sorted by x0) and their window ranges. */
  private backX = new Float32Array(0);
  private backCount = 0;
  private backWin = new Int32Array(1);

  /** Vertical signs: cx, cy, halfH, r, g, b, flicker channel, -. */
  private signs = new Float32Array(0);
  private signCount = 0;
  /** Blinking lamps: x, height above the roof, roof y, depth, flicker channel, -. */
  private beacons = new Float32Array(0);
  private beaconCount = 0;
  /** Smoking vents: x, roof y, depth, height. */
  private vents = new Float32Array(0);
  private ventNext = new Float32Array(0);
  private ventCount = 0;

  private readonly flick = new Float32Array(FLICKER_CHANNELS);
  private readonly backView = new Float32Array(4);
  private readonly backRect = new Float32Array(4);
  /** Facade palette as floats: lit albedo at material value 0 / 1, sky mirror colours, haze. */
  private readonly cDark = new Float32Array(3);
  private readonly cLight = new Float32Array(3);
  private readonly cSkyHi = new Float32Array(3);
  private readonly cSkyLo = new Float32Array(3);
  private readonly cHaze = new Float32Array(3);
  private readonly cBackFog = new Float32Array(3);
  private smokeColor = 0x202030;
  private atlasHeight = 1;
  private wetness = 0;

  init(rc: RenderCtx): void {
    this.rc = rc;
    this.facadeProg = rc.programs.create("facade", FACADE_VS, FACADE_FS);
    this.facadeProg.sampler("uMatA", 0);
    this.facadeProg.sampler("uMatB", 1);
    this.facadeProg.sampler("uMatC", 2);
    this.kitProg = rc.programs.create("building-kit", KIT_VS, KIT_FS);
    this.kitProg.sampler("uAtlas", 0);
    this.mats = createMaterials(rc.st);
  }

  setQuality(q: Quality): void {
    this.low = q === "low";
  }

  setLevel(level: Level, theme: GLTheme): void {
    const rc = this.rc;
    if (!rc) return;
    const gl = rc.gl;
    const list = level.solids.filter((s) => s.kind === "building" || s.kind === "tower").sort((a, b) => a.x - b.x);
    const n = list.length;
    this.count = n;
    this.rects = new Float32Array(n * 4);
    list.forEach((s, i) => this.rects.set([s.x, s.y, s.w, s.h], i * 4));
    this.propStart = new Int32Array(n + 1);
    this.detStart = new Int32Array(n + 1);

    this.setColors(theme);
    const sp = paintBuildingSprites(rc.atlas);
    const white = rc.atlas.white;
    this.atlasHeight = white.tex.height;
    const fw = new FacadeWriter();
    const kw = new KitWriter(8192);
    kw.reset(white);
    const signs: number[] = [];
    const beacons: number[] = [];
    const vents: number[] = [];
    const winColors = windowColors(theme);

    // Back plane.
    this.buildBack(level, fw, kw, winColors, sp, mixHex(theme.building.hex, theme.edge.hex, 0.45));
    this.roofBase = fw.count;

    const seedOf = (s: Solid, k: number) => (level.seed ^ Math.imul(s.style + 1, 0x9e3779b1) ^ Math.imul(k + 7, 0x85ebca6b)) >>> 0;
    const matOf = (s: Solid, seed: number) => (s.kind === "tower" ? Mat.TOWER : [Mat.GLASS, Mat.CONCRETE, Mat.BRICK, Mat.GLASS, Mat.CONCRETE, Mat.CORRUGATED, Mat.BRICK, Mat.GLASS][seed >>> 29]);

    // Roof top faces, then the props standing on them (far row first).
    for (let k = 0; k < n; k++) {
      const s = list[k];
      const rng = new Rng(seedOf(s, k) ^ 0x70f5);
      fw.roof(s.x, s.y, s.w, ROOF_DEPTH, 1 / 256, 0.62, rng.next(), rng.next(), k, rng.range(0.25, 0.75));
    }
    for (let k = 0; k < n; k++) {
      const s = list[k];
      this.propStart[k] = kw.count;
      // A tower that carries a crane mast gets no spire of its own.
      const crane = s.kind === "tower" && level.solids.some((o) => o.kind === "crane" && Math.abs(o.x + 60 - s.x) <= 2);
      this.buildProps(kw, sp, white, s, new Rng(seedOf(s, k) ^ 0x9a0b), theme, winColors, beacons, vents, !crane && s.kind === "tower");
    }
    this.propStart[n] = kw.count;
    kw.flat();

    // Facades and what hangs on them.
    this.wallBase = fw.count;
    for (let k = 0; k < n; k++) {
      const s = list[k];
      const seed = seedOf(s, k);
      const rng = new Rng(seed);
      const mat = matOf(s, seed);
      const m = MATS[mat];
      const cols = Math.max(1, Math.round(s.w / m.modW));
      const modW = s.w / cols;
      const colOff = rng.int(0, m.cols - 1);
      const rowOff = rng.int(0, m.rows - 1);
      const cap = CORNICE[mat];
      const sv = 1 / (m.modH * m.rows);
      fw.wall(s.x, s.y, s.w, s.h, mat, 1 / (modW * m.cols), sv, colOff / m.cols, rowOff / m.rows - cap * sv, cap, k, rng.range(0.2, 0.9));
      this.detStart[k] = kw.count;
      this.buildDetails(kw, sp, s, mat, cols, modW, colOff, rowOff, rng, theme, winColors, signs);
    }
    this.detStart[n] = kw.count;

    this.signs = new Float32Array(signs);
    this.signCount = signs.length / SIGN_STRIDE;
    this.beacons = new Float32Array(beacons);
    this.beaconCount = beacons.length / BEACON_STRIDE;
    this.vents = new Float32Array(vents);
    this.ventCount = vents.length / VENT_STRIDE;
    this.ventNext = new Float32Array(this.ventCount);

    this.facadeMesh?.dispose();
    this.kitMesh?.dispose();
    this.facadeMesh = new Mesh(rc.st, { instances: { data: fw.bytes(), stride: FACADE_STRIDE, attribs: facadeAttribs(gl) } });
    this.kitMesh = new Mesh(rc.st, { instances: { data: kw.bytes(), stride: KIT_STRIDE, attribs: kitAttribs(gl) } });
  }

  private setColors(th: GLTheme): void {
    const amb = th.ambient;
    const set = (out: Float32Array, c: Rgb, k: number, lit: boolean) => {
      out[0] = (c.r * k) / (lit ? Math.max(amb.r, 0.05) : 1);
      out[1] = (c.g * k) / (lit ? Math.max(amb.g, 0.05) : 1);
      out[2] = (c.b * k) / (lit ? Math.max(amb.b, 0.05) : 1);
    };
    // Value 0 sits just under the palette's building colour, value 1 at its outline colour.
    set(this.cDark, th.building, 0.55, true);
    const hi = mixHex(th.building.hex, th.edge.hex, 0.72);
    this.cLight[0] = ((hi >> 16) & 255) / 255 / Math.max(amb.r, 0.05);
    this.cLight[1] = ((hi >> 8) & 255) / 255 / Math.max(amb.g, 0.05);
    this.cLight[2] = (hi & 255) / 255 / Math.max(amb.b, 0.05);
    const hiSky = mixHex(th.skyTop.hex, th.skyBottom.hex, 0.6);
    this.cSkyHi[0] = ((hiSky >> 16) & 255) / 255;
    this.cSkyHi[1] = ((hiSky >> 8) & 255) / 255;
    this.cSkyHi[2] = (hiSky & 255) / 255;
    set(this.cSkyLo, th.skyHaze, 1.25, false);
    set(this.cHaze, th.haze, 0.42, false);
    // The back row fades into the air colour (barely darkened): a quiet, hazy mid-tone, one step lighter than the
    // facades in front of it and one step darker than the skyline behind it.
    const bf = mixHex(th.fog.hex, th.building.hex, 0.16);
    this.cBackFog[0] = ((bf >> 16) & 255) / 255;
    this.cBackFog[1] = ((bf >> 8) & 255) / 255;
    this.cBackFog[2] = (bf & 255) / 255;
    this.smokeColor = mixHex(mixHex(th.building.hex, th.edge.hex, 0.6), 0x8a90a8, 0.35);
  }

  // ---------------------------------------------------------------- level build

  private buildBack(level: Level, fw: FacadeWriter, kw: KitWriter, winColors: number[], sp: BuildingSprites, propTint: number): void {
    const rng = new Rng((level.seed ^ 0xbac4b1d) >>> 0);
    const xs: number[] = [];
    const wins: number[] = [];
    const end = (level.finishX + 2600) * BACK_F;
    let x = -1400;
    let roof = 1250;
    const mats = [Mat.CONCRETE, Mat.GLASS, Mat.BRICK, Mat.CONCRETE, Mat.GLASS, Mat.CORRUGATED];
    while (x < end) {
      const w = rng.range(150, 330);
      roof = Math.max(1060, Math.min(1470, roof + rng.range(-190, 190)));
      const top = rng.chance(0.07) ? roof - rng.range(120, 260) : roof;
      const mat = rng.pick(mats);
      const m = MATS[mat];
      const cols = Math.max(1, Math.round(w / m.modW));
      const modW = w / cols;
      const colOff = rng.int(0, m.cols - 1);
      const rowOff = rng.int(0, m.rows - 1);
      const cap = CORNICE[mat] * 0.7;
      const sv = 1 / (m.modH * m.rows);
      const h = 2300 - top;
      fw.wall(x, top, w, h, mat, 1 / (modW * m.cols), sv, colOff / m.cols, rowOff / m.rows - cap * sv, cap, xs.length, rng.range(0.1, 0.6));
      wins.push(kw.count);
      // Dim windows: fewer, no animation, no halo.
      const rows = Math.floor((STREET_Y + 40 - top - cap) / m.modH);
      const ratio = rng.range(0.06, 0.2);
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          if (!m.open[((j + rowOff) % m.rows) * m.cols + ((i + colOff) % m.cols)] || !rng.chance(ratio)) continue;
          kw.window(
            x + (i + m.win[0]) * modW,
            top + cap + (j + m.win[1]) * m.modH,
            (m.win[2] - m.win[0]) * modW,
            (m.win[3] - m.win[1]) * m.modH,
            winColors[rng.int(0, 3)],
            rng.range(0.7, 1.1),
            rng.pick(WINDOW_STYLES[mat]),
            0,
            rng.int(0, 255),
          );
        }
      }
      // A little roof clutter breaks up the box silhouettes.
      let px = x + rng.range(8, 60);
      while (px < x + w - 50) {
        const r = rng.next();
        if (r < 0.3) kw.sprite(sp.tank, px, top - 54, 40, 54, propTint, 1);
        else if (r < 0.5) kw.sprite(sp.hut, px, top - 38, 46, 38, propTint, 1);
        else if (r < 0.7) kw.sprite(sp.acRoof, px, top - 22, 36, 22, propTint, 1);
        else if (r < 0.85) kw.sprite(sp.mast, px, top - 86, 20, 86, propTint, 1);
        else kw.sprite(sp.dish, px, top - 26, 28, 26, propTint, 1);
        px += rng.range(70, 220);
      }
      xs.push(x, x + w);
      x += w + (rng.chance(0.45) ? rng.range(120, 460) : rng.range(-20, 50));
    }
    wins.push(kw.count);
    this.backX = new Float32Array(xs);
    this.backCount = xs.length / 2;
    this.backWin = new Int32Array(wins);
  }

  private buildProps(kw: KitWriter, sp: BuildingSprites, white: Region, s: Solid, rng: Rng, th: GLTheme, winColors: number[], beacons: number[], vents: number[], spire: boolean): void {
    const roofY = s.y;
    const x0 = s.x + 9;
    const x1 = s.x + s.w - 9;
    const base = mixHex(th.building.hex, th.edge.hex, 0.64);
    const tint = () => mixHex(base, th.building.hex, rng.range(0, 0.3));
    const beaconCh = () => FLICK_BEACON + rng.int(0, FLICK_BEACON_COUNT - 1);

    // Railing along the back parapet.
    if (rng.chance(0.45)) {
      kw.depth(roofY, ROOF_DEPTH * 0.93);
      const nr = Math.max(1, Math.round((s.w - 8) / 64));
      const rw = (s.w - 8) / nr;
      for (let i = 0; i < nr; i++) kw.sprite(sp.railing, s.x + 4 + i * rw, roofY - 9, rw, 9, base, 1);
    }

    if (spire) {
      const cx = s.x + s.w * rng.range(0.38, 0.62);
      const d = ROOF_DEPTH * 0.55;
      const ch = beaconCh();
      kw.depth(roofY, d);
      kw.stand(sp.spire, cx, roofY, 1, base, 1, AVIATION, 3.2, ch);
      kw.glow(cx, roofY - 186.6, 20, 20, AVIATION, 1.1, ch, 2);
      beacons.push(cx, 186.6, roofY, d, ch, 0);
    }

    // Back row: the tall things.
    let x = x0 + rng.range(0, 40);
    let d = ROOF_DEPTH * 0.8;
    kw.depth(roofY, d);
    while (x < x1 - 20) {
      const r = rng.next();
      if (r < 0.2 && x + 40 <= x1) {
        kw.sprite(sp.tank, x, roofY - 54, 40, 54, tint(), 1);
        x += 40;
      } else if (r < 0.4 && x + 46 <= x1) {
        const flip = rng.chance(0.5);
        kw.sprite(sp.hut, x, roofY - 38, flip ? -46 : 46, 38, tint(), 1, mixHex(rng.pick(winColors), 0xffd7a0, 0.5), 1.4);
        x += 46;
      } else if (r < 0.55 && s.kind !== "tower") {
        const ch = beaconCh();
        kw.sprite(sp.mast, x, roofY - 86, 20, 86, tint(), 1, AVIATION, 3, ch);
        kw.glow(x + 10, roofY - 83.4, 13, 13, AVIATION, 0.9, ch, 2);
        beacons.push(x + 10, 83.4, roofY, d, ch, 0);
        x += 20;
      } else if (r < 0.7 && x + 43 <= x1) {
        kw.sprite(sp.acRoof, x, roofY - 26, 43, 26, tint(), 1);
        x += 43;
      }
      x += rng.range(18, 90);
    }

    // Middle row: plant, vents, dishes, skylights.
    x = x0 + rng.range(0, 50);
    d = ROOF_DEPTH * 0.48;
    while (x < x1 - 14) {
      kw.depth(roofY, d);
      const r = rng.next();
      if (r < 0.22 && x + 36 <= x1) {
        kw.sprite(sp.acRoof, x, roofY - 22, rng.chance(0.5) ? -36 : 36, 22, tint(), 1);
        x += 36;
      } else if (r < 0.4) {
        kw.sprite(sp.vent, x, roofY - 26, 14, 26, tint(), 1);
        if (rng.chance(0.7)) vents.push(x + 7, roofY, d, 27);
        x += 14;
      } else if (r < 0.52 && x + 28 <= x1) {
        kw.sprite(sp.dish, x, roofY - 26, rng.chance(0.5) ? -28 : 28, 26, tint(), 1);
        x += 28;
      } else if (r < 0.64 && x + 72 <= x1) {
        kw.sprite(sp.pipes, x, roofY - 12, 72, 12, tint(), 1);
        x += 72;
      } else if (r < 0.78 && x + 50 <= x1) {
        // Skylight: a pane lying on the roof, glowing dimly from the room below.
        const sw = rng.range(34, 50);
        const c = mixHex(rng.pick(winColors), 0xffe2b8, 0.35);
        kw.depth(roofY, ROOF_DEPTH * 0.3, ROOF_DEPTH * 0.62);
        kw.sprite(white, x, roofY, sw, 0, mixHex(th.building.hex, th.edge.hex, 0.3), 0.6, c, 0.26);
        kw.sprite(white, x + sw * 0.5 - 0.8, roofY, 1.6, 0, base, 0.6);
        kw.depth(roofY, ROOF_DEPTH * 0.46);
        kw.glow(x + sw * 0.5, roofY - 8, sw * 0.8, 22, c, 0.14, 0, 1.5);
        x += sw;
      }
      x += rng.range(14, 80);
    }

    // Front row: almost empty so the roof line stays clean.
    if (s.w > 200 && rng.chance(0.5)) {
      kw.depth(roofY, ROOF_DEPTH * 0.2);
      const px = rng.range(x0 + 20, x1 - 92);
      kw.sprite(sp.pipes, px, roofY - 12, 72, 12, tint(), 1);
    }
  }

  private buildDetails(
    kw: KitWriter,
    sp: BuildingSprites,
    s: Solid,
    mat: number,
    cols: number,
    modW: number,
    colOff: number,
    rowOff: number,
    rng: Rng,
    th: GLTheme,
    winColors: number[],
    signs: number[],
  ): void {
    const m = MATS[mat];
    const cap = CORNICE[mat];
    const bottom = Math.min(s.y + s.h, STREET_Y + 50);
    const rows = Math.max(0, Math.floor((bottom - s.y - cap) / m.modH));
    const metal = mixHex(th.building.hex, th.edge.hex, 0.62);
    const styles = WINDOW_STYLES[mat];
    const glassy = mat === Mat.GLASS || mat === Mat.TOWER;

    // Lit windows, exactly on the painted openings. Offices light up in runs, flats one by one.
    const ratio = rng.range(0.2, 0.42);
    // Each building keeps to a small family of light colours.
    const c0 = winColors[rng.int(0, 1)];
    const c1 = winColors[rng.int(1, 2)];
    const c2 = winColors[rng.int(3, winColors.length - 1)];
    const ww = (m.win[2] - m.win[0]) * modW;
    const wh = (m.win[3] - m.win[1]) * m.modH;
    for (let j = 0; j < rows; j++) {
      let run = 0;
      let color = 0;
      let gain = 1;
      let style = 0;
      // Fewer lights towards the street, where the haze takes over.
      const rowRatio = ratio * (1 - 0.5 * Math.max(0, (s.y + cap + j * m.modH - (STREET_Y - 380)) / 380));
      for (let i = 0; i < cols; i++) {
        const open = m.open[((j + rowOff) % m.rows) * m.cols + ((i + colOff) % m.cols)] === 1;
        if (run > 0) run--;
        else if (rng.chance(glassy ? rowRatio * 0.42 : rowRatio)) {
          run = glassy ? rng.int(1, 4) : 1;
          const pick = rng.next();
          color = pick < 0.5 ? c0 : pick < 0.78 ? c1 : c2;
          gain = mat === Mat.TOWER ? rng.range(0.5, 0.8) : glassy ? rng.range(0.62, 0.95) : rng.range(0.85, 1.3);
        } else continue;
        style = rng.pick(styles);
        if (!open) continue;
        const r = rng.next();
        const anim = r < 0.05 ? 1 : r < 0.09 ? 2 : 0;
        kw.window(s.x + (i + m.win[0]) * modW, s.y + cap + (j + m.win[1]) * m.modH, ww, wh, color, gain, style, anim, rng.int(0, 255));
        run = Math.max(run - (glassy ? 0 : 1), 0);
      }
    }

    // One side carries the plumbing and the fire escape, the other the sign.
    const signLeft = rng.chance(0.5);
    if (!glassy) {
      const px = signLeft ? s.x + s.w - rng.range(9, 15) : s.x + rng.range(6, 12);
      kw.box(px, s.y + cap, 3.2, bottom - s.y - cap, metal, 1, BoxGrad.ROUND_U, 0.45);
      for (let y = s.y + cap + 30; y < bottom; y += 84) kw.box(px - 1, y, 5.2, 2.4, metal, 1);
      // Air conditioners under some windows.
      if (mat !== Mat.CORRUGATED) {
        for (let j = 0; j < rows; j++) {
          for (let i = 0; i < cols; i++) {
            if (!rng.chance(0.09)) continue;
            kw.sprite(sp.acWall, s.x + (i + m.win[0]) * modW + 1, s.y + cap + (j + m.win[3]) * m.modH + 1, 18, 13, metal, 1);
          }
        }
      }
      if (mat !== Mat.CORRUGATED && s.w > 190 && rows > 4 && rng.chance(0.65)) {
        const storeys = Math.min(rows - 2, rng.int(3, 6));
        const fx = signLeft ? s.x + s.w - 64 - rng.range(18, 34) : s.x + rng.range(18, 34);
        const j0 = rng.int(1, 2);
        for (let j = 0; j < storeys; j++) {
          const y = s.y + cap + (j0 + j) * m.modH + m.win[3] * m.modH + 9 - 56;
          kw.sprite(sp.fireEscape, fx, y, j % 2 === 0 ? 64 : -64, 56, metal, 1);
        }
      }
      if (mat === Mat.CORRUGATED) {
        const dx = signLeft ? s.x + s.w - rng.range(50, 80) : s.x + rng.range(28, 58);
        const len = rng.int(1, 3);
        for (let i = 0; i < len; i++) kw.sprite(sp.duct, dx, s.y + cap + 14 + i * 112, 22, 120, metal, 1);
      }
    }

    // Vertical neon sign, hung below the ledge zone so that stays clean.
    if (s.w >= 150 && rng.chance(0.55)) {
      const wi = rng.int(0, sp.signs.length - 1);
      const r = sp.signs[wi];
      const sx = signLeft ? s.x + rng.range(9, 16) : s.x + s.w - SIGN_W - rng.range(9, 16);
      const sy = s.y + LEDGE_GRAB + rng.range(14, 70);
      if (sy + r.h < bottom - 30) {
        const pick = rng.next();
        const c = pick < 0.4 ? th.secondary : pick < 0.7 ? th.accent : th.windows[rng.int(0, th.windows.length - 1)];
        const ch = rng.chance(0.1) ? FLICK_BROKEN + rng.int(0, FLICK_BROKEN_COUNT - 1) : FLICK_BUZZ + rng.int(0, FLICK_BUZZ_COUNT - 1);
        // Brackets, cabinet, then the halo it throws on the wall.
        kw.box(sx - 3, sy + 8, SIGN_W + 6, 2, metal, 1);
        kw.box(sx - 3, sy + r.h - 10, SIGN_W + 6, 2, metal, 1);
        kw.sprite(r, sx, sy, r.w, r.h, mixHex(th.building.hex, th.edge.hex, 0.5), 1, c.hex, 2.1, ch);
        kw.glow(sx + r.w * 0.5, sy + r.h * 0.5, 46, r.h * 0.5 + 34, c.hex, 0.3, ch, 1.6);
        signs.push(sx + r.w * 0.5, sy + r.h * 0.5, r.h * 0.5, c.r, c.g, c.b, ch, 0);
      }
    }
  }

  // ---------------------------------------------------------------- frame

  update(f: FrameCtx): void {
    updateFlicker(this.flick, f.t);
    this.wetness = f.env.wetness;
    if (this.low || this.ventCount === 0) return;
    // Vents breathe: a few puffs, a pause.
    const v = f.view;
    const vt = this.vents;
    const next = this.ventNext;
    const t = f.t;
    for (let i = 0; i < this.ventCount; i++) {
      const o = i * VENT_STRIDE;
      const x = vt[o];
      if (x < v.x0 - 40 || x > v.x1 + 40) continue;
      if (next[i] > t + 4 || next[i] < t - 1) next[i] = t + fract(i * 0.618) * 0.4;
      if (t < next[i]) continue;
      const roofY = vt[o + 1];
      const y = roofY - vt[o + 3] - (roofY - v.camY) * vt[o + 2];
      if (y > roofY) {
        next[i] = t + 0.5;
        continue;
      }
      const active = fract(t * 0.11 + i * 0.37) < 0.62;
      next[i] = t + (active ? 0.16 + 0.1 * Math.random() : 0.7);
      if (!active) continue;
      f.particles.emit(ParticleKind.SMOKE, x + (Math.random() - 0.5) * 3, y, f.env.wind * 0.12 + (Math.random() - 0.5) * 8, -26 - Math.random() * 16, 2.2 + Math.random() * 1.2, 9 + Math.random() * 5, this.smokeColor, 1);
    }
  }

  light(f: FrameCtx): void {
    const r = this.rects;
    const v = f.view;
    const th = f.theme;
    for (let i = 0; i < this.count; i++) {
      const o = i * 4;
      if (r[o] > v.x1 + 120 || r[o] + r[o + 2] < v.x0 - 120) continue;
      f.lights.box(r[o] + r[o + 2] * 0.5, r[o + 1], r[o + 2] * 0.5, 0, 110, th.primary, 0.38);
    }
    const fl = this.flick;
    const sg = this.signs;
    if (!this.low) {
      for (let i = 0; i < this.signCount; i++) {
        const o = i * SIGN_STRIDE;
        if (sg[o] < v.x0 - 130 || sg[o] > v.x1 + 130) continue;
        f.lights.addBox(sg[o], sg[o + 1], SIGN_W * 0.5, sg[o + 2], 105, sg[o + 3], sg[o + 4], sg[o + 5], 0.42 * fl[sg[o + 6]]);
      }
    }
    const bc = this.beacons;
    const camY = v.camY;
    for (let i = 0; i < this.beaconCount; i++) {
      const o = i * BEACON_STRIDE;
      if (bc[o] < v.x0 - 100 || bc[o] > v.x1 + 100) continue;
      const k = fl[bc[o + 4]];
      if (k < 0.1) continue;
      const roofY = bc[o + 2];
      f.lights.add(bc[o], roofY - bc[o + 1] - (roofY - camY) * bc[o + 3], 95, 1, 0.35, 0.18, 0.7 * k);
    }
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass === Pass.BACK) this.drawBack(f);
    else if (pass === Pass.WORLD) this.drawWorld(f);
  }

  private facadeUniforms(f: FrameCtx, view: Float32Array, fade: number, contrast: number, fog: Float32Array): Program | null {
    const p = this.facadeProg;
    const mats = this.mats;
    if (!p || !mats) return null;
    const st = f.st;
    st.flush();
    st.bindTexture(0, mats.a.handle);
    st.bindTexture(1, mats.b.handle);
    st.bindTexture(2, mats.c.handle);
    st.setBlend(Blend.NONE);
    p.u4fv("uView", view);
    p.u3fv("uDark", this.cDark);
    p.u3fv("uLight", this.cLight);
    p.u3fv("uSkyHi", this.cSkyHi);
    p.u3fv("uSkyLo", this.cSkyLo);
    p.u3fv("uHaze", this.cHaze);
    p.u3fv("uFogColor", fog);
    p.u4f("uFx", fade, this.wetness, STREET_Y, contrast);
    return p;
  }

  private kitUniforms(f: FrameCtx, view: Float32Array, emissive: number, halo: number, fade: number, fog: Float32Array): Program | null {
    const p = this.kitProg;
    if (!p) return null;
    const st = f.st;
    st.flush();
    const tex = f.atlas.white.tex;
    st.bindTexture(0, tex.handle);
    st.setBlend(Blend.PREMULT);
    p.u4fv("uView", view);
    p.u4fv("uFlick", this.flick);
    p.u4f("uKit", emissive, halo, this.wetness, fade);
    p.u3fv("uFogColor", fog);
    p.u1f("uVScale", this.atlasHeight / tex.height);
    return p;
  }

  private drawBack(f: FrameCtx): void {
    const fm = this.facadeMesh;
    const km = this.kitMesh;
    if (!fm || !km || this.backCount === 0) return;
    const v = f.view;
    const view = v.plane(this.backView, BACK_F, BACK_F, 0, BACK_REF_Y);
    const rect = v.planeRect(this.backRect, BACK_F, BACK_F, 0, BACK_REF_Y);
    const bx = this.backX;
    let i0 = -1;
    let i1 = -1;
    for (let i = 0; i < this.backCount; i++) {
      if (bx[i * 2 + 1] < rect[0]) continue;
      if (bx[i * 2] > rect[2]) break;
      if (i0 < 0) i0 = i;
      i1 = i;
    }
    if (i0 < 0) return;
    if (!this.facadeUniforms(f, view, BACK_FADE, 0.24, this.cBackFog)) return;
    fm.drawInstanced(i1 - i0 + 1, i0);
    if (this.low) return;
    const first = this.backWin[i0];
    const n = this.backWin[i1 + 1] - first;
    if (n <= 0 || !this.kitUniforms(f, view, 0.34, 0, BACK_FADE * 0.75, this.cBackFog)) return;
    km.drawInstanced(n, first);
  }

  private drawWorld(f: FrameCtx): void {
    const fm = this.facadeMesh;
    const km = this.kitMesh;
    if (!fm || !km) return;
    const v = f.view;
    const r = this.rects;
    let k0 = -1;
    let k1 = -1;
    for (let i = 0; i < this.count; i++) {
      const o = i * 4;
      if (r[o] + r[o + 2] < v.x0 - 60) continue;
      if (r[o] > v.x1 + 60) break;
      if (k0 < 0) k0 = i;
      k1 = i;
    }
    if (k0 < 0) return;
    const n = k1 - k0 + 1;
    const halo = this.low ? 0 : 5;

    if (this.facadeUniforms(f, v.world, 0, 1, this.cBackFog)) fm.drawInstanced(n, this.roofBase + k0);
    let cnt = this.propStart[k1 + 1] - this.propStart[k0];
    if (cnt > 0 && this.kitUniforms(f, v.world, 1, halo, 0, this.cBackFog)) km.drawInstanced(cnt, this.propStart[k0]);
    if (this.facadeUniforms(f, v.world, 0, 1, this.cBackFog)) fm.drawInstanced(n, this.wallBase + k0);
    cnt = this.detStart[k1 + 1] - this.detStart[k0];
    if (cnt > 0 && this.kitUniforms(f, v.world, 1, halo, 0, this.cBackFog)) km.drawInstanced(cnt, this.detStart[k0]);
    f.st.setBlend(Blend.PREMULT);
    this.drawEdges(f, k0, k1);
  }

  /** The readability cue: a hot primary roof line, and the ledge-zip zone glowing down both walls. */
  private drawEdges(f: FrameCtx, k0: number, k1: number): void {
    const b = f.batch;
    const v = f.view;
    const c = f.theme.primary.hex;
    const r = this.rects;
    const core = v.px(2.2);
    const hw = core * 0.5;
    // Below the zone the walls keep a faint outline down to the street, so a wall is never lost against the dark.
    const hair = v.px(1.3);
    const edge = f.theme.edge.hex;
    b.mode(1, 0, 0);
    for (let i = k0; i <= k1; i++) {
      const o = i * 4;
      const y0 = r[o + 1] + LEDGE_GRAB;
      const y1 = Math.min(r[o + 1] + r[o + 3], STREET_Y);
      if (y1 <= y0 || y0 > v.y1 || y1 < v.y0) continue;
      b.gradient(r[o] - hair * 0.5, y0, hair, y1 - y0, edge, 0.6, edge, 0.25);
      b.gradient(r[o] + r[o + 2] - hair * 0.5, y0, hair, y1 - y0, edge, 0.6, edge, 0.25);
    }
    for (let i = k0; i <= k1; i++) {
      const o = i * 4;
      const x = r[o];
      const y = r[o + 1];
      const w = r[o + 2];
      if (!v.overlaps(x, y, w, LEDGE_GRAB, 60)) continue;
      const x1 = x + w;
      const yb = y + GRAB_BRIGHT;
      const ye = y + LEDGE_GRAB;
      // Soft halos: along the roof, and bleeding into the wall along the zone.
      b.mode(1, 1, 0);
      b.glowLine(x, y, x1, y, 34, c, 0.36);
      b.quad(x, y, x + 20, y, x + 20, ye, x, ye, c, 0.3, c, 0, c, 0, c, 0);
      b.quad(x1, y, x1 - 20, y, x1 - 20, ye, x1, ye, c, 0.3, c, 0, c, 0, c, 0);
      b.glowLine(x, y, x, yb, 22, c, 0.3);
      b.glowLine(x1, y, x1, yb, 22, c, 0.3);
      // Hot cores: bright enough to bloom, cool enough to keep the primary's hue (the runner is the hottest thing on screen).
      b.mode(2.6, 1, 0);
      b.line(x, y, x1, y, core, c, 1);
      b.line(x, y, x, yb, core, c, 1);
      b.line(x1, y, x1, yb, core, c, 1);
      b.mode(1.7, 1, 0);
      b.quad(x - hw, yb, x + hw, yb, x + hw, ye, x - hw, ye, c, 0.9, c, 0.9, c, 0, c, 0);
      b.quad(x1 - hw, yb, x1 + hw, yb, x1 + hw, ye, x1 - hw, ye, c, 0.9, c, 0.9, c, 0, c, 0);
    }
  }

  dispose(): void {
    this.facadeMesh?.dispose();
    this.kitMesh?.dispose();
    this.facadeMesh = null;
    this.kitMesh = null;
    this.facadeProg?.dispose();
    this.kitProg?.dispose();
    this.facadeProg = null;
    this.kitProg = null;
    disposeMaterials(this.mats);
    this.mats = null;
    this.count = 0;
    this.backCount = 0;
    this.signCount = 0;
    this.beaconCount = 0;
    this.ventCount = 0;
    this.rc = null;
  }
}

/** Window pane styles (see KIT_FS) that suit each material. */
const WINDOW_STYLES: readonly (readonly number[])[] = [
  [3, 3, 5, 5, 1],
  [0, 1, 2, 4, 0, 2],
  [0, 1, 2, 2, 4, 0],
  [5, 5, 3],
  [0],
  [5, 3, 5],
];

/** Window light colours: mostly warm and cool whites, with the theme's window colours as accents. */
function windowColors(th: GLTheme): number[] {
  // 0 tungsten, 1 warm white, 2 cool daylight (each leaning a little to the day's haze), then the palette tints.
  const out: number[] = [mixHex(0xffc98a, th.haze.hex, 0.12), mixHex(0xffead0, th.haze.hex, 0.1), mixHex(0xcfe4ff, th.haze.hex, 0.12)];
  for (const w of th.windows) {
    out.push(mixHex(w.hex, 0xffffff, 0.3));
  }
  return out;
}
