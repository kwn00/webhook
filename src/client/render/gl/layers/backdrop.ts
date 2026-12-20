/**
 * Backdrop: the megacity receding into haze, everything in the FAR pass.
 *
 * Back to front:
 *   megastructures (parallax 0.06)  instanced tapered slabs, tops lost in cloud
 *   far / mid / near skylines (0.14 / 0.28 / 0.5)  one quad each over a baked,
 *     horizontally tiling strip (backdrop-bake.ts); the same draw lays the mist
 *     between the plane and what is behind it
 *   after each plane, its moving parts through the sprite batch: mast and
 *     crane lights, flying traffic, holo-ads on rooftop billboards,
 *     searchlight beams (mid), steam plumes (near)
 *
 * Atmospheric perspective: each plane's tones sit between the building colour
 * and the colour of the air (sky-air.ts), closer to the air with distance and
 * with the weather; windows dim and desaturate the same way. Nothing here uses
 * the palette's primary as a line and nothing is brighter than a play-plane
 * highlight.
 *
 * Vertically the megastructures and the far skyline are locked to the sky's
 * horizon (factor 0.3), mid and near follow the camera a little more, so the
 * skyline stays composed from street level up to the highest swing.
 *
 * Cost: 8 draw calls (6 on low: no megastructure beacons, no far-plane
 * extras, no searchlights or steam), about 14 MB of strips on high and 6 MB
 * on low, nothing allocated per frame. The strips are baked in `setLevel`
 * (three Canvas 2D paintings and read-backs, tens of milliseconds).
 */
import { COURSE_LENGTH } from "@/game/constants";
import type { Level } from "@/game/level";
import { Rng } from "@/game/rng";
import type { Quality } from "../../../types";
import type { Region } from "../core/atlas";
import { Blend } from "../core/context";
import { Mesh } from "../core/mesh";
import type { Program } from "../core/shader";
import { Texture } from "../core/texture";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import type { GLTheme } from "../theme";
import { type PlaneSpec, bakePlane } from "./backdrop-bake";
import { MEGA_FS, MEGA_VS, PLANE_FS, PLANE_VS } from "./backdrop-shader";
import { type V3, WHITE3, airOf, hex3, mix3 } from "./sky-air";
import { NOISE_SIZE, hash01, noisePixels } from "./sky-noise";

/** Camera height at which plane y equals world y. */
const REF_Y = 1000;
const MEGA_FX = 0.06;
const MEGA_FY = 0.3;
/** Megastructures are laid out this far beyond both ends of the course's span on their plane. */
const MEGA_MARGIN = 2600;
const MEGA_STRIDE = 8;
/** Period of the mist noise along x in plane units (1 / the shader's noise scale). */
const MIST_PERIOD = 1 / 0.00042;

const FONT = '"Pretendard Variable", Pretendard, "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", system-ui, sans-serif';
/** Holo-ad faces: wide panels first, then tall ones. */
const AD_WIDE = ["네온", "24시", "웹훅"];
const AD_TALL = ["호텔", "노래방"];

interface PlaneDef {
  fx: number;
  fy: number;
  spec: PlaneSpec;
  /** Texels per unit on low quality. */
  kLow: number;
  /** How far the body tone sits towards the air colour, and how much more the weather pushes it. */
  air: number;
  airWeather: number;
  /** Window brightness and how much the window colours wash out towards the air. */
  winGain: number;
  winWash: number;
  /** Mist in front of what is behind this plane: top y, height, strength. */
  mistTop: number;
  mistH: number;
  mist: number;
  /** Haze on the plane itself: start y, height. */
  hazeTop: number;
  hazeH: number;
  /** Flying traffic: lane heights (plane y), car length, thickness, speed, spacing. */
  lanes: number[];
  carLen: number;
  carW: number;
  carSpeed: number;
  carGap: number;
  /** Size of mast lights (plane units). */
  lightR: number;
}

const PLANES: PlaneDef[] = [
  {
    fx: 0.14,
    fy: 0.3,
    spec: { tileW: 2880, bandTop: 780, bandH: 480, k: 0.6, roofMin: 850, roofMax: 1045, wMin: 34, wMax: 86, cellW: 4.6, cellH: 6.2, lit: 0.24, detail: 0 },
    kLow: 0.4,
    air: 0.8,
    airWeather: 0.7,
    winGain: 0.46,
    winWash: 0.4,
    mistTop: 640,
    mistH: 520,
    mist: 0.8,
    hazeTop: 960,
    hazeH: 380,
    lanes: [888, 972],
    carLen: 5,
    carW: 1.5,
    carSpeed: 26,
    carGap: 150,
    lightR: 3.2,
  },
  {
    fx: 0.28,
    fy: 0.44,
    spec: { tileW: 2720, bandTop: 820, bandH: 640, k: 0.8, roofMin: 900, roofMax: 1155, wMin: 52, wMax: 122, cellW: 5.6, cellH: 7.6, lit: 0.24, detail: 1 },
    kLow: 0.5,
    air: 0.61,
    airWeather: 0.55,
    winGain: 0.62,
    winWash: 0.24,
    mistTop: 860,
    mistH: 460,
    mist: 0.9,
    hazeTop: 1070,
    hazeH: 420,
    lanes: [952, 1066],
    carLen: 8,
    carW: 1.9,
    carSpeed: 48,
    carGap: 190,
    lightR: 4.4,
  },
  {
    fx: 0.5,
    fy: 0.58,
    spec: { tileW: 2560, bandTop: 910, bandH: 640, k: 0.8, roofMin: 985, roofMax: 1275, wMin: 70, wMax: 162, cellW: 7, cellH: 9.5, lit: 0.2, detail: 2 },
    kLow: 0.5,
    air: 0.42,
    airWeather: 0.42,
    winGain: 0.8,
    winWash: 0.1,
    mistTop: 960,
    mistH: 440,
    mist: 1,
    hazeTop: 1180,
    hazeH: 420,
    lanes: [1040],
    carLen: 13,
    carW: 2.4,
    carSpeed: 84,
    carGap: 260,
    lightR: 5.6,
  },
];

/** A plane's GPU state and the lists of what moves on it. */
interface Plane {
  def: PlaneDef;
  tex: Texture;
  /** `uP` of the plane shader. */
  params: Float32Array;
  view: Float32Array;
  rect: Float32Array;
  lights: Float32Array;
  ads: Float32Array;
  /** Searchlight sites (mid) or steam vents (near): x, y, phase, hash. */
  sites: Float32Array;
  top: number;
}

const MAX_ADS = 6;
const MAX_SITES = 6;

export class Backdrop implements Layer {
  private rc: RenderCtx | null = null;
  private quality: Quality = "high";
  private level: Level | null = null;
  private theme: GLTheme | null = null;
  private planeProg: Program | null = null;
  private megaProg: Program | null = null;
  private quad: Mesh | null = null;
  private mega: Mesh | null = null;
  private noise: Texture | null = null;
  private planes: Plane[] = [];
  private readonly megaView = new Float32Array(4);
  private megaBeacons = new Float32Array(0);
  private adWide: Region[] = [];
  private adTall: Region[] = [];
  private low = false;
  private seed = 0;
  /** Batch colours (0xRRGGBB) of the moving parts. */
  private cBeacon = 0xff7a5c;
  private cSteady = 0xffe2c4;
  private cHead = 0xfff0dc;
  private cTail = 0xff9a6a;
  private cBeam = 0xffffff;
  private cSteam = 0x808080;
  private cAds: number[] = [0xffffff, 0xffffff, 0xffffff];
  private megaOpacity = 1;
  private megaLights = 1;
  private steamAlpha = 0.2;

  init(rc: RenderCtx): void {
    this.rc = rc;
    this.quality = rc.quality;
    this.quad = new Mesh(rc.st, {});
    this.noise = Texture.fromData(rc.st, NOISE_SIZE, NOISE_SIZE, noisePixels(), { wrap: "repeat", mipmaps: true });
    this.compile();
  }

  private compile(): void {
    const rc = this.rc;
    if (!rc) return;
    this.planeProg?.dispose();
    this.megaProg?.dispose();
    this.planeProg = null;
    this.megaProg = null;
    const low = this.quality === "low";
    this.low = low;
    try {
      const p = rc.programs.create("backdrop-plane", PLANE_VS, PLANE_FS, { LOW: low });
      p.sampler("uTex", 0);
      p.sampler("uNoise", 1);
      this.planeProg = p;
      this.megaProg = rc.programs.create("backdrop-mega", MEGA_VS, MEGA_FS, { LOW: low });
    } catch (e) {
      // Without its shaders the backdrop draws nothing: the sky still stands behind the play plane.
      console.error(e);
    }
  }

  setQuality(q: Quality): void {
    if (q === this.quality) return;
    this.quality = q;
    if (!this.rc) return;
    this.compile();
    if (this.level && this.theme) this.build(this.level, this.theme);
  }

  setLevel(level: Level, theme: GLTheme): void {
    const rc = this.rc;
    if (!rc) return;
    this.level = level;
    this.theme = theme;
    // Holo-ad faces go into the shared atlas (white: tinted when drawn). The atlas was just emptied.
    this.adWide = [];
    this.adTall = [];
    for (const word of AD_WIDE) this.adWide.push(rc.atlas.add(48, 20, (g, w, h) => paintAd(g, w, h, word, false), 2));
    for (const word of AD_TALL) this.adTall.push(rc.atlas.add(20, 48, (g, w, h) => paintAd(g, w, h, word, true), 2));
    this.build(level, theme);
  }

  /** Everything that depends on the level and the quality: strips, megastructures, colours. */
  private build(level: Level, theme: GLTheme): void {
    const rc = this.rc;
    if (!rc) return;
    this.disposeLevel();
    const seed = (level.seed ^ 0x5ca1ab1e) >>> 0;
    this.seed = seed;
    const low = this.quality === "low";
    const air = airOf(theme);
    const fd = theme.fogDensity;
    // The air the planes fade into: the horizon colour with some of the city's glow in it.
    const airC = mix3(mix3(air.horizon, air.zenith, 0.3), air.glow, 0.1);
    const mistC = mix3(airC, air.glow, 0.26);
    const rimLight = mix3(mix3(theme.edge, air.glow, 0.4), WHITE3, 0.12);
    const flash = mix3(WHITE3, theme.primary, 0.18);

    // ---- skyline planes
    const wins = theme.windows;
    for (let i = 0; i < PLANES.length; i++) {
      const def = PLANES[i];
      const spec: PlaneSpec = { ...def.spec, k: low ? def.kLow : def.spec.k };
      const bake = bakePlane(spec, (seed + i * 0x9e3779b1) >>> 0);
      if (!bake) continue;
      const tex = Texture.fromData(rc.st, bake.width, bake.height, bake.pixels, { wrap: "repeat", mipmaps: true, maxLevel: 3 });
      const a = Math.min(0.94, def.air + (1 - def.air) * fd * def.airWeather);
      const body = mix3(theme.building, airC, a);
      const rim = mix3(body, rimLight, 0.5 - 0.12 * i);
      const params = new Float32Array(32);
      const put = (row: number, c: V3, w: number) => {
        params[row * 4] = c[0];
        params[row * 4 + 1] = c[1];
        params[row * 4 + 2] = c[2];
        params[row * 4 + 3] = w;
      };
      params[0] = 1 / spec.tileW;
      params[1] = spec.bandTop;
      params[2] = 1 / spec.bandH;
      params[3] = spec.k;
      // Stay a few texels inside the strip so the coarser mip levels never wrap top into bottom.
      const inset = 6 / bake.height;
      put(1, body, inset);
      put(2, rim, 1 - inset);
      put(3, mistC, Math.min(0.92, (0.36 + 0.64 * fd) * def.mist));
      const weatherDim = theme.weather === "fog" ? 0.7 : theme.weather === "clear" ? 1 : 0.86;
      put(4, mix3(wins[0], airC, def.winWash), def.winGain * weatherDim);
      put(5, mix3(wins[1 % wins.length], airC, def.winWash), def.mistTop);
      put(6, mix3(wins[2 % wins.length], airC, def.winWash), 1 / def.mistH);
      params[28] = def.hazeTop;
      params[29] = 1 / def.hazeH;
      params[30] = Math.min(0.9, 0.2 + 0.62 * fd);
      params[31] = 0.34;

      // What moves on this plane.
      const rng = new Rng((seed ^ (0x51ed + i * 977)) >>> 0);
      const ads = new Float32Array(MAX_ADS * 4);
      let nAds = 0;
      const total = bake.ads.length / 4;
      for (let k = 0; k < total && nAds < MAX_ADS; k++) {
        if (total > MAX_ADS && !rng.chance(MAX_ADS / total + 0.1)) continue;
        ads.set(bake.ads.subarray(k * 4, k * 4 + 4), nAds * 4);
        nAds++;
      }
      const sites = new Float32Array(MAX_SITES * 4);
      let nSites = 0;
      let lastX = -1e9;
      const want = i === 1 ? 2 : i === 2 ? MAX_SITES : 0;
      const minGap = i === 1 ? 1100 : 260;
      const order: number[] = [];
      for (let k = 0; k < bake.roofs.length / 4; k++) order.push(k);
      order.sort((p, q) => bake.roofs[p * 4] - bake.roofs[q * 4]);
      for (const k of order) {
        if (nSites >= want) break;
        const x = bake.roofs[k * 4];
        if (x - lastX < minGap || !rng.chance(0.6)) continue;
        sites[nSites * 4] = x;
        sites[nSites * 4 + 1] = bake.roofs[k * 4 + 1];
        sites[nSites * 4 + 2] = rng.next();
        sites[nSites * 4 + 3] = rng.next();
        nSites++;
        lastX = x;
      }
      this.planes.push({
        def,
        tex,
        params,
        view: new Float32Array(4),
        rect: new Float32Array(4),
        lights: bake.lights,
        ads: ads.subarray(0, nAds * 4),
        sites: sites.subarray(0, nSites * 4),
        top: Math.min(spec.bandTop, def.mistTop),
      });
    }
    this.planeProg?.u3f("uFlashCol", flash[0], flash[1], flash[2]);

    // ---- megastructures
    const megaBody = mix3(theme.building, airC, Math.min(0.95, 0.8 + 0.16 * fd));
    const megaRim = mix3(megaBody, rimLight, 0.42);
    const mp = this.megaProg;
    if (mp) {
      mp.u3f("uBody", megaBody[0], megaBody[1], megaBody[2]);
      mp.u3f("uRim", megaRim[0], megaRim[1], megaRim[2]);
      const ml = mix3(wins[0], airC, 0.45);
      mp.u3f("uLight", ml[0], ml[1], ml[2]);
    }
    this.megaOpacity = 1;
    this.megaLights = theme.weather === "fog" ? 0.35 : theme.weather === "clear" ? 0.7 : 0.5;
    this.layoutMega(new Rng((seed ^ 0x3e6a) >>> 0));

    // ---- colours of the moving parts
    this.cBeam = hex3(mix3(air.glow, WHITE3, 0.5));
    this.cSteam = hex3(mix3(mistC, WHITE3, 0.45));
    this.steamAlpha = theme.weather === "fog" ? 0.4 : 0.7;
    this.cAds = [hex3(mix3(theme.secondary, airC, 0.15)), hex3(mix3(theme.accent, airC, 0.2)), hex3(mix3(wins[0], airC, 0.15))];
    this.cTail = hex3(mix3(theme.secondary, [1, 0.6, 0.4], 0.5));
  }

  private layoutMega(rng: Rng): void {
    const rc = this.rc;
    if (!rc) return;
    const data: number[] = [];
    const beacons: number[] = [];
    const end = COURSE_LENGTH * MEGA_FX + MEGA_MARGIN;
    const bottom = 1620;
    const part = (cx: number, top: number, bot: number, hwTop: number, hwBot: number, fade: number, sh: number) => {
      data.push(cx, top, bot, rng.next(), hwTop, hwBot, fade, sh);
    };
    let x = -MEGA_MARGIN + rng.range(0, 260);
    while (x < end) {
      const kind = rng.int(0, 4);
      const wide = rng.range(120, 270);
      const top = rng.range(180, 640);
      const lost = top < 430;
      const fade = lost ? rng.range(160, 320) : 5;
      const sh = rng.range(0.08, 0.3);
      const cx = x + wide / 2;
      if (kind === 0) {
        // Monolith: one tapered slab.
        part(cx, top, bottom, wide * rng.range(0.24, 0.42), wide * 0.5, fade, sh);
        if (!lost) beacons.push(cx, top, rng.next(), 0);
      } else if (kind === 1) {
        // Stepped arcology: slabs narrowing upwards.
        const n = rng.int(3, 4);
        const step = rng.range(90, 170);
        for (let i = 0; i < n; i++) {
          const hw = wide * (0.5 - 0.11 * (n - 1 - i));
          part(cx, top + step * i, bottom, hw * 0.94, hw, i === 0 ? fade : 4, sh + 0.03 * i);
        }
        if (!lost) beacons.push(cx, top, rng.next(), 0);
      } else if (kind === 2) {
        // Twin pylons tied by decks.
        const gap = wide * rng.range(0.28, 0.4);
        const hw = rng.range(24, 44);
        part(cx - gap, top, bottom, hw * 0.7, hw, fade, sh);
        part(cx + gap, top + rng.range(-40, 60), bottom, hw * 0.7, hw, fade, sh + 0.04);
        let dy = top + fade + rng.range(120, 220);
        for (let i = 0; i < 3 && dy < 1150; i++) {
          part(cx, dy, dy + rng.range(12, 20), gap, gap, 2, sh + 0.1);
          dy += rng.range(150, 260);
        }
      } else if (kind === 3) {
        // Needle carrying discs.
        part(cx, top, bottom, 7, rng.range(30, 52), lost ? fade : 4, sh);
        const d0 = top + (lost ? fade : 0) + rng.range(70, 160);
        part(cx, d0, d0 + 16, rng.range(74, 120), rng.range(40, 70), 2, sh + 0.08);
        part(cx, d0 + 16, d0 + 60, 34, 22, 2, sh + 0.02);
        if (!lost) beacons.push(cx, top, rng.next(), 0);
      } else {
        // A-frame: a mountain of a building.
        part(cx, top, bottom, rng.range(14, 30), wide * rng.range(0.6, 0.85), fade, sh);
        if (!lost) beacons.push(cx, top, rng.next(), 0);
      }
      x += wide + rng.range(280, 760);
    }
    this.mega = new Mesh(rc.st, {
      instances: {
        data: new Float32Array(data),
        stride: MEGA_STRIDE * 4,
        attribs: [
          { loc: 1, size: 4, offset: 0 },
          { loc: 2, size: 4, offset: 16 },
        ],
      },
    });
    this.megaBeacons = new Float32Array(beacons);
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass !== Pass.FAR) return;
    const pp = this.planeProg;
    const quad = this.quad;
    if (!pp || !quad || !this.noise) return;
    const st = f.st;
    const v = f.view;
    const b = f.batch;
    const t = f.t;
    const flash = f.env.lightning;
    const low = this.low;
    st.setBlend(Blend.PREMULT);

    // ---- megastructures
    const mp = this.megaProg;
    if (mp && this.mega) {
      v.plane(this.megaView, MEGA_FX, MEGA_FY, 0, REF_Y);
      mp.u4fv("uView", this.megaView);
      mp.u4f("uDyn", flash, 1 / Math.max(v.density, 1e-3), this.megaLights, this.megaOpacity);
      this.mega.drawInstanced();
      if (!low) {
        b.setView(this.megaView);
        b.mode(1.4, 1, 0);
        const bc = this.megaBeacons;
        for (let i = 0; i < bc.length; i += 4) {
          const ph = t * 0.45 + bc[i + 2];
          const s = Math.sin(Math.PI * (ph - Math.floor(ph)));
          const k = s * s * s * s;
          b.glow(bc[i], bc[i + 1] - 3, 9, this.cBeacon, (0.25 + 0.75 * k) * this.megaOpacity);
        }
      }
    }

    // ---- skylines, far to near
    const planes = this.planes;
    for (let i = 0; i < planes.length; i++) {
      const p = planes[i];
      const d = p.def;
      v.plane(p.view, d.fx, d.fy, 0, REF_Y);
      const r = v.planeRect(p.rect, d.fx, d.fy, 0, REF_Y);
      const y0 = Math.max(r[1], p.top - 2);
      if (y0 < r[3]) {
        // Uniform setters flush the batch (which binds its own texture to unit 0): bind the strip after them.
        pp.u4fv("uP", p.params);
        pp.u4fv("uView", p.view);
        pp.u4f("uRect", r[0], y0, r[2], r[3]);
        // The mist noise repeats every MIST_PERIOD plane units: wrap the drift so it stays small whatever the clock says.
        pp.u4f("uDyn", flash, v.density, (t * (5 + 3 * i)) % MIST_PERIOD, 0);
        st.bindTexture(0, p.tex.handle);
        st.bindTexture(1, this.noise.handle);
        quad.draw();
      }
      if (low && i === 0) continue;
      b.setView(p.view);
      this.extras(f, p, i, r[0], r[2], r[1], r[3]);
    }
  }

  /** Lights, traffic, ads, beams and steam of one plane, culled to its visible rect. */
  private extras(f: FrameCtx, p: Plane, index: number, x0: number, x1: number, y0: number, y1: number): void {
    const b = f.batch;
    const d = p.def;
    const t = f.t;
    const low = this.low;
    const tile = d.spec.tileW;
    const k0 = Math.floor((x0 - 160) / tile);
    const k1 = Math.floor((x1 + 160) / tile);

    // Searchlights (mid plane): pairs of soft cones sweeping the cloud base.
    if (index === 1 && !low) {
      const s = p.sites;
      b.mode(0.55, 1, 0);
      for (let k = k0; k <= k1; k++) {
        for (let i = 0; i < s.length; i += 4) {
          const x = s[i] + k * tile;
          if (x < x0 - 520 || x > x1 + 520) continue;
          const y = s[i + 1];
          for (let j = 0; j < 2; j++) {
            const a = (j === 0 ? -0.22 : 0.26) + 0.5 * Math.sin(t * (0.16 + 0.07 * s[i + 3]) + s[i + 2] * 6.28 + j * 2.4);
            const len = 560 + 160 * s[i + 3];
            const dx = Math.sin(a) * len;
            const dy = -Math.cos(a) * len;
            b.ribbonBegin(true, 1.4);
            b.ribbonPoint(x, y - 2, 7, this.cBeam, 0.34);
            b.ribbonPoint(x + dx * 0.35, y + dy * 0.35, 46, this.cBeam, 0.17);
            b.ribbonPoint(x + dx, y + dy, 118, this.cBeam, 0);
            b.ribbonEnd();
          }
          b.glow(x, y - 2, 12, this.cBeam, 0.5);
        }
      }
    }

    // Flying traffic: streaks that keep to their lanes, one direction per lane.
    {
      const lanes = d.lanes;
      const gap = low ? d.carGap * 2 : d.carGap;
      b.mode(1.1, 1, 0);
      for (let l = 0; l < lanes.length; l++) {
        const dir = (l + index) % 2 === 0 ? 1 : -1;
        const off = t * d.carSpeed * dir * (1 + 0.3 * l);
        const i0 = Math.floor((x0 - 40 - off) / gap);
        const i1 = Math.ceil((x1 + 40 - off) / gap);
        const color = dir > 0 ? this.cHead : this.cTail;
        for (let i = i0; i <= i1; i++) {
          const h = hash01(i, this.seed + l * 31 + index * 7);
          if (h < 0.3) continue;
          const x = i * gap + off + (h - 0.5) * gap * 0.8;
          const y = lanes[l] + Math.sin(x * 0.0031 + l * 1.7) * 9 + (h - 0.5) * 7;
          if (y < y0 - 4 || y > y1 + 4) continue;
          const a = 0.5 + 0.5 * h;
          b.glowLine(x - d.carLen * 3.2 * dir, y, x, y, d.carW * 2.2, color, a * 0.3);
          b.line(x - d.carLen * 0.45 * dir, y, x, y, d.carW, color, a);
        }
      }
    }

    // Mast and crane lights: most blink slowly out of step, some burn steadily.
    {
      const li = p.lights;
      const step = low ? 8 : 4;
      const r = d.lightR;
      b.mode(1.5, 1, 0);
      for (let k = k0; k <= k1; k++) {
        const ox = k * tile;
        for (let i = 0; i < li.length; i += step) {
          const x = li[i] + ox;
          if (x < x0 - 12 || x > x1 + 12) continue;
          const ph = li[i + 2];
          if (ph < 0.3) {
            b.glow(x, li[i + 1], r * 0.8, this.cSteady, 0.5);
          } else {
            const c = t * (0.42 + 0.2 * ph) + ph * 9;
            const s = Math.sin(Math.PI * (c - Math.floor(c)));
            const s2 = s * s;
            b.glow(x, li[i + 1], r * li[i + 3], this.cBeacon, 0.16 + 0.84 * s2 * s2 * s2);
          }
        }
      }
    }

    // Holo-ads on rooftop billboards: dim, breathing, changing face now and then.
    if (index >= 1 && this.adWide.length > 0 && this.adTall.length > 0) {
      const ads = p.ads;
      b.mode(index === 2 ? 0.95 : 0.75, 1, 0);
      for (let k = k0; k <= k1; k++) {
        for (let i = 0; i < ads.length; i += 4) {
          const x = ads[i] + k * tile;
          const w = ads[i + 2];
          if (x + w < x0 || x > x1) continue;
          const y = ads[i + 1];
          const h = ads[i + 3];
          const id = (i >> 2) + k * 3;
          const hsh = hash01(id, this.seed + index);
          const cyc = low ? 0 : t * 0.13 + hsh * 7;
          const turn = Math.floor(cyc);
          const u = cyc - turn;
          const list = h > w ? this.adTall : this.adWide;
          const face = list[(((turn + id) % list.length) + list.length) % list.length];
          // Fade through black when the face changes; a slow breath and a faint mains buzz otherwise.
          const sw = low ? 1 : Math.min(1, u * 9, (1 - u) * 9);
          const a = sw * (0.62 + 0.2 * Math.sin(t * 1.7 + hsh * 40) + (low ? 0 : 0.06 * Math.sin(t * 47 + hsh * 90)));
          const color = this.cAds[(((turn + id) % 3) + 3) % 3];
          b.rect(x, y, w, h, color, a * 0.16);
          b.sprite(face, x + 1, y + 1, w - 2, h - 2, color, a);
        }
      }
    }

    // Steam from rooftop vents (near plane): soft puffs that rise, swell and lean with the wind.
    if (index === 2 && !low) {
      const s = p.sites;
      const lean = Math.max(-60, Math.min(60, f.env.wind * 0.12)) + 10;
      const n = 6;
      b.mode(1, 0, 0);
      for (let k = k0; k <= k1; k++) {
        for (let i = 0; i < s.length; i += 4) {
          const x = s[i] + k * tile + (s[i + 3] - 0.5) * 24;
          if (x < x0 - 120 || x > x1 + 120) continue;
          const y = s[i + 1];
          for (let j = 0; j < n; j++) {
            const c = t * 0.09 + s[i + 2] + j / n;
            const u = c - Math.floor(c);
            const a = this.steamAlpha * Math.min(1, u * 7) * (1 - u) * Math.sqrt(1 - u);
            b.glow(x + lean * u * u + Math.sin(u * 5 + j * 2.1 + s[i + 2] * 9) * 8, y - 2 - u * 150, 9 + 46 * u, this.cSteam, a, 1.3);
          }
        }
      }
    }
  }

  private disposeLevel(): void {
    for (const p of this.planes) p.tex.dispose();
    this.planes = [];
    this.mega?.dispose();
    this.mega = null;
  }

  dispose(): void {
    this.disposeLevel();
    this.planeProg?.dispose();
    this.megaProg?.dispose();
    this.quad?.dispose();
    this.noise?.dispose();
    this.planeProg = null;
    this.megaProg = null;
    this.quad = null;
    this.noise = null;
    this.rc = null;
    this.level = null;
    this.theme = null;
  }
}

/** A holo-ad face: white on transparent (tinted by the batch), framed, with scanlines. */
function paintAd(g: CanvasRenderingContext2D, w: number, h: number, word: string, tall: boolean): void {
  g.fillStyle = "rgba(255,255,255,0.1)";
  g.fillRect(0, 0, w, h);
  g.strokeStyle = "rgba(255,255,255,0.75)";
  g.lineWidth = 1;
  g.strokeRect(0.5, 0.5, w - 1, h - 1);
  g.fillStyle = "#ffffff";
  g.textAlign = "center";
  g.textBaseline = "middle";
  if (tall) {
    const size = Math.min(w * 0.72, (h - 6) / word.length);
    g.font = `800 ${size}px ${FONT}`;
    for (let i = 0; i < word.length; i++) g.fillText(word[i], w / 2, 4 + size * (i + 0.5) + (h - 8 - size * word.length) * 0.5);
  } else {
    g.font = `800 ${h * 0.62}px ${FONT}`;
    g.fillText(word, w / 2, h * 0.54, w - 6);
  }
  g.globalCompositeOperation = "destination-out";
  g.fillStyle = "rgba(0,0,0,0.28)";
  for (let y = 1; y < h; y += 2) g.fillRect(0, y, w, 0.6);
  g.globalCompositeOperation = "source-over";
}
