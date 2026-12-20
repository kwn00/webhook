/**
 * Everything behind the playfield: sky gradient, stars, sky traffic, the
 * striped synthwave sun and three parallax skyline layers. Layers are painted
 * once into tiling offscreen canvases (haze, and on fog days the fog banks,
 * baked in) and always blitted 1:1 at whole device pixels — the cheapest blit
 * there is — in column runs that skip the empty sky above the silhouettes;
 * they are re-painted only when the camera zoom drifts more than 25% from the
 * zoom they were made for. Sky, horizon glow and the band below the horizon
 * share one opaque 1px column stretched over the screen, and the stars tile
 * and sun sprite have the weather dimming baked in, so the whole backdrop is
 * plain blits (see canvas.ts for why). The sun sits in front of the far layer:
 * that layer is nearly sky-colored, so behind it the disc looked cut by
 * invisible shapes.
 */
import type { Level } from "@/game/level";
import { Rng } from "@/game/rng";
import type { Quality } from "../types";
import { context2d, fadeCanvas, makeCanvas, releaseCanvas } from "./canvas";
import { type Theme, mix, rgba } from "./theme";
import type { View } from "./view";

interface LayerDef {
  /** Horizontal parallax factor. */
  f: number;
  /** Vertical parallax factor (close to 1: tall portrait views must not expose the layer's feet). */
  fy: number;
  /** Size relative to the playfield. */
  depth: number;
  /** World y the silhouettes stand on when the camera is at CAM_REF. */
  base: number;
  tileW: number;
  minH: number;
  maxH: number;
  /** Probability a window slot is lit. */
  lit: number;
  win: number;
  haze: number;
}

const LAYER_DEFS: LayerDef[] = [
  { f: 0.12, fy: 0.86, depth: 0.55, base: 1300, tileW: 2600, minH: 240, maxH: 980, lit: 0.045, win: 7, haze: 0.55 },
  { f: 0.28, fy: 0.9, depth: 0.72, base: 1420, tileW: 2200, minH: 170, maxH: 700, lit: 0.075, win: 7, haze: 0.42 },
  { f: 0.5, fy: 0.95, depth: 0.88, base: 1505, tileW: 1900, minH: 120, maxH: 470, lit: 0.11, win: 8, haze: 0.34 },
];
const CAM_REF = 1050;
/** Haze veil over each layer's silhouettes, far -> near (fog days get a heavier one). */
const ATMOS_VEIL = [0, 0.07, 0.12];
const FOG_VEIL = [0.4, 0.32, 0.24];
/** How far the sun's colors lean toward the horizon sky. */
const SUN_DIM = 0.22;
/** Sun center above the horizon, in sun radii. */
const SUN_RISE = 0.78;
/** Headroom above the tallest silhouette for spires (layer units). */
const TOP = 150;
/** Silhouettes continue this far below their base (windows and all), fading into haze. */
const SKIRT = 300;
/**
 * Max CSS px per layer unit (bounds tile memory: 1.5 device px per unit at DPR 2).
 * Expressed in CSS px so a layer's on-screen size never depends on DPR or on the
 * dynamic resolution scale (a governor step must not resize the skyline).
 */
const MAX_CSS_SCALE = 0.75;
const AVIATION = "#ff3355";
const TAU = Math.PI * 2;
/** Width of the column runs a layer tile is blitted in (device px). */
const RUN_W = 128;
/**
 * Adjacent columns are merged into one blit while that wastes fewer device px
 * (empty sky blitted anyway) than this: about what one extra drawImage call
 * costs, so small tiles ('low', phones) end up with a few blits per copy.
 */
const RUN_MERGE_PX = 24000;
/** Sky column resolution: rows per screen device px, clamped. */
const COLUMN_DENSITY = 0.5;
const COLUMN_MIN = 128;
const COLUMN_MAX = 1024;

interface SkyLane {
  /** Height above the horizon as a fraction of the screen height. */
  h: number;
  /** Parallax against camera x. */
  f: number;
  /** Drift in CSS px / s (sign = direction). */
  v: number;
  n: number;
  size: number;
  trail: number;
  color: string;
}

const SKY_LANES: SkyLane[] = [
  { h: 0.16, f: 0.08, v: 34, n: 3, size: 2.2, trail: 26, color: "#fff1c4" },
  { h: 0.24, f: 0.1, v: -48, n: 2, size: 2.4, trail: 30, color: "#ff4d6a" },
  { h: 0.42, f: 0.05, v: 20, n: 2, size: 1.6, trail: 16, color: "#fff1c4" },
  { h: 0.62, f: 0.03, v: -14, n: 2, size: 1.3, trail: 10, color: "#ff4d6a" },
];

/** Silhouette record: x, w, h, shape, seed. */
const SHAPE_STRIDE = 5;
/** Light record: x, y (negative = above base), phase. */
const LIGHT_STRIDE = 3;

interface Layer {
  def: LayerDef;
  shapes: Float32Array;
  lights: Float32Array;
  tile: HTMLCanvasElement | null;
  /** Blit runs over the tile: x, width and first painted row (device px), flattened. */
  runs: Int32Array;
  /** Camera zoom the tile was painted for (it is always blitted 1:1). */
  zoom: number;
  dpr: number;
  /** Device px per layer unit inside the tile. */
  scale: number;
  /** Hazed body color used below the tile. */
  below: string;
}

interface Twinkle {
  x: number;
  y: number;
  phase: number;
  speed: number;
}

export class Backdrop {
  private theme: Theme | null = null;
  private seed = 0;
  private weatherDim = 1;
  private fog = false;
  private layers: Layer[] = [];
  private stars: HTMLCanvasElement | null = null;
  private sun: HTMLCanvasElement | null = null;
  private sunR = 0;
  private twinkles: Twinkle[] = [];
  /**
   * Opaque 1px-wide column holding the sky gradient (screen top -> horizon),
   * the horizon glow and the flat band below the horizon, for the current
   * horizon height. Stretched over the whole screen it is the first, and only
   * full-screen, backdrop pass; it is repainted (1 x rows px) when the horizon moves.
   */
  private column: HTMLCanvasElement | null = null;
  private columnRows = 0;
  /** Horizon row the column was painted for (whole rows: about 2 device px). */
  private columnKey = NaN;
  private skyStops: [number, string][] = [];
  private glowStops: [number, string][] = [];
  private horizonColor = "#000000";
  private startX = 0;
  private finishX = 1;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;

  constructor(private readonly ctx: CanvasRenderingContext2D) {}

  setLevel(level: Level, theme: Theme): void {
    this.theme = theme;
    this.seed = level.seed;
    this.startX = level.start.x;
    this.finishX = Math.max(level.finishX, level.start.x + 1);
    this.weatherDim = level.weather === "clear" ? 1 : level.weather === "snow" ? 0.55 : 0.35;
    this.fog = level.weather === "fog";
    for (const l of this.layers) releaseCanvas(l.tile);
    const rng = new Rng((level.seed ^ 0x5eed1e55) >>> 0);
    this.layers = LAYER_DEFS.map((def) => buildLayer(def, rng));

    this.skyStops = [
      [0, theme.skyTop],
      [0.55, mix(theme.skyTop, theme.skyBottom, 0.55)],
      [1, theme.skyBottom],
    ];
    const glow = mix(theme.haze, "#ffffff", 0.2);
    this.glowStops = [
      [0, rgba(theme.haze, 0)],
      [0.75, rgba(theme.haze, 0.16)],
      [1, rgba(glow, 0.32)],
    ];
    this.horizonColor = mix(theme.skyBottom, glow, 0.32);
    this.columnKey = NaN;
    this.rebuildScreenAssets();
  }

  /** Screen-size dependent sprites (stars tile, sun). */
  resize(cssW: number, cssH: number, dpr: number): void {
    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;
    if (this.theme) this.rebuildScreenAssets();
  }

  private rebuildScreenAssets(): void {
    const theme = this.theme;
    if (!theme) return;
    const { cssW, cssH, dpr } = this;
    const rng = new Rng((this.seed ^ 0x57a25) >>> 0);

    // Stars + film grain tile, with the weather dimming baked in.
    releaseCanvas(this.stars);
    const tileCss = 256;
    const st = makeCanvas(tileCss * dpr, tileCss * dpr);
    const sg = context2d(st);
    sg.scale(dpr, dpr);
    for (let i = 0; i < 900; i++) {
      sg.fillStyle = rng.chance(0.5) ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.05)";
      sg.fillRect(rng.range(0, tileCss), rng.range(0, tileCss), 1, 1);
    }
    const tints = ["#ffffff", "#ffffff", "#ffffff", mix(theme.primary, "#ffffff", 0.6), mix(theme.secondary, "#ffffff", 0.6)];
    for (let i = 0; i < 34; i++) {
      const s = rng.chance(0.15) ? rng.range(1.3, 1.9) : rng.range(0.6, 1.2);
      sg.globalAlpha = rng.range(0.25, 0.9);
      sg.fillStyle = rng.pick(tints);
      sg.beginPath();
      sg.arc(rng.range(2, tileCss - 2), rng.range(2, tileCss - 2), s * 0.5, 0, TAU);
      sg.fill();
    }
    sg.globalAlpha = 1;
    fadeCanvas(sg, this.weatherDim);
    this.stars = st;

    releaseCanvas(this.column);
    this.columnRows = Math.max(COLUMN_MIN, Math.min(COLUMN_MAX, Math.round(cssH * dpr * COLUMN_DENSITY)));
    this.column = makeCanvas(1, this.columnRows);
    context2d(this.column, true);
    this.columnKey = NaN;

    this.twinkles = [];
    for (let i = 0; i < 16; i++) {
      this.twinkles.push({ x: rng.next(), y: rng.range(0.02, 0.5), phase: rng.range(0, 6.28), speed: rng.range(0.7, 2.2) });
    }

    releaseCanvas(this.sun);
    this.sunR = Math.max(60, Math.min(220, Math.min(cssW, cssH) * 0.23));
    this.sun = paintSun(Math.round(this.sunR * dpr), theme, 0.4 + 0.6 * this.weatherDim);
  }

  /** Repaint the sky column for a horizon at `hRow` (column rows from the top). */
  private paintColumn(hRow: number): void {
    const c = this.column;
    if (!c) return;
    const g = context2d(c, true);
    const rows = this.columnRows;
    const sky = g.createLinearGradient(0, 0, 0, Math.max(1, hRow));
    for (const [o, col] of this.skyStops) sky.addColorStop(o, col);
    g.fillStyle = sky;
    g.fillRect(0, 0, 1, Math.min(rows, hRow));
    // Horizon glow: the half screen above the horizon.
    const top = hRow - rows * 0.5;
    const glow = g.createLinearGradient(0, top, 0, hRow);
    for (const [o, col] of this.glowStops) glow.addColorStop(o, col);
    g.fillStyle = glow;
    g.fillRect(0, top, 1, hRow - top);
    if (hRow < rows) {
      g.fillStyle = this.horizonColor;
      g.fillRect(0, hRow, 1, rows - hRow);
    }
  }

  draw(v: View, t: number, quality: Quality): void {
    const theme = this.theme;
    const column = this.column;
    if (!theme || !column) return;
    const g = this.ctx;
    const { cssW, cssH, dpr } = v;
    const horizon = this.layerBase(v, this.layers[0].def) - 0.04 * cssH;
    const hy = Math.max(8, Math.min(cssH * 1.5, horizon));

    // Sky down to the horizon, horizon glow and the flat band below it: one opaque pass.
    const key = Math.round((hy / cssH) * this.columnRows);
    if (key !== this.columnKey) {
      this.paintColumn(key);
      this.columnKey = key;
    }
    g.drawImage(column, 0, 0, cssW, cssH);

    // Stars: 1:1 tiles at whole device pixels, slow drift.
    const stars = this.stars;
    if (stars) {
      const tile = stars.width;
      const hyDev = Math.round(hy * dpr);
      let ox = Math.round((-v.camX * 0.01 * dpr) % tile);
      if (ox > 0) ox -= tile;
      let oy = Math.round((-v.camY * 0.01 * dpr) % tile);
      if (oy > 0) oy -= tile;
      const W = Math.round(cssW * dpr);
      g.setTransform(1, 0, 0, 1, 0, 0);
      for (let y = oy; y < hyDev; y += tile) {
        const h = Math.min(tile, hyDev - y);
        for (let x = ox; x < W; x += tile) g.drawImage(stars, 0, 0, tile, h, x, y, tile, h);
      }
      v.screen(g);
    }
    if (quality === "high" && this.weatherDim > 0.5) {
      g.fillStyle = "#ffffff";
      for (let i = 0; i < this.twinkles.length; i++) {
        const tw = this.twinkles[i];
        const a = 0.5 + 0.5 * Math.sin(t * tw.speed + tw.phase);
        if (a < 0.35) continue;
        const x = tw.x * cssW;
        const y = tw.y * hy;
        const s = 1 + a * 2.2;
        g.globalAlpha = a * 0.8;
        g.fillRect(x - s, y - 0.5, s * 2, 1);
        g.fillRect(x - 0.5, y - s, 1, s * 2);
      }
      g.globalAlpha = 1;
    }

    const high = quality === "high";
    let painted = false;
    for (let i = 0; i < this.layers.length; i++) {
      const l = this.layers[i];
      const stale = !l.tile || l.dpr !== dpr || v.zoom > l.zoom * 1.25 || v.zoom < l.zoom / 1.25;
      // Re-paint at most one existing layer per frame; missing ones always.
      if (stale && (!l.tile || !painted)) {
        this.paintLayer(l, i, v.zoom, dpr);
        painted = true;
      }
      this.drawLayer(v, l, t, high);
      if (i === 0) {
        this.drawSun(v, horizon);
        if (high) this.drawSkyTraffic(v, t, hy);
      }
    }
  }

  /** The sun drifts across the sky over the course, sinking into the horizon haze. */
  private drawSun(v: View, horizon: number): void {
    const sun = this.sun;
    if (!sun) return;
    const g = this.ctx;
    const dpr = v.dpr;
    const p = clamp01((v.camX - this.startX) / (this.finishX - this.startX));
    // The sprite is square but cropped below the horizon: center by its width.
    const sx = Math.round(v.cssW * (0.76 - 0.5 * p) * dpr - sun.width / 2);
    const sy = Math.round((horizon - this.sunR * SUN_RISE) * dpr - sun.width / 2);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(sun, sx, sy);
    v.screen(g);
  }

  /** Tiny flying cars crossing the sky on a few lanes (fills tall portrait skies). */
  private drawSkyTraffic(v: View, t: number, hy: number): void {
    const g = this.ctx;
    const span = v.cssW + 120;
    g.globalCompositeOperation = "lighter";
    for (let l = 0; l < SKY_LANES.length; l++) {
      const lane = SKY_LANES[l];
      const y = hy - lane.h * v.cssH;
      if (y < 4) continue;
      const dir = lane.v > 0 ? 1 : -1;
      const shift = t * lane.v - v.camX * lane.f * v.zoom;
      g.fillStyle = lane.color;
      for (let k = 0; k < lane.n; k++) {
        let x = (k * span) / lane.n + shift + l * 97;
        x = (((x % span) + span) % span) - 60;
        const bob = Math.sin(t * 0.7 + k * 2.1 + l) * 3;
        g.globalAlpha = 0.18;
        g.fillRect(x - dir * lane.trail, y + bob - 0.5, dir * lane.trail, 1);
        g.globalAlpha = 0.9;
        g.fillRect(x - lane.size / 2, y + bob - lane.size / 2, lane.size, lane.size);
      }
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  private layerBase(v: View, def: LayerDef): number {
    return v.cssH * 0.5 + v.shakeY + (def.base - CAM_REF - (v.camY - CAM_REF) * def.fy) * v.zoom;
  }

  private drawLayer(v: View, layer: Layer, t: number, high: boolean): void {
    const tile = layer.tile;
    if (!tile) return;
    const g = this.ctx;
    const { def } = layer;
    const dpr = v.dpr;
    const s = layer.scale / dpr; // CSS px per layer unit
    const tw = tile.width;
    const th = tile.height;
    const step = tw / dpr;
    let off = (-v.camX * def.f * v.zoom + v.shakeX) % step;
    if (off > 0) off -= step;
    const base = this.layerBase(v, def);
    const W = Math.round(v.cssW * dpr);
    const H = Math.round(v.cssH * dpr);
    const top = Math.round((base - (TOP + def.maxH) * s) * dpr);
    if (top < H) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      const R = layer.runs;
      for (let x = Math.round(off * dpr); x < W; x += tw) {
        for (let k = 0; k < R.length; k += 3) {
          const dx = x + R[k];
          const w = R[k + 1];
          if (dx >= W) break;
          if (dx + w <= 0) continue;
          const sy = R[k + 2];
          const dy = top + sy;
          if (dy >= H || sy >= th) continue;
          g.drawImage(tile, R[k], sy, w, th - sy, dx, dy, w, th - sy);
        }
      }
      const below = top + th;
      if (below < H) {
        g.fillStyle = layer.below;
        g.fillRect(0, below, W, H - below);
      }
      v.screen(g);
    }
    if (!high) return;

    // Blinking aviation lights on the tallest silhouettes.
    const L = layer.lights;
    const r = Math.max(1, 2.4 * s);
    g.globalCompositeOperation = "lighter";
    g.fillStyle = AVIATION;
    for (let k = 0; k < L.length; k += LIGHT_STRIDE) {
      const a = Math.sin(t * 2.6 + L[k + 2]);
      if (a < 0.2) continue;
      const ly = base + L[k + 1] * s;
      for (let x = off + L[k] * s; x < v.cssW + r; x += step) {
        if (x < -r) continue;
        g.globalAlpha = a * 0.35;
        g.fillRect(x - r * 2.5, ly - r * 2.5, r * 5, r * 5);
        g.globalAlpha = a;
        g.fillRect(x - r * 0.6, ly - r * 0.6, r * 1.2, r * 1.2);
      }
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  private paintLayer(layer: Layer, index: number, zoom: number, dpr: number): void {
    const theme = this.theme;
    if (!theme) return;
    const { def } = layer;
    const sc = Math.min(MAX_CSS_SCALE, zoom * def.depth) * dpr;
    const w = Math.max(1, Math.round(def.tileW * sc));
    const h = Math.max(1, Math.ceil((TOP + def.maxH + SKIRT) * sc));
    let c = layer.tile;
    if (c) {
      c.width = w;
      c.height = h;
    } else {
      c = makeCanvas(w, h);
    }
    const g = context2d(c);
    g.setTransform(w / def.tileW, 0, 0, sc, 0, 0);
    const baseY = TOP + def.maxH;
    const body = theme.layers[index];
    const rim = theme.layerRims[index];
    const S = layer.shapes;
    const lineW = 1.2 / sc;
    for (let k = 0; k < S.length; k += SHAPE_STRIDE) {
      for (let wrap = 0; wrap < 2; wrap++) {
        const x = S[k] - wrap * def.tileW;
        const bw = S[k + 1];
        if (wrap === 1 && x + bw <= 0) continue;
        paintSilhouette(g, x, baseY, bw, S[k + 2], S[k + 3], S[k + 4], body, rim, lineW, def, theme);
      }
    }
    // Aerial perspective: veil the silhouettes (and their windows) only, leaving the
    // sky between them clear. Lifts the near layer off the darker playfield buildings.
    const veil = this.fog ? FOG_VEIL[index] : ATMOS_VEIL[index];
    const hazeColor = theme.skyHaze;
    const veilColor = this.fog ? theme.fog : hazeColor;
    if (veil > 0) {
      g.globalCompositeOperation = "source-atop";
      g.fillStyle = rgba(veilColor, veil);
      g.fillRect(0, 0, def.tileW, baseY + SKIRT + 1);
      g.globalCompositeOperation = "source-over";
    }
    // Atmospheric haze pooling at the layer's feet, baked in (source-over is associative).
    // Fog days get a deeper, denser haze plus drifting banks in the two nearer layers.
    const haze = this.fog ? Math.min(0.8, def.haze * 1.6) : def.haze;
    const band = def.maxH * (this.fog ? 0.9 : 0.55);
    const grad = g.createLinearGradient(0, baseY - band, 0, baseY);
    grad.addColorStop(0, rgba(hazeColor, 0));
    grad.addColorStop(1, rgba(hazeColor, haze));
    g.fillStyle = grad;
    g.fillRect(0, baseY - band, def.tileW, band);
    g.fillStyle = rgba(hazeColor, haze);
    g.fillRect(0, baseY, def.tileW, SKIRT + 1);
    if (this.fog && index > 0) paintFogBanks(g, def, baseY, theme.fog, new Rng((this.seed ^ (0xf09 + index * 0x9e37)) >>> 0));
    layer.tile = c;
    layer.runs = blitRuns(layer, baseY, band, w / def.tileW, sc, w, h, this.fog && index > 0);
    layer.zoom = zoom;
    layer.dpr = dpr;
    layer.scale = sc;
    // Same color the tile's skirt ends with, so there is no seam below it.
    layer.below = mix(mix(body, veilColor, veil), hazeColor, haze);
  }

  destroy(): void {
    for (const l of this.layers) releaseCanvas(l.tile);
    this.layers = [];
    releaseCanvas(this.stars);
    releaseCanvas(this.sun);
    releaseCanvas(this.column);
    this.stars = null;
    this.sun = null;
    this.column = null;
    this.columnKey = NaN;
  }
}

/**
 * Column runs to blit a layer tile with: everything above a run's first
 * painted row is empty sky. Rows come from the same geometry paintLayer
 * draws (silhouettes with spires and rim stroke, the haze band, fog banks),
 * conservatively rounded outward. Flattened as x, width, first row.
 */
function blitRuns(layer: Layer, baseY: number, band: number, sx: number, sy: number, w: number, h: number, fogBanks: boolean): Int32Array {
  const { def } = layer;
  const n = Math.max(1, Math.ceil(w / RUN_W));
  // Haze band (spans the whole tile, from alpha 0 at its top).
  const tops = new Float64Array(n).fill(baseY - band);
  const mark = (x0: number, x1: number, y: number) => {
    // Layer units -> run columns.
    const c0 = Math.max(0, Math.floor((x0 * sx - 2) / RUN_W));
    const c1 = Math.min(n - 1, Math.floor((x1 * sx + 2) / RUN_W));
    for (let c = c0; c <= c1; c++) if (y < tops[c]) tops[c] = y;
  };
  const S = layer.shapes;
  // Rim stroke, its miter spike on spires (miterLimit 10 x half the 1.2px line) and antialiasing.
  const rim = 7 / sy;
  for (let k = 0; k < S.length; k += SHAPE_STRIDE) {
    const bw = S[k + 1];
    const shape = S[k + 3];
    const spire = shape === 2 ? 0.5 * Math.min(TOP, bw * 0.9) : 0;
    const y = baseY - S[k + 2] - spire - rim;
    for (let wrap = 0; wrap < 2; wrap++) {
      const x = S[k] - wrap * def.tileW;
      if (x + bw <= 0 && wrap === 1) continue;
      mark(x - rim, x + bw + rim, y);
    }
  }
  if (fogBanks) {
    // paintFogBanks: banks reach at most maxH * 0.6 + (maxH * 0.26 + 40) above the base.
    const y = baseY - def.maxH * 0.86 - 40;
    mark(0, def.tileW, y);
  }
  const runs: number[] = [];
  let start = 0;
  let lo = tops[0];
  /** Empty px the current run blits because it starts at its highest column's row. */
  let waste = 0;
  const flush = (end: number) => {
    const x = start * RUN_W;
    const row = Math.max(0, Math.min(h, Math.floor(lo * sy) - 1));
    runs.push(x, Math.min(w, end * RUN_W) - x, row);
  };
  for (let c = 1; c < n; c++) {
    const tc = tops[c];
    const extra = tc >= lo ? (tc - lo) * sy * RUN_W : (lo - tc) * sy * RUN_W * (c - start);
    if (waste + extra <= RUN_MERGE_PX) {
      waste += extra;
      if (tc < lo) lo = tc;
      continue;
    }
    flush(c);
    start = c;
    lo = tc;
    waste = 0;
  }
  flush(n);
  return Int32Array.from(runs);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function buildLayer(def: LayerDef, rng: Rng): Layer {
  const shapes: number[] = [];
  const lights: number[] = [];
  let x = rng.range(0, 40);
  while (x < def.tileW - 40) {
    const w = rng.range(70, 230) * (def.depth < 0.6 ? 1.1 : 1);
    const tall = rng.chance(0.18);
    const h = tall ? rng.range(def.maxH * 0.7, def.maxH) : rng.range(def.minH, def.maxH * 0.62);
    const shape = tall ? rng.int(1, 3) : rng.chance(0.65) ? 0 : rng.int(1, 3);
    const seed = rng.nextU32() & 0xffffff;
    shapes.push(x, w, h, shape, seed);
    if (tall || shape === 2) {
      const spire = shape === 2 ? 0.5 * Math.min(TOP, w * 0.9) : 0;
      lights.push(x + w * 0.5, -(h + spire), rng.range(0, 6.28));
    }
    x += w + (rng.chance(0.3) ? rng.range(10, 60) : rng.range(-30, 4));
  }
  return {
    def,
    shapes: Float32Array.from(shapes),
    lights: Float32Array.from(lights),
    tile: null,
    runs: new Int32Array(0),
    zoom: 0,
    dpr: 0,
    scale: 1,
    below: "#000000",
  };
}

function paintSilhouette(
  g: CanvasRenderingContext2D,
  x: number,
  baseY: number,
  w: number,
  h: number,
  shape: number,
  seed: number,
  body: string,
  rim: string,
  lineW: number,
  def: LayerDef,
  theme: Theme,
): void {
  const rng = new Rng(seed);
  const top = baseY - h;
  const bottom = baseY + SKIRT;
  const full = bottom - top;
  g.fillStyle = body;
  g.beginPath();
  if (shape === 1) {
    // Setback tower.
    const inset = w * rng.range(0.15, 0.28);
    const step = h * rng.range(0.12, 0.22);
    g.rect(x, top + step, w, full - step);
    g.rect(x + inset, top, w - inset * 2, step + 1);
  } else if (shape === 2) {
    // Spire.
    const sp = 0.5 * Math.min(TOP, w * 0.9);
    g.rect(x, top, w, full);
    g.moveTo(x + w * 0.42, top);
    g.lineTo(x + w * 0.5, top - sp);
    g.lineTo(x + w * 0.58, top);
  } else if (shape === 3) {
    // Slanted roof.
    const drop = Math.min(h * 0.2, w * rng.range(0.2, 0.45));
    const leftHigh = rng.chance(0.5);
    g.moveTo(x, leftHigh ? top : top + drop);
    g.lineTo(x + w, leftHigh ? top + drop : top);
    g.lineTo(x + w, bottom);
    g.lineTo(x, bottom);
  } else {
    g.rect(x, top, w, full);
  }
  g.fill();

  // Rim light on the outline so layers separate from each other.
  g.strokeStyle = rim;
  g.lineWidth = lineW;
  g.globalAlpha = 0.55;
  g.stroke();
  g.globalAlpha = 1;

  // Sparse lit windows.
  const ws = def.win;
  const pitchX = ws * rng.range(1.9, 2.6);
  const pitchY = ws * rng.range(1.8, 2.4);
  const lit = def.lit * rng.range(0.4, 1.7);
  const color = theme.windows[rng.int(0, theme.windows.length - 1)];
  const alt = theme.windows[rng.int(0, theme.windows.length - 1)];
  const y0 = top + (shape === 1 ? h * 0.25 : shape === 3 ? h * 0.25 : ws * 2);
  for (let wy = y0; wy < bottom - ws; wy += pitchY) {
    const rowOn = rng.chance(0.82);
    for (let wx = x + ws; wx < x + w - ws * 1.5; wx += pitchX) {
      if (!rowOn || !rng.chance(lit)) continue;
      g.globalAlpha = rng.range(0.35, 0.85);
      g.fillStyle = rng.chance(0.8) ? color : alt;
      g.fillRect(wx, wy, ws, ws * 1.15);
    }
  }
  g.globalAlpha = 1;
}

/** Soft fog banks across a layer tile, wrapped so the tile still repeats seamlessly. */
function paintFogBanks(g: CanvasRenderingContext2D, def: LayerDef, baseY: number, tint: string, rng: Rng): void {
  const grad = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  grad.addColorStop(0, rgba(tint, 0.5));
  grad.addColorStop(0.55, rgba(tint, 0.28));
  grad.addColorStop(1, rgba(tint, 0));
  g.fillStyle = grad;
  const n = Math.max(3, Math.round(def.tileW / 380));
  const pitch = def.tileW / n;
  for (let i = 0; i < n; i++) {
    const x = (i + rng.range(-0.3, 0.3)) * pitch;
    const y = baseY - def.maxH * rng.range(0.25, 0.6);
    const rx = rng.range(260, 460);
    const ry = def.maxH * rng.range(0.16, 0.26) + 40;
    for (let wrap = -1; wrap <= 1; wrap++) {
      const cx = x + wrap * def.tileW;
      if (cx + rx < 0 || cx - rx > def.tileW) continue;
      g.save();
      g.translate(cx, y);
      g.scale(rx, ry);
      g.beginPath();
      g.arc(0, 0, 1, 0, TAU);
      g.fill();
      g.restore();
    }
  }
}

/**
 * Striped synthwave disc with a soft halo, `r` in device px, faded to `alpha`.
 * Square `size` wide, but only as tall as its visible part: everything below
 * the horizon is erased, so those rows are cropped.
 */
function paintSun(r: number, theme: Theme, alpha: number): HTMLCanvasElement {
  const pad = r * 0.75;
  const size = Math.ceil((r + pad) * 2);
  const c = makeCanvas(size, Math.min(size, Math.ceil(size / 2 + r * (SUN_RISE + 0.12)) + 2));
  const g = context2d(c);
  const cx = size / 2;
  const cy = size / 2;
  const halo = g.createRadialGradient(cx, cy, r * 0.5, cx, cy, r + pad);
  halo.addColorStop(0, rgba(theme.accent, 0.4));
  halo.addColorStop(0.45, rgba(theme.secondary, 0.14));
  halo.addColorStop(1, rgba(theme.secondary, 0));
  g.fillStyle = halo;
  g.fillRect(0, 0, size, size);

  g.save();
  g.beginPath();
  g.arc(cx, cy, r, 0, TAU);
  g.clip();
  const body = g.createLinearGradient(0, cy - r, 0, cy + r);
  // Pushed slightly into the sky so accent-colored rings and gates still pop in front of it.
  body.addColorStop(0, mix(theme.accentHot, theme.skyBottom, SUN_DIM));
  body.addColorStop(0.42, mix(theme.accent, theme.skyBottom, SUN_DIM));
  body.addColorStop(1, mix(theme.secondary, theme.skyBottom, SUN_DIM + 0.1));
  g.fillStyle = body;
  g.fillRect(cx - r, cy - r, r * 2, r * 2);
  g.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 8; i++) {
    const y = cy + r * (-0.14 + i * 0.16);
    g.fillRect(cx - r, y, r * 2, r * (0.016 + i * 0.015));
  }
  g.restore();

  // Sink into the horizon: fade the disc and halo out just below the horizon line.
  const horizon = cy + r * SUN_RISE;
  const fade = g.createLinearGradient(0, horizon - r * 0.35, 0, horizon + r * 0.12);
  fade.addColorStop(0, "rgba(0,0,0,0)");
  fade.addColorStop(1, "rgba(0,0,0,1)");
  g.globalCompositeOperation = "destination-out";
  g.fillStyle = fade;
  g.fillRect(0, horizon - r * 0.35, size, size);
  g.globalCompositeOperation = "source-over";
  fadeCanvas(g, alpha);
  return c;
}
