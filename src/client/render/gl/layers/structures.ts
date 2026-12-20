/**
 * Floating hookable structures: LED billboards, small neon signs, monorail
 * tracks and crane jibs. For every one of them the underside (the hook
 * surface) is the brightest part: a hot primary strip with hook ticks.
 *
 *   BACK   what they hang from, dim: cables and trusses vanishing upward,
 *          crane masts, tie cables, the cab and the hook block
 *   WORLD  the bodies exactly on the collision rects (kit instances), the
 *          animated LED panels (one instanced program), then the dynamic
 *          batch part: underside neon and the light cones below billboards
 *
 * Static parts are written once per level into one kit mesh (see
 * buildings-kit.ts) and one panel mesh, and drawn as the visible sub-range.
 */
import type { Level, Solid } from "@/game/level";
import { Rng } from "@/game/rng";
import type { Quality } from "../../../types";
import { Blend } from "../core/context";
import { Mesh } from "../core/mesh";
import type { Program } from "../core/shader";
import type { Texture } from "../core/texture";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import { type GLTheme, type Rgb, mixHex, rgb } from "../theme";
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
import { PANEL_FS, PANEL_MODES, PANEL_STRIDE, PANEL_VS, createAdsTexture, panelAttribs } from "./structures-panel";
import { type StructureSprites, paintStructureSprites } from "./structures-sprites";

const BILLBOARD = 0;
const SIGN = 1;
const BRIDGE = 2;
const CRANE = 3;
/** Counterweight length at the back of a crane jib. */
const CRANE_BLOCK = 62;
/** LED frame around a billboard's panel: sides / top, and the deeper bottom rail. */
const FRAME = 6;
const FRAME_BOTTOM = 8;
/** Aviation / obstruction lights: orange-red, clearly not the street's danger red. */
const AVIATION = 0xff5a2e;
/** Light cone below a billboard. */
const CONE_H = 250;
const CONE_SPREAD = 46;
/** Structures wider than this (monorails, crane jibs) count as long spans: thinner halo, cooler core. */
const LONG_SPAN = 420;
/** Spacing of the hook ticks under every structure. */
const TICK = 24;
const BEACON_STRIDE = 4;
/** Per solid: x, y, w, h, kind, flicker channel, r, g, b, colour hex. */
const REC = 10;

export class Structures implements Layer {
  private rc: RenderCtx | null = null;
  private kitProg: Program | null = null;
  private panelProg: Program | null = null;
  private ads: Texture | null = null;
  private kitMesh: Mesh | null = null;
  private panelMesh: Mesh | null = null;
  private low = false;

  private recs = new Float32Array(0);
  private count = 0;
  /** Kit ranges per solid (count + 1 entries): BACK decor, WORLD bodies; and the panel instance index. */
  private backStart = new Int32Array(1);
  private worldStart = new Int32Array(1);
  private panelStart = new Int32Array(1);
  /** Crane warning lamps: x, y, flicker channel, -. */
  private beacons = new Float32Array(0);
  private beaconCount = 0;

  private readonly flick = new Float32Array(FLICKER_CHANNELS);
  private readonly fog = new Float32Array(3);
  private atlasHeight = 1;
  private wetness = 0;

  init(rc: RenderCtx): void {
    this.rc = rc;
    this.kitProg = rc.programs.create("structure-kit", KIT_VS, KIT_FS);
    this.kitProg.sampler("uAtlas", 0);
    this.panelProg = rc.programs.create("led-panel", PANEL_VS, PANEL_FS);
    this.panelProg.sampler("uAds", 0);
    this.ads = createAdsTexture(rc.st);
  }

  setQuality(q: Quality): void {
    this.low = q === "low";
  }

  setLevel(level: Level, theme: GLTheme): void {
    const rc = this.rc;
    if (!rc) return;
    const gl = rc.gl;
    const list = level.solids.filter((s) => s.kind !== "building" && s.kind !== "tower").sort((a, b) => a.x - b.x);
    const n = list.length;
    this.count = n;
    this.recs = new Float32Array(n * REC);
    this.backStart = new Int32Array(n + 1);
    this.worldStart = new Int32Array(n + 1);
    this.panelStart = new Int32Array(n + 1);
    this.fog.set(theme.fog.v);

    const sp = paintStructureSprites(rc.atlas);
    const white = rc.atlas.white;
    this.atlasHeight = white.tex.height;
    const kw = new KitWriter(4096);
    kw.reset(white);
    const panels = new ArrayBuffer(Math.max(1, n) * PANEL_STRIDE);
    const pf = new Float32Array(panels);
    const pb = new Uint8Array(panels);
    let panelCount = 0;
    const beacons: number[] = [];
    // Panels and signs glow in the drone colour family; primary stays reserved for hook surfaces and roof edges.
    const colors: Rgb[] = [theme.secondary, theme.accent, rgb(mixHex(theme.secondary.hex, 0xffffff, 0.45)), theme.secondary];
    const pal = palette(theme);

    for (let i = 0; i < n; i++) {
      const s = list[i];
      const kind = s.kind === "billboard" ? BILLBOARD : s.kind === "sign" ? SIGN : s.kind === "bridge" ? BRIDGE : CRANE;
      const c = colors[(s.style >> 2) % colors.length];
      const rng = new Rng((level.seed ^ Math.imul(s.style + 3, 0x9e3779b1) ^ Math.imul(i + 11, 0x85ebca6b)) >>> 0);
      const ch = kind === SIGN ? (rng.chance(0.15) ? FLICK_BROKEN + rng.int(0, FLICK_BROKEN_COUNT - 1) : FLICK_BUZZ + rng.int(0, FLICK_BUZZ_COUNT - 1)) : 0;
      this.recs.set([s.x, s.y, s.w, s.h, kind, ch, c.r, c.g, c.b, c.hex], i * REC);
    }

    // BACK: what the structures hang from.
    for (let i = 0; i < n; i++) {
      const s = list[i];
      this.backStart[i] = kw.count;
      const rng = new Rng((level.seed ^ Math.imul(s.style + 5, 0x27d4eb2f) ^ Math.imul(i + 3, 0x165667b1)) >>> 0);
      if (s.kind === "billboard") backBillboard(kw, s, pal);
      else if (s.kind === "sign") backSign(kw, s, pal);
      else if (s.kind === "bridge") backBridge(kw, s, pal, rng);
      else backCrane(kw, s, pal, rng, level, sp, beacons);
    }
    this.backStart[n] = kw.count;

    // WORLD: the bodies.
    for (let i = 0; i < n; i++) {
      const s = list[i];
      const o = i * REC;
      const color = this.recs[o + 9];
      const ch = this.recs[o + 5];
      this.worldStart[i] = kw.count;
      this.panelStart[i] = panelCount;
      const rng = new Rng((level.seed ^ Math.imul(s.style + 9, 0x2545f491) ^ Math.imul(i + 5, 0x9e3779b1)) >>> 0);
      if (s.kind === "billboard") {
        worldBillboard(kw, s, pal);
        const k = panelCount++;
        const fo = k * (PANEL_STRIDE / 4);
        pf[fo] = s.x + FRAME;
        pf[fo + 1] = s.y + FRAME;
        pf[fo + 2] = s.w - FRAME * 2;
        pf[fo + 3] = s.h - FRAME - FRAME_BOTTOM;
        const bo = k * PANEL_STRIDE + 16;
        pb[bo] = (color >> 16) & 255;
        pb[bo + 1] = (color >> 8) & 255;
        pb[bo + 2] = color & 255;
        pb[bo + 3] = s.style % PANEL_MODES;
        pf[fo + 5] = (s.style >> 4) % 8;
        pf[fo + 6] = rng.range(0.5, 0.62);
        pf[fo + 7] = rng.next();
        pf[fo + 8] = rng.range(0.035, 0.06);
      } else if (s.kind === "sign") worldSign(kw, s, pal, sp, color, ch, rng);
      else if (s.kind === "bridge") worldBridge(kw, s, pal);
      else worldCrane(kw, s, pal, beacons);
      ticks(kw, s, pal.primary);
    }
    this.worldStart[n] = kw.count;
    this.panelStart[n] = panelCount;
    this.beacons = new Float32Array(beacons);
    this.beaconCount = beacons.length / BEACON_STRIDE;

    this.kitMesh?.dispose();
    this.panelMesh?.dispose();
    this.kitMesh = new Mesh(rc.st, { instances: { data: kw.bytes(), stride: KIT_STRIDE, attribs: kitAttribs(gl) } });
    this.panelMesh = new Mesh(rc.st, { instances: { data: new Uint8Array(panels, 0, Math.max(1, panelCount) * PANEL_STRIDE), stride: PANEL_STRIDE, attribs: panelAttribs(gl) } });
    this.panelMesh.instanceCount = panelCount;
  }

  update(f: FrameCtx): void {
    updateFlicker(this.flick, f.t);
    this.wetness = f.env.wetness;
  }

  light(f: FrameCtx): void {
    const v = f.view;
    const r = this.recs;
    const fl = this.flick;
    for (let i = 0; i < this.count; i++) {
      const o = i * REC;
      const x = r[o];
      const y = r[o + 1];
      const w = r[o + 2];
      const h = r[o + 3];
      if (!v.overlaps(x, y, w, h, 200)) continue;
      const kind = r[o + 4];
      // Long spans (monorails, jibs) throw less light per unit: their length already makes them the brightest thing around.
      f.lights.box(x + w * 0.5, y + h, w * 0.5, 0, w > LONG_SPAN ? 110 : 150, f.theme.primary, w > LONG_SPAN ? 0.42 : 0.62);
      if (kind === BILLBOARD) f.lights.addBox(x + w * 0.5, y + h * 0.5, w * 0.5, h * 0.5, 130, r[o + 6], r[o + 7], r[o + 8], 0.5);
      else if (kind === SIGN) f.lights.addBox(x + w * 0.5, y + h * 0.5, w * 0.5, h * 0.5, 110, r[o + 6], r[o + 7], r[o + 8], 0.5 * fl[r[o + 5]]);
    }
    const bc = this.beacons;
    for (let i = 0; i < this.beaconCount; i++) {
      const o = i * BEACON_STRIDE;
      const k = fl[bc[o + 2]];
      if (k < 0.1 || bc[o] < v.x0 - 100 || bc[o] > v.x1 + 100) continue;
      f.lights.add(bc[o], bc[o + 1], 95, 1, 0.35, 0.18, 0.7 * k);
    }
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass !== Pass.BACK && pass !== Pass.WORLD) return;
    const km = this.kitMesh;
    if (!km || this.count === 0) return;
    const v = f.view;
    const r = this.recs;
    let i0 = -1;
    let i1 = -1;
    for (let i = 0; i < this.count; i++) {
      const o = i * REC;
      if (r[o] > v.x1 + 80) break;
      if (r[o] + r[o + 2] < v.x0 - 80) continue;
      if (i0 < 0) i0 = i;
      i1 = i;
    }
    if (i0 < 0) return;
    if (pass === Pass.BACK) {
      const n = this.backStart[i1 + 1] - this.backStart[i0];
      if (n > 0 && this.kitUniforms(f)) km.drawInstanced(n, this.backStart[i0]);
      return;
    }
    const n = this.worldStart[i1 + 1] - this.worldStart[i0];
    if (n > 0 && this.kitUniforms(f)) km.drawInstanced(n, this.worldStart[i0]);
    this.drawPanels(f, i0, i1);
    f.st.setBlend(Blend.PREMULT);
    this.drawNeon(f, i0, i1);
  }

  private kitUniforms(f: FrameCtx): boolean {
    const p = this.kitProg;
    if (!p) return false;
    const st = f.st;
    st.flush();
    const tex = f.atlas.white.tex;
    st.bindTexture(0, tex.handle);
    st.setBlend(Blend.PREMULT);
    p.u4fv("uView", f.view.world);
    p.u4fv("uFlick", this.flick);
    p.u4f("uKit", 1, 0, this.wetness, 0);
    p.u3fv("uFogColor", this.fog);
    p.u1f("uVScale", this.atlasHeight / tex.height);
    return true;
  }

  private drawPanels(f: FrameCtx, i0: number, i1: number): void {
    const p = this.panelProg;
    const pm = this.panelMesh;
    const ads = this.ads;
    const n = this.panelStart[i1 + 1] - this.panelStart[i0];
    if (!p || !pm || !ads || n <= 0) return;
    const st = f.st;
    st.flush();
    st.bindTexture(0, ads.handle);
    st.setBlend(Blend.NONE);
    p.u4fv("uView", f.view.world);
    p.u3fv("uAlt", f.theme.accent.v);
    // Coarser LEDs when the camera is far out, so a cell never shrinks below a couple of pixels.
    p.u2f("uLed", 1.8, f.view.density < 1.1 ? 3.2 : 2.4);
    pm.drawInstanced(n, this.panelStart[i0]);
  }

  /** Hook surfaces: a soft halo and a hot core along every underside; light cones under the billboards. */
  private drawNeon(f: FrameCtx, i0: number, i1: number): void {
    const b = f.batch;
    const v = f.view;
    const r = this.recs;
    const c = f.theme.primary.hex;
    const core = v.px(2.3);
    for (let i = i0; i <= i1; i++) {
      const o = i * REC;
      const x = r[o];
      const y = r[o + 1];
      const w = r[o + 2];
      const h = r[o + 3];
      if (!v.overlaps(x, y, w, h + CONE_H, 60)) continue;
      const x1 = x + w;
      const y1 = y + h;
      if (r[o + 4] === BILLBOARD && !this.low) {
        // Two halves, each fading towards its outer edge and downward: a soft wedge without hard sides.
        const pc = r[o + 9];
        const cx = x + w * 0.5;
        const ye = y1 + CONE_H;
        b.mode(1, 1, 0);
        b.quad(cx, y1, x + FRAME, y1, x - CONE_SPREAD, ye, cx, ye, pc, 0.11, pc, 0.02, pc, 0, pc, 0);
        b.quad(cx, y1, x1 - FRAME, y1, x1 + CONE_SPREAD, ye, cx, ye, pc, 0.11, pc, 0.02, pc, 0, pc, 0);
      }
      // The hook surface: a thin hot strip. A monorail or a jib crosses the whole screen, so its halo is kept
      // narrow and its core cooler than a sign's: a line of light, never a slab that floods the bloom.
      const long = w > LONG_SPAN;
      b.mode(1, 1, 0);
      b.glowLine(x, y1, x1, y1, long ? 24 : 40, c, long ? 0.3 : 0.42);
      b.mode(long ? 2.5 : 3.1, 1, 0);
      b.line(x, y1, x1, y1, core, c, 1);
    }
  }

  dispose(): void {
    this.kitMesh?.dispose();
    this.panelMesh?.dispose();
    this.kitMesh = null;
    this.panelMesh = null;
    this.kitProg?.dispose();
    this.panelProg?.dispose();
    this.kitProg = null;
    this.panelProg = null;
    this.ads?.dispose();
    this.ads = null;
    this.count = 0;
    this.beaconCount = 0;
    this.rc = null;
  }
}

// ---------------------------------------------------------------- level build

/** The handful of surface colours the structures are built from (as seen under ambient light). */
interface Pal {
  /** Solid fill of a body: at least as dark as the buildings. */
  body: number;
  /** Structural steel: frames, chords, girders. */
  steel: number;
  /** Lit top edges and rails. */
  rail: number;
  /** Dim decor behind the play plane: cables, masts. */
  rig: number;
  primary: number;
}

function palette(th: GLTheme): Pal {
  return {
    body: mixHex(th.building.hex, 0x000000, 0.35),
    steel: mixHex(th.building.hex, th.edge.hex, 0.55),
    rail: mixHex(th.edge.hex, 0xb9c2dc, 0.4),
    rig: mixHex(th.building.hex, th.edge.hex, 0.7),
    primary: th.primary.hex,
  };
}

/** Small hot ticks hanging from the underside: "this is where a hook bites". */
function ticks(kw: KitWriter, s: Solid, primary: number): void {
  const n = Math.max(2, Math.round(s.w / TICK));
  const step = s.w / n;
  for (let i = 0; i <= n; i++) kw.box(s.x + i * step - 0.9, s.y + s.h, 1.8, i % 4 === 0 ? 6.5 : 4, 0, 0, BoxGrad.VERTICAL, 0.2, primary, 2.6);
}

/** A cable rising from (x, y) and fading out `len` above it. */
function cable(kw: KitWriter, x: number, y: number, len: number, width: number, color: number): void {
  kw.box(x - width * 0.5, y - len, width, len, color, 0.5, BoxGrad.FADE_UP, 0);
}

function backBillboard(kw: KitWriter, s: Solid, pal: Pal): void {
  const xa = s.x + s.w * 0.16;
  const xb = s.x + s.w * 0.84;
  cable(kw, xa, s.y, 520, 2.2, pal.rig);
  cable(kw, xb, s.y, 520, 2.2, pal.rig);
  // A hanging truss right above the panel: two booms, zigzag bracing, clamps.
  const y0 = s.y - 16;
  const y1 = s.y - 44;
  kw.box(xa, y0 - 1, xb - xa, 2, pal.rig, 0.5);
  kw.box(xa, y1 - 1, xb - xa, 2, pal.rig, 0.5);
  const bays = Math.max(2, Math.round((xb - xa) / 30));
  const bw = (xb - xa) / bays;
  for (let i = 0; i < bays; i++) {
    const xl = xa + i * bw;
    if (i % 2 === 0) kw.line(xl, y0, xl + bw, y1, 1.3, pal.rig, 0.5);
    else kw.line(xl, y1, xl + bw, y0, 1.3, pal.rig, 0.5);
  }
  kw.box(xa - 3.5, s.y - 7, 7, 7, pal.steel, 0.6);
  kw.box(xb - 3.5, s.y - 7, 7, 7, pal.steel, 0.6);
}

function backSign(kw: KitWriter, s: Solid, pal: Pal): void {
  cable(kw, s.x + s.w * 0.2, s.y, 360, 1.5, pal.rig);
  cable(kw, s.x + s.w * 0.8, s.y, 360, 1.5, pal.rig);
}

function backBridge(kw: KitWriter, s: Solid, pal: Pal, rng: Rng): void {
  // Hangers: pairs of cables to a saddle on the beam, every few hundred units.
  const n = Math.max(2, Math.round(s.w / rng.range(250, 310)));
  const step = s.w / n;
  for (let i = 0; i <= n; i++) {
    const x = Math.min(Math.max(s.x + i * step, s.x + 14), s.x + s.w - 14);
    cable(kw, x - 5, s.y, 560, 1.8, pal.rig);
    cable(kw, x + 5, s.y, 560, 1.8, pal.rig);
    kw.box(x - 9, s.y - 6, 18, 6, pal.steel, 0.6);
  }
}

function backCrane(kw: KitWriter, s: Solid, pal: Pal, rng: Rng, level: Level, sp: StructureSprites, beacons: number[]): void {
  // The jib sits on a mast rising from the tower the generator placed under its back end.
  const tower = level.solids.find((o) => o.kind === "tower" && Math.abs(o.x - (s.x + 60)) <= 2);
  const mastX = tower ? tower.x + tower.w / 2 : s.x + CRANE_BLOCK + 40;
  const top = s.y + s.h;
  if (tower) {
    const bottom = tower.y;
    const hw = 13;
    kw.box(mastX - hw - 1.2, top, 2.4, bottom - top, pal.rig, 0.5);
    kw.box(mastX + hw - 1.2, top, 2.4, bottom - top, pal.rig, 0.5);
    let left = true;
    for (let y = bottom; y > top + 4; y -= 26) {
      const y1 = Math.max(top, y - 26);
      kw.line(left ? mastX - hw : mastX + hw, y, left ? mastX + hw : mastX - hw, y1, 1.4, pal.rig, 0.5);
      kw.box(mastX - hw, y1 - 0.7, hw * 2, 1.4, pal.rig, 0.5);
      left = !left;
    }
    // Operator's cab beside the mast, one dim window lit.
    kw.box(mastX + hw + 2, top + 4, 30, 24, pal.steel, 0.6, BoxGrad.VERTICAL, 0.6);
    kw.window(mastX + hw + 14, top + 8, 15, 10, 0xffd9a6, 0.8, 0, 0, 7);
  }
  // Cat head above the jib with tie cables down to it.
  const apexY = s.y - 70;
  kw.line(mastX - 13, s.y, mastX, apexY, 2, pal.rig, 0.5);
  kw.line(mastX + 13, s.y, mastX, apexY, 2, pal.rig, 0.5);
  kw.line(mastX, apexY, s.x + 8, s.y, 1.3, pal.rig, 0.5);
  const jib0 = mastX + 13;
  const jibLen = s.x + s.w - jib0;
  kw.line(mastX, apexY, jib0 + jibLen * 0.45, s.y, 1.3, pal.rig, 0.5);
  kw.line(mastX, apexY, jib0 + jibLen * 0.82, s.y, 1.3, pal.rig, 0.5);
  const ch = FLICK_BEACON + rng.int(0, FLICK_BEACON_COUNT - 1);
  kw.box(mastX - 1.6, apexY - 3.4, 3.2, 3.4, 0, 0, 0, 1, AVIATION, 3.2, ch);
  kw.glow(mastX, apexY - 2, 16, 16, AVIATION, 1, ch, 2);
  beacons.push(mastX, apexY - 2, ch, 0);
  // Trolley, hoist cable and the hook block: decor hanging in the gap, kept thin and dim.
  const tx = jib0 + jibLen * rng.range(0.3, 0.7);
  const drop = rng.range(80, 150);
  kw.box(tx - 10, top, 20, 6, pal.steel, 0.6);
  kw.box(tx - 0.6, top + 6, 1.2, drop, pal.rig, 0.5);
  kw.sprite(sp.hook, tx - 7, top + 6 + drop, 14, 26, pal.rig, 0.6);
}

function worldBillboard(kw: KitWriter, s: Solid, pal: Pal): void {
  // Cabinet, a lit top rail (you can stand on it), frame bevels and bolts.
  kw.box(s.x, s.y, s.w, s.h, pal.body, 0.5);
  kw.box(s.x, s.y, s.w, 2, pal.rail, 0.6);
  kw.box(s.x, s.y + 2, 1.4, s.h - 2, pal.steel, 0.6);
  kw.box(s.x + s.w - 1.4, s.y + 2, 1.4, s.h - 2, pal.steel, 0.6, BoxGrad.NONE, 0.7);
  kw.box(s.x + FRAME - 1.2, s.y + s.h - FRAME_BOTTOM + 1.2, s.w - FRAME * 2 + 2.4, 1, pal.steel, 0.6);
  for (const bx of [s.x + 2.2, s.x + s.w - 4.2]) {
    kw.box(bx, s.y + 3.4, 2, 2, pal.rail, 0.6);
    kw.box(bx, s.y + s.h - 5.6, 2, 2, pal.rail, 0.6);
  }
}

function worldSign(kw: KitWriter, s: Solid, pal: Pal, sp: StructureSprites, color: number, ch: number, rng: Rng): void {
  // Cabinet, top rail, a tube border and the lettering.
  kw.box(s.x, s.y, s.w, s.h, pal.body, 0.5);
  kw.box(s.x + 2, s.y + 2, s.w - 4, s.h - 4, mixHex(pal.body, color, 0.07), 0.3);
  kw.box(s.x, s.y, s.w, 1.8, pal.rail, 0.6);
  const m = 4.5;
  const t = 1.5;
  const g = 2.0;
  kw.box(s.x + m, s.y + m, s.w - m * 2, t, 0, 0, 0, 1, color, g, ch);
  kw.box(s.x + m, s.y + s.h - m - t, s.w - m * 2, t, 0, 0, 0, 1, color, g, ch);
  kw.box(s.x + m, s.y + m, t, s.h - m * 2, 0, 0, 0, 1, color, g, ch);
  kw.box(s.x + s.w - m - t, s.y + m, t, s.h - m * 2, 0, 0, 0, 1, color, g, ch);
  const r = sp.words[(s.style >> 4) % sp.words.length];
  const k = Math.min((s.w - 18) / r.w, (s.h - 12) / r.h);
  const tw = r.w * k;
  const th = r.h * k;
  kw.glow(s.x + s.w * 0.5, s.y + s.h * 0.5, s.w * 0.46, s.h * 0.62, color, 0.22, ch, 1.4);
  kw.sprite(r, s.x + (s.w - tw) * 0.5, s.y + (s.h - th) * 0.5, tw, th, 0, 0, mixHex(color, 0xffffff, rng.range(0, 0.15)), 2.3, ch);
}

function worldBridge(kw: KitWriter, s: Solid, pal: Pal): void {
  // Box girder: a dark web, a little lighter towards the running surface, a guide rail on top, plate seams, a
  // service strip. It takes little of the scene light, so the beam stays a silhouette above its own neon.
  kw.box(s.x, s.y, s.w, s.h, mixHex(pal.body, pal.steel, 0.6), 0.22, BoxGrad.VERTICAL, 0.5);
  kw.box(s.x, s.y, s.w, 2.2, pal.rail, 0.6);
  kw.box(s.x, s.y + 5.2, s.w, 1, pal.body, 0.5);
  kw.box(s.x, s.y + s.h - 5, s.w, 1.2, pal.body, 0.5);
  const n = Math.max(2, Math.round(s.w / 56));
  const step = s.w / n;
  for (let i = 1; i < n; i++) {
    const x = s.x + i * step;
    kw.box(x - 0.6, s.y + 6.4, 1.2, s.h - 11.6, pal.body, 0.5);
    kw.box(x + 0.6, s.y + 6.4, 0.8, s.h - 11.6, pal.steel, 0.3, BoxGrad.NONE, 1);
    // Rail fixings on the running surface.
    kw.box(x - step * 0.5 - 2, s.y + 2.2, 4, 1.4, pal.rail, 0.6);
  }
  // End caps.
  kw.box(s.x, s.y, 5, s.h, pal.rail, 0.35, BoxGrad.VERTICAL, 0.5);
  kw.box(s.x + s.w - 5, s.y, 5, s.h, pal.rail, 0.35, BoxGrad.VERTICAL, 0.5);
  // Small under-lamps between the ticks: points of light on the strip, not a second glow layer.
  const lamps = Math.max(2, Math.round(s.w / 180));
  for (let i = 0; i < lamps; i++) kw.glow(s.x + ((i + 0.5) * s.w) / lamps, s.y + s.h + 2, 13, 8, pal.primary, 0.4, 0, 1.6);
}

function worldCrane(kw: KitWriter, s: Solid, pal: Pal, beacons: number[]): void {
  const x1 = s.x + s.w;
  const jx = s.x + CRANE_BLOCK;
  // Solid dark web so the jib reads as one beam, then the lattice on it.
  kw.box(s.x, s.y, s.w, s.h, pal.body, 0.5);
  // Counterweight: stacked slabs.
  kw.box(s.x, s.y, CRANE_BLOCK, s.h, pal.steel, 0.55, BoxGrad.VERTICAL, 0.6);
  for (let i = 1; i < 4; i++) kw.box(s.x + (i * CRANE_BLOCK) / 4 - 0.6, s.y + 2, 1.2, s.h - 2, pal.body, 0.5);
  // Chords.
  kw.box(s.x, s.y, s.w, 2, pal.rail, 0.6);
  kw.box(jx, s.y + s.h - 2.6, s.w - CRANE_BLOCK, 2.6, pal.steel, 0.6);
  // Diagonals and posts.
  const bays = Math.max(2, Math.round((s.w - CRANE_BLOCK) / (s.h * 1.15)));
  const bw = (s.w - CRANE_BLOCK) / bays;
  const yt = s.y + 2;
  const yb = s.y + s.h - 2.6;
  for (let i = 0; i < bays; i++) {
    const xl = jx + i * bw;
    if (i % 2 === 0) kw.line(xl, yb, xl + bw, yt, 1.5, pal.rig, 0.6);
    else kw.line(xl, yt, xl + bw, yb, 1.5, pal.rig, 0.6);
    if (i % 2 === 0) kw.box(xl - 0.7, yt, 1.4, yb - yt, pal.steel, 0.6);
  }
  // Warning lamp at the tip.
  kw.box(x1 - 6, s.y + 2.6, 3.4, 3.4, 0, 0, 0, 1, AVIATION, 3.2, FLICK_BEACON + 1);
  kw.glow(x1 - 4.3, s.y + 4.3, 15, 15, AVIATION, 0.9, FLICK_BEACON + 1, 2);
  beacons.push(x1 - 4.3, s.y + 4.3, FLICK_BEACON + 1, 0);
}
