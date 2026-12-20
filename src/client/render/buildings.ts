/**
 * Buildings and towers. Static facades (body, windows, vertical neon signs,
 * rooftop clutter) are painted once per building into offscreen canvases at a
 * resolution matching the current zoom, kept in a pixel-budgeted LRU, and
 * blitted. Roof edges — the ledge-zip targets — are drawn live so they stay
 * crisp at any zoom.
 */
import { LEDGE_GRAB, STREET_Y } from "@/game/constants";
import type { Level, Solid } from "@/game/level";
import { Rng } from "@/game/rng";
import type { Quality } from "../types";
import { context2d, makeCanvas, quantizeScale, releaseCanvas, scaleStale } from "./canvas";
import { FACADE_WORDS, font } from "./text";
import { type Theme, mix } from "./theme";
import type { View } from "./view";

/** Cached facades stop this far below the street; the abyss covers the rest. */
const BELOW_STREET = 300;
const DECOR_HEADROOM = 95;
const SPIRE_HEADROOM = 230;
const MIN_SCALE = 0.25;
const MAX_SCALE = 2;
const MAX_DIM = 4096;
/** Facade cache budget in device px (x4 bytes): bounded for iOS Safari's total canvas memory cap. */
const BUDGET_HIGH = 12e6;
const BUDGET_LOW = 6e6;
const AVIATION = "#ff2d4a";

interface CacheEntry {
  canvas: HTMLCanvasElement;
  /** Requested (quantized) resolution, used for staleness checks. */
  scale: number;
  used: number;
  px: number;
}

export class Buildings {
  private solids: Solid[] = [];
  /** Indices of building/tower solids, sorted by x. */
  private ids: number[] = [];
  private tops = new Float32Array(0);
  private bottoms = new Float32Array(0);
  private seeds = new Uint32Array(0);
  /** Aviation light per building (NaN when none). */
  private lightX = new Float32Array(0);
  private lightY = new Float32Array(0);
  private cache = new Map<number, CacheEntry>();
  private spare: HTMLCanvasElement[] = [];
  private pixels = 0;
  private frame = 0;
  /** Facades painted by the last draw() (other layers skip their prefetch then). */
  paintedLast = 0;
  private theme: Theme | null = null;
  private glowRed: HTMLCanvasElement | null = null;

  constructor(private readonly ctx: CanvasRenderingContext2D) {}

  setLevel(level: Level, theme: Theme, glowRed: HTMLCanvasElement): void {
    this.clearCache();
    this.theme = theme;
    this.glowRed = glowRed;
    this.solids = level.solids;
    this.ids = [];
    level.solids.forEach((s, i) => {
      if (s.kind === "building" || s.kind === "tower") this.ids.push(i);
    });
    const n = this.ids.length;
    this.tops = new Float32Array(n);
    this.bottoms = new Float32Array(n);
    this.seeds = new Uint32Array(n);
    this.lightX = new Float32Array(n).fill(NaN);
    this.lightY = new Float32Array(n).fill(NaN);
    for (let k = 0; k < n; k++) {
      const b = level.solids[this.ids[k]];
      const seed = (level.seed ^ Math.imul(b.style + 1, 0x9e3779b1) ^ Math.imul(k + 7, 0x85ebca6b)) >>> 0;
      this.seeds[k] = seed;
      this.tops[k] = b.y - (b.kind === "tower" ? SPIRE_HEADROOM : DECOR_HEADROOM);
      this.bottoms[k] = Math.min(b.y + b.h, STREET_Y + BELOW_STREET);
      if (b.kind === "tower") {
        const sp = spireOf(b, seed);
        this.lightX[k] = b.x + sp.x;
        this.lightY[k] = b.y - sp.h;
      }
    }
  }

  draw(v: View, t: number, quality: Quality): void {
    const theme = this.theme;
    if (!theme) return;
    const g = this.ctx;
    this.frame++;
    const need = v.density;
    let builds = 0;
    const ids = this.ids;
    const solids = this.solids;

    for (let k = 0; k < ids.length; k++) {
      const b = solids[ids[k]];
      if (b.x > v.x1 || b.x + b.w < v.x0) continue;
      const top = this.tops[k];
      const bottom = this.bottoms[k];
      if (bottom < v.y0 || top > v.y1) continue;
      let e = this.cache.get(k);
      if (!e || (builds < 2 && scaleStale(e.scale, need, MIN_SCALE, MAX_SCALE))) {
        e = this.paint(k, need);
        builds++;
      }
      e.used = this.frame;
      g.drawImage(e.canvas, b.x, top, b.w, bottom - top);
    }

    if (builds === 0) builds += this.prefetch(v, need);
    this.paintedLast = builds;
    this.evict(quality === "high" ? BUDGET_HIGH : BUDGET_LOW);
    this.drawEdges(v, t, theme);
  }

  /** Paint the next building just beyond the right edge of the view; returns facades painted. */
  private prefetch(v: View, need: number): number {
    const ids = this.ids;
    const ahead = v.x1 + (v.x1 - v.x0) * 0.9;
    for (let k = 0; k < ids.length; k++) {
      const b = this.solids[ids[k]];
      if (b.x + b.w < v.x1) continue;
      if (b.x > ahead) return 0;
      const e = this.cache.get(k);
      if (!e || scaleStale(e.scale, need, MIN_SCALE, MAX_SCALE)) {
        this.paint(k, need).used = this.frame;
        return 1;
      }
    }
    return 0;
  }

  private drawEdges(v: View, t: number, theme: Theme): void {
    const g = this.ctx;
    const ids = this.ids;
    const solids = this.solids;
    const grab = LEDGE_GRAB;

    // Roof lines + the upper part of the grab zone (one path, stroked thrice).
    g.beginPath();
    let any = false;
    for (let k = 0; k < ids.length; k++) {
      const b = solids[ids[k]];
      if (b.x > v.x1 || b.x + b.w < v.x0 || b.y > v.y1 || b.y + grab < v.y0) continue;
      g.moveTo(b.x, b.y + grab * 0.45);
      g.lineTo(b.x, b.y);
      g.lineTo(b.x + b.w, b.y);
      g.lineTo(b.x + b.w, b.y + grab * 0.45);
      any = true;
    }
    if (!any) return;
    g.lineJoin = "miter";
    g.lineCap = "butt";
    g.globalCompositeOperation = "lighter";
    g.strokeStyle = theme.primary;
    g.globalAlpha = 0.13;
    g.lineWidth = v.px(11);
    g.stroke();
    g.globalAlpha = 0.5;
    g.lineWidth = v.px(4);
    g.stroke();
    g.strokeStyle = theme.primaryHot;
    g.globalAlpha = 1;
    g.lineWidth = v.px(1.6);
    g.stroke();

    // Lower grab zone (fading) and faint walls below it.
    g.beginPath();
    for (let k = 0; k < ids.length; k++) {
      const b = solids[ids[k]];
      if (b.x > v.x1 || b.x + b.w < v.x0 || b.y > v.y1 || b.y + grab < v.y0) continue;
      g.moveTo(b.x, b.y + grab * 0.45);
      g.lineTo(b.x, b.y + grab);
      g.moveTo(b.x + b.w, b.y + grab * 0.45);
      g.lineTo(b.x + b.w, b.y + grab);
    }
    g.strokeStyle = theme.primary;
    g.globalAlpha = 0.35;
    g.lineWidth = v.px(2);
    g.stroke();
    g.globalCompositeOperation = "source-over";

    g.beginPath();
    for (let k = 0; k < ids.length; k++) {
      const b = solids[ids[k]];
      if (b.x > v.x1 || b.x + b.w < v.x0 || b.y + grab > v.y1) continue;
      g.moveTo(b.x, b.y + grab);
      g.lineTo(b.x, STREET_Y);
      g.moveTo(b.x + b.w, b.y + grab);
      g.lineTo(b.x + b.w, STREET_Y);
    }
    g.strokeStyle = theme.edge;
    g.globalAlpha = 0.7;
    g.lineWidth = v.px(1.5);
    g.stroke();
    g.globalAlpha = 1;

    // Aviation lights on tower spires.
    const glow = this.glowRed;
    if (!glow) return;
    g.globalCompositeOperation = "lighter";
    for (let k = 0; k < ids.length; k++) {
      const lx = this.lightX[k];
      if (lx !== lx) continue;
      const ly = this.lightY[k];
      if (lx < v.x0 - 50 || lx > v.x1 + 50 || ly < v.y0 - 50 || ly > v.y1 + 50) continue;
      const ph = (t * 0.8 + (this.seeds[k] & 1023) / 1023) % 1;
      const on = ph < 0.18 ? 1 : ph < 0.3 ? (0.3 - ph) / 0.12 : 0;
      const s = 34 + on * 50;
      g.globalAlpha = 0.25 + on * 0.75;
      g.drawImage(glow, lx - s / 2, ly - s / 2, s, s);
      g.fillStyle = AVIATION;
      g.fillRect(lx - 2.5, ly - 2.5, 5, 5);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  private paint(k: number, need: number): CacheEntry {
    const theme = this.theme as Theme;
    const b = this.solids[this.ids[k]];
    const top = this.tops[k];
    const h = this.bottoms[k] - top;
    const want = quantizeScale(need, MIN_SCALE, MAX_SCALE);
    const sc = Math.min(want, MAX_DIM / b.w, MAX_DIM / h);
    const pw = Math.max(1, Math.ceil(b.w * sc));
    const ph = Math.max(1, Math.ceil(h * sc));

    let e = this.cache.get(k);
    let c: HTMLCanvasElement;
    if (e) {
      this.pixels -= e.px;
      c = e.canvas;
      c.width = pw;
      c.height = ph;
    } else {
      c = this.spare.pop() ?? makeCanvas(pw, ph);
      c.width = pw;
      c.height = ph;
    }
    const g = context2d(c);
    g.setTransform(pw / b.w, 0, 0, ph / h, 0, 0);
    paintFacade(g, b, top, this.bottoms[k], theme, this.seeds[k], sc);
    if (e) {
      e.scale = want;
      e.px = pw * ph;
    } else {
      e = { canvas: c, scale: want, used: this.frame, px: pw * ph };
      this.cache.set(k, e);
    }
    this.pixels += e.px;
    return e;
  }

  private evict(budget: number): void {
    while (this.pixels > budget) {
      let oldest = -1;
      let oldestUsed = this.frame - 1;
      for (const [k, e] of this.cache) {
        if (e.used < oldestUsed) {
          oldestUsed = e.used;
          oldest = k;
        }
      }
      if (oldest < 0) return;
      const e = this.cache.get(oldest) as CacheEntry;
      this.cache.delete(oldest);
      this.pixels -= e.px;
      if (this.spare.length < 4) {
        e.canvas.width = 1;
        e.canvas.height = 1;
        this.spare.push(e.canvas);
      } else {
        releaseCanvas(e.canvas);
      }
    }
  }

  private clearCache(): void {
    for (const e of this.cache.values()) releaseCanvas(e.canvas);
    for (const c of this.spare) releaseCanvas(c);
    this.cache.clear();
    this.spare = [];
    this.pixels = 0;
  }

  destroy(): void {
    this.clearCache();
    this.solids = [];
    this.ids = [];
  }
}

function spireOf(b: Solid, seed: number): { x: number; h: number } {
  const rng = new Rng(seed ^ 0x51e5);
  return { x: b.w * rng.range(0.3, 0.7), h: rng.range(130, SPIRE_HEADROOM - 12) };
}

/** Paint one facade in local world units: origin = (b.x, top). */
function paintFacade(g: CanvasRenderingContext2D, b: Solid, top: number, bottom: number, theme: Theme, seed: number, sc: number): void {
  const rng = new Rng(seed);
  const w = b.w;
  const roof = b.y - top;
  const h = bottom - b.y;
  const streetLocal = STREET_Y - top;

  const body = g.createLinearGradient(0, roof, 0, roof + h);
  body.addColorStop(0, theme.buildingTop);
  body.addColorStop(Math.min(0.9, 160 / h), theme.building);
  body.addColorStop(1, mix(theme.building, "#000000", 0.4));
  g.fillStyle = body;
  g.fillRect(0, roof, w, h);

  // Volume: rim light on the left, shade on the right.
  g.globalAlpha = 0.22;
  g.fillStyle = theme.edge;
  g.fillRect(0, roof, Math.min(7, w * 0.04), h);
  g.globalAlpha = 0.3;
  g.fillStyle = "#000000";
  const shade = Math.min(16, w * 0.07);
  g.fillRect(w - shade, roof, shade, h);
  g.globalAlpha = 1;

  const tower = b.kind === "tower";
  const variant = tower ? (b.style & 1 ? 2 : 1) : b.style % 4;
  const main = theme.windows[b.style % theme.windows.length];
  const alt = theme.windows[(b.style >> 3) % theme.windows.length];
  const lit = rng.range(0.16, 0.42);
  const winBottom = Math.min(streetLocal + 120, roof + h);
  paintWindows(g, rng, variant, w, roof, winBottom, lit, main, alt, theme);

  if (!tower && w >= 150 && rng.chance(0.5)) paintVerticalSign(g, rng, b, w, roof, streetLocal, theme, sc);

  // Parapet: a dark lip right under the roof edge.
  g.fillStyle = mix(theme.building, "#000000", 0.3);
  g.fillRect(0, roof, w, 5);

  if (tower) paintSpire(g, b, seed, roof, theme);
  else paintRoofClutter(g, rng, w, roof, theme);
}

function paintWindows(
  g: CanvasRenderingContext2D,
  rng: Rng,
  variant: number,
  w: number,
  roof: number,
  bottom: number,
  lit: number,
  main: string,
  alt: string,
  theme: Theme,
): void {
  const unlit = mix(theme.building, theme.edge, 0.35);
  const lightWindow = (x: number, y: number, ww: number, wh: number, a: number) => {
    const c = rng.chance(0.78) ? main : alt;
    g.fillStyle = c;
    g.globalAlpha = a * 0.22;
    g.fillRect(x - 2.5, y - 2.5, ww + 5, wh + 5);
    g.globalAlpha = a;
    g.fillRect(x, y, ww, wh);
  };

  if (variant === 1) {
    // Horizontal glass bands with lit runs.
    const pitch = rng.int(26, 36);
    const bandH = Math.round(pitch * 0.42);
    const mullion = rng.int(9, 13);
    for (let y = roof + 20; y + bandH < bottom; y += pitch) {
      g.globalAlpha = 0.5;
      g.fillStyle = unlit;
      g.fillRect(8, y, w - 16, bandH);
      let x = 8;
      while (x < w - 8) {
        const run = Math.min(rng.range(24, 120), w - 8 - x);
        if (rng.chance(lit * 1.1)) lightWindow(x, y, run, bandH, rng.range(0.45, 0.85));
        x += run;
      }
      g.globalAlpha = 0.6;
      g.fillStyle = theme.building;
      for (let mx = 8 + mullion; mx < w - 8; mx += mullion) g.fillRect(mx, y, 1.5, bandH);
    }
  } else if (variant === 2) {
    // Vertical light strips (towers).
    const pitch = rng.int(16, 24);
    const sw = rng.int(5, 7);
    for (let x = 10; x + sw < w - 8; x += pitch) {
      g.globalAlpha = 0.45;
      g.fillStyle = unlit;
      g.fillRect(x, roof + 18, sw, bottom - roof - 18);
      let y = roof + 18;
      while (y < bottom) {
        const run = Math.min(rng.range(18, 90), bottom - y);
        if (rng.chance(lit)) lightWindow(x, y, sw, run, rng.range(0.4, 0.9));
        y += run + rng.range(4, 14);
      }
    }
  } else {
    // Window grid (offices / residential).
    const resi = variant === 3;
    const ww = resi ? rng.int(11, 14) : rng.int(8, 14);
    const wh = resi ? rng.int(12, 15) : rng.int(13, 20);
    const gx = resi ? rng.int(12, 16) : rng.int(6, 11);
    const gy = resi ? rng.int(18, 22) : rng.int(10, 16);
    const cols = Math.max(1, Math.floor((w - 24 + gx) / (ww + gx)));
    const x0 = (w - (cols * (ww + gx) - gx)) / 2;
    for (let y = roof + 22; y + wh < bottom; y += wh + gy) {
      const r = rng.next();
      const rowLit = r < 0.12 ? 0.9 : r < 0.3 ? 0.03 : lit;
      for (let c = 0; c < cols; c++) {
        const x = x0 + c * (ww + gx);
        if (rng.chance(rowLit)) {
          lightWindow(x, y, ww, wh, rng.range(0.4, 0.95));
        } else {
          g.globalAlpha = 0.55;
          g.fillStyle = unlit;
          g.fillRect(x, y, ww, wh);
        }
      }
      if (resi) {
        // Balcony rails: dark, so they never read as a ledge.
        g.globalAlpha = 0.8;
        g.fillStyle = mix(theme.building, "#000000", 0.35);
        g.fillRect(x0 - 3, y + wh + 3, cols * (ww + gx) - gx + 6, 3);
      }
    }
  }
  g.globalAlpha = 1;
}

function paintVerticalSign(
  g: CanvasRenderingContext2D,
  rng: Rng,
  b: Solid,
  w: number,
  roof: number,
  streetLocal: number,
  theme: Theme,
  sc: number,
): void {
  const chars = Array.from(FACADE_WORDS[(b.style >> 5) % FACADE_WORDS.length]);
  const cw = 34;
  const ch = 36;
  const sw = cw + 12;
  const sh = chars.length * ch + 16;
  const sx = rng.chance(0.5) ? 16 : w - 16 - sw;
  const sy = roof + rng.range(40, 110);
  if (sy + sh > streetLocal - 60) return;
  const color = [theme.primary, theme.secondary, theme.accent][(b.style >> 9) % 3];
  const hot = mix(color, "#ffffff", 0.55);

  g.fillStyle = "rgba(0,0,0,0.7)";
  g.fillRect(sx, sy, sw, sh);
  g.fillStyle = mix(theme.building, "#000000", 0.2);
  g.fillRect(sx + sw * 0.5 - 6, sy - 8, 3, 8);
  g.fillRect(sx + sw * 0.5 + 3, sy - 8, 3, 8);

  g.shadowColor = color;
  g.shadowBlur = 14 * sc;
  g.strokeStyle = color;
  g.lineWidth = 2.5;
  g.strokeRect(sx + 3, sy + 3, sw - 6, sh - 6);
  g.font = font(27, 900);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = color;
  for (let i = 0; i < chars.length; i++) g.fillText(chars[i], sx + sw / 2, sy + 8 + ch * (i + 0.5));
  g.shadowBlur = 0;
  g.fillStyle = hot;
  for (let i = 0; i < chars.length; i++) g.fillText(chars[i], sx + sw / 2, sy + 8 + ch * (i + 0.5));
  g.strokeStyle = hot;
  g.lineWidth = 1;
  g.strokeRect(sx + 3, sy + 3, sw - 6, sh - 6);
}

/** Small dark rooftop clutter: AC units, water tanks, antennas. */
function paintRoofClutter(g: CanvasRenderingContext2D, rng: Rng, w: number, roof: number, theme: Theme): void {
  const n = w < 200 ? rng.int(0, 2) : rng.int(1, 3);
  const fill = theme.decor;
  const rim = theme.edge;
  for (let i = 0; i < n; i++) {
    const kind = rng.int(0, 2);
    if (kind === 0) {
      const bw = rng.range(24, 40);
      const bh = rng.range(12, 20);
      const x = rng.range(10, Math.max(12, w - bw - 10));
      g.fillStyle = fill;
      g.fillRect(x, roof - bh, bw, bh);
      g.globalAlpha = 0.45;
      g.fillStyle = rim;
      g.fillRect(x, roof - bh, bw, 1.5);
      g.globalAlpha = 1;
    } else if (kind === 1) {
      const tw = rng.range(26, 38);
      const th = rng.range(26, 36);
      const legs = 12;
      const x = rng.range(10, Math.max(12, w - tw - 10));
      g.fillStyle = fill;
      g.fillRect(x + 3, roof - legs, 2.5, legs);
      g.fillRect(x + tw - 5.5, roof - legs, 2.5, legs);
      g.fillRect(x, roof - legs - th, tw, th);
      g.beginPath();
      g.ellipse(x + tw / 2, roof - legs - th, tw / 2, 5, 0, Math.PI, 0);
      g.fill();
      g.globalAlpha = 0.4;
      g.fillStyle = rim;
      g.fillRect(x, roof - legs - th * 0.55, tw, 1.5);
      g.globalAlpha = 1;
    } else {
      const ah = rng.range(45, DECOR_HEADROOM - 8);
      const x = rng.range(14, w - 14);
      g.strokeStyle = fill;
      g.lineWidth = 2.2;
      g.beginPath();
      g.moveTo(x, roof);
      g.lineTo(x, roof - ah);
      g.moveTo(x - 9, roof - ah * 0.7);
      g.lineTo(x + 9, roof - ah * 0.7);
      g.stroke();
      g.globalAlpha = 0.6;
      g.fillStyle = AVIATION;
      g.fillRect(x - 1.5, roof - ah - 1.5, 3, 3);
      g.globalAlpha = 1;
    }
  }
}

function paintSpire(g: CanvasRenderingContext2D, b: Solid, seed: number, roof: number, theme: Theme): void {
  const sp = spireOf(b, seed);
  const baseW = Math.min(34, b.w * 0.18);
  g.fillStyle = theme.decor;
  g.beginPath();
  g.moveTo(sp.x - baseW / 2, roof);
  g.lineTo(sp.x - 1.5, roof - sp.h);
  g.lineTo(sp.x + 1.5, roof - sp.h);
  g.lineTo(sp.x + baseW / 2, roof);
  g.closePath();
  g.fill();
  g.fillRect(sp.x - baseW * 0.8, roof - 14, baseW * 1.6, 14);
  g.strokeStyle = theme.decor;
  g.lineWidth = 2;
  g.beginPath();
  for (let i = 1; i <= 2; i++) {
    const y = roof - sp.h * (0.3 * i);
    const hw = (baseW / 2) * (1 - 0.3 * i) + 7;
    g.moveTo(sp.x - hw, y);
    g.lineTo(sp.x + hw, y);
  }
  g.stroke();
}
