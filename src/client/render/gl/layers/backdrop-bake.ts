/**
 * Skyline bake for the backdrop (see backdrop.ts): one horizontally tiling
 * RGBA8 strip per parallax plane, painted with Canvas 2D at `setLevel` from a
 * seed, so a day's city is the same on every load and after a context restore.
 *
 * The strip is data, not a picture. The plane shader turns it into colour:
 *
 *   R  silhouette coverage
 *   G  shade: 0 = the plane's body tone .. 1 = its rim tone (sky-lit lips,
 *      sun-side faces, crowns)
 *   B  window light
 *   A  which window colour the building under this column uses (0, 0.5, 1)
 *
 * The canvas stays opaque, so nothing is premultiplied: a body is painted
 * source-over with rgb(255, shade, 0) (it also clears the windows of whatever
 * it covers) and windows are added with "lighter" as rgb(0, 0, light). The
 * alpha channel is written per column afterwards.
 *
 * Besides the pixels the bake returns where things that move sit: mast and
 * crane lights, billboard panels for the holo-ads, flat roofs for
 * searchlights and steam.
 */
import { Rng } from "@/game/rng";

export interface PlaneSpec {
  /** Tile width in plane units. */
  tileW: number;
  /** Plane y of the strip's first row, and the height it covers. */
  bandTop: number;
  bandH: number;
  /** Texels per plane unit. */
  k: number;
  /** Roof heights: plane y of the tallest and the lowest roofs. */
  roofMin: number;
  roofMax: number;
  /** Building widths. */
  wMin: number;
  wMax: number;
  /** Window grid cell. */
  cellW: number;
  cellH: number;
  /** Share of windows that are lit. */
  lit: number;
  /** 0 far .. 2 near: how much rooftop detail (clutter, cranes, billboards) is worth painting. */
  detail: number;
}

export interface PlaneBake {
  width: number;
  height: number;
  pixels: Uint8Array;
  /** Mast / crane / crown lights, 4 floats each: x, y, phase 0..1, size. */
  lights: Float32Array;
  /** Billboard panels, 4 floats each: x, y, w, h. */
  ads: Float32Array;
  /** Flat roofs, 4 floats each: centre x, roof y, width, hash 0..1. */
  roofs: Float32Array;
}

const SHADE: string[] = [];
const LIGHT: string[] = [];
for (let i = 0; i < 256; i++) {
  SHADE.push(`rgb(255,${i},0)`);
  LIGHT.push(`rgb(0,0,${i})`);
}

function shade(s: number): string {
  return SHADE[s <= 0 ? 0 : s >= 1 ? 255 : (s * 255 + 0.5) | 0];
}

function light(b: number): string {
  return LIGHT[b <= 0 ? 0 : b >= 1 ? 255 : (b * 255 + 0.5) | 0];
}

const SLAB = 0;
const SETBACK = 1;
const SPIRE = 2;
const DOME = 3;
const STACK = 4;
const TWIN = 5;
const WEDGE = 6;
const PILL = 7;
const ZIG = 8;
const LOW = 9;
const KINDS = [SLAB, SETBACK, SPIRE, DOME, STACK, TWIN, WEDGE, PILL, ZIG, LOW];
/** Back row: the tall landmarks. Front row: bulk and low-rise. */
const W_BACK = [2, 3, 3, 1.2, 2, 1.6, 2, 1.4, 0.5, 0];
const W_FRONT = [4, 2, 0.8, 0.8, 2.4, 0.8, 1.4, 0.8, 0.9, 3];

interface Building {
  kind: number;
  x: number;
  w: number;
  top: number;
  seed: number;
  tint: number;
}

class Painter {
  readonly lights: number[] = [];
  readonly ads: number[] = [];
  readonly roofs: number[] = [];
  /** Only the first (unshifted) painting of a building records lights and roofs. */
  record = true;
  /** Painting the front row: only its roofs and billboards are free of anything in front, so only they are reported. */
  front = false;
  /** One texel in plane units. */
  private readonly q: number;
  private readonly base: number;

  constructor(
    private readonly g: CanvasRenderingContext2D,
    private readonly s: PlaneSpec,
  ) {
    this.q = 1 / s.k;
    this.base = s.bandTop + s.bandH;
  }

  private snap(v: number): number {
    return Math.round(v * this.s.k) / this.s.k;
  }

  /** A block down to `y + h`: graded face, lit sun-side edge, shadow side, sky-lit roof lip. */
  body(x: number, y: number, w: number, h: number, sh: number): void {
    const g = this.g;
    const q = this.q;
    x = this.snap(x);
    y = this.snap(y);
    w = Math.max(q, this.snap(w));
    h = Math.max(q, this.snap(h));
    const grad = g.createLinearGradient(0, y, 0, y + Math.min(h, 380));
    grad.addColorStop(0, shade(sh + 0.1));
    grad.addColorStop(1, shade(sh - 0.06));
    g.fillStyle = grad;
    g.fillRect(x, y, w, h);
    if (w > q * 5) {
      const rw = Math.max(q, this.snap(Math.min(3.2, w * 0.06)));
      g.fillStyle = shade(sh + 0.32);
      g.fillRect(x + w - rw, y, rw, h);
      g.fillStyle = shade(sh - 0.1);
      g.fillRect(x, y, q, h);
    }
    g.fillStyle = shade(sh + 0.5);
    g.fillRect(x, y, w, q);
  }

  /** A flat block to the bottom of the strip. */
  shaft(x: number, y: number, w: number, sh: number): void {
    this.body(x, y, w, this.base - y, sh);
  }

  /** Thin vertical mast with optional cross bars; returns nothing, records a light at the tip. */
  needle(x: number, yTop: number, yBase: number, r: Rng, lit = true): void {
    const g = this.g;
    const q = this.q;
    const w = Math.max(q * 1.6, 1.5);
    const sx = this.snap(x - w / 2);
    g.fillStyle = shade(0.34);
    g.fillRect(sx, this.snap(yTop), this.snap(w), yBase - yTop);
    const h = yBase - yTop;
    if (h > 26 && this.s.detail > 0) {
      for (let i = 0; i < 2; i++) {
        const bw = (i === 0 ? 4 : 7) + r.range(0, 3);
        g.fillRect(this.snap(x - bw / 2), this.snap(yTop + h * (i === 0 ? 0.3 : 0.62)), this.snap(bw), q);
      }
    }
    if (lit) this.light(x, yTop, 1);
  }

  light(x: number, y: number, size: number): void {
    if (!this.record) return;
    const w = this.s.tileW;
    const ph = x * 0.1731 + y * 0.0917;
    this.lights.push(((x % w) + w) % w, y, ph - Math.floor(ph), size);
  }

  /** Window grid inside a face. */
  windows(x: number, y: number, w: number, h: number, r: Rng, forceStyle = -1): void {
    const g = this.g;
    const s = this.s;
    const cw = s.cellW * r.range(0.85, 1.3);
    const ch = s.cellH * r.range(0.85, 1.35);
    const my = ch * 0.7;
    const maxY = this.base - 18;
    const cols = Math.floor((w - cw * 0.5) / cw);
    const rows = Math.floor((Math.min(y + h, maxY) - y - my) / ch);
    const style = forceStyle >= 0 ? forceStyle : r.next();
    const p = s.lit * r.range(0.45, 1.5);
    if (cols < 1 || rows < 1) return;
    const ox = x + (w - cols * cw) / 2 + cw * 0.22;
    const oy = y + my;
    const ww = Math.max(this.q, this.snap(cw * r.range(0.42, 0.6)));
    const wh = Math.max(this.q, this.snap(ch * r.range(0.36, 0.56)));
    g.globalCompositeOperation = "lighter";
    if (style < 0.16) {
      // Ribbon floors: whole storeys glow dimly.
      for (let j = 0; j < rows; j++) {
        if (r.next() > p * 1.3) continue;
        g.fillStyle = light(r.range(0.16, 0.42));
        g.fillRect(this.snap(ox), this.snap(oy + j * ch), this.snap(cols * cw - cw * 0.44), Math.max(this.q, wh * 0.7));
      }
    } else if (style < 0.27) {
      // Light slots: vertical strips of curtain wall.
      for (let i = 0; i < cols; i++) {
        if (r.next() > p * 1.1) continue;
        const len = rows * ch * r.range(0.3, 1);
        g.fillStyle = light(r.range(0.2, 0.5));
        g.fillRect(this.snap(ox + i * cw), this.snap(oy + r.range(0, rows * ch - len)), Math.max(this.q, ww * 0.55), len);
      }
    } else {
      // Rooms: floors are busy or asleep in runs, a few windows burn bright.
      for (let j = 0; j < rows; j++) {
        const rowP = p * (r.chance(0.22) ? 0.12 : r.range(0.55, 1.6));
        const wy = this.snap(oy + j * ch);
        for (let i = 0; i < cols; i++) {
          if (r.next() > rowP) continue;
          const b = r.next();
          g.fillStyle = light(0.28 + 0.72 * b * b);
          g.fillRect(this.snap(ox + i * cw), wy, ww, wh);
        }
      }
    }
    g.globalCompositeOperation = "source-over";
  }

  /** Boxes, tanks, masts, a billboard or a crane on a flat roof. */
  clutter(x: number, top: number, w: number, sh: number, r: Rng): void {
    const g = this.g;
    const d = this.s.detail;
    const q = this.q;
    const spot = r.next();
    if (this.record && this.front && w >= 46) this.roofs.push(x + w / 2, top, w, spot);
    if (d <= 0 && !r.chance(0.35)) return;
    const n = r.int(0, 1 + d);
    for (let i = 0; i < n; i++) {
      const bw = r.range(7, Math.max(9, w * 0.32));
      const bh = r.range(4, 9 + 4 * d);
      const bx = x + r.range(2, Math.max(3, w - bw - 2));
      g.fillStyle = shade(sh - 0.02);
      g.fillRect(this.snap(bx), this.snap(top - bh), this.snap(bw), bh);
      g.fillStyle = shade(sh + 0.42);
      g.fillRect(this.snap(bx), this.snap(top - bh), this.snap(bw), q);
    }
    if (d >= 1 && w > 50 && r.chance(0.16 * d)) {
      // Water tank on legs.
      const tx = x + r.range(6, w - 22);
      const tw = r.range(11, 16);
      const th = r.range(9, 13);
      g.fillStyle = shade(sh + 0.02);
      g.fillRect(this.snap(tx + 1), top - 5, q * 1.6, 5);
      g.fillRect(this.snap(tx + tw - 3), top - 5, q * 1.6, 5);
      g.fillRect(this.snap(tx), this.snap(top - 5 - th), this.snap(tw), th);
      g.beginPath();
      g.ellipse(tx + tw / 2, top - 5 - th, tw / 2, 3.2, 0, Math.PI, Math.PI * 2);
      g.fill();
    }
    if (r.chance(0.3 + 0.12 * d)) {
      const nn = r.int(1, 1 + d);
      const ax = x + r.range(w * 0.12, w * 0.88);
      for (let i = 0; i < nn; i++) this.needle(ax + i * r.range(3, 7), top - r.range(16, 44 + 22 * d) * (i === 0 ? 1 : 0.6), top, r, i === 0 && r.chance(0.7));
    }
    if (d >= 1 && w > 44 && r.chance(0.1 + 0.07 * d)) this.billboard(x, top, w, sh, r);
    else if (d >= 1 && w > 60 && r.chance(0.05 + 0.035 * d)) this.crane(x + r.range(w * 0.25, w * 0.75), top, r);
  }

  /** Rooftop billboard: a dark frame on legs; the panel is where a holo-ad plays. */
  billboard(x: number, top: number, w: number, sh: number, r: Rng): void {
    const g = this.g;
    const q = this.q;
    const tall = r.chance(0.35);
    const pw = this.snap(tall ? r.range(18, 26) : r.range(34, Math.min(w * 0.85, 74)));
    const ph = this.snap(tall ? r.range(40, 64) : r.range(16, 28));
    const px = this.snap(x + r.range(3, Math.max(4, w - pw - 3)));
    const legs = r.range(5, 11);
    const py = this.snap(top - legs - ph);
    g.fillStyle = shade(sh);
    g.fillRect(this.snap(px + pw * 0.2), py + ph, q * 1.6, legs);
    g.fillRect(this.snap(px + pw * 0.8), py + ph, q * 1.6, legs);
    g.fillStyle = shade(sh - 0.04);
    g.fillRect(px - q, py - q, pw + 2 * q, ph + 2 * q);
    g.fillStyle = shade(sh + 0.45);
    g.fillRect(px - q, py - q, pw + 2 * q, q);
    if (this.record && this.front) this.ads.push(px, py, pw, ph);
  }

  /** Tower crane: mast, jib, counter-jib, tie cables, hook line; lights at the apex and the jib tip. */
  crane(x: number, top: number, r: Rng): void {
    const g = this.g;
    const q = this.q;
    const lw = Math.max(q * 1.6, 1.6);
    const mastH = r.range(46, 92);
    const jib = r.range(70, 140);
    const dir = r.chance(0.5) ? -1 : 1;
    const counter = jib * r.range(0.25, 0.36);
    const yj = top - mastH;
    const apex = yj - r.range(10, 16);
    g.fillStyle = shade(0.3);
    g.fillRect(this.snap(x - lw), this.snap(apex), this.snap(lw * 2), top - apex);
    const x0 = Math.min(x - dir * counter, x + dir * jib);
    g.fillRect(this.snap(x0), this.snap(yj), this.snap(jib + counter), lw);
    g.fillRect(this.snap(x - dir * counter - (dir > 0 ? 0 : 9)), this.snap(yj + lw), 9, 6);
    g.fillRect(this.snap(x - 3), this.snap(yj - 6), 6, 6);
    g.strokeStyle = shade(0.3);
    g.lineWidth = Math.max(q * 1.3, 1.2);
    g.beginPath();
    g.moveTo(x, apex);
    g.lineTo(x + dir * jib * 0.86, yj);
    g.moveTo(x, apex);
    g.lineTo(x - dir * counter * 0.9, yj);
    const hx = x + dir * jib * r.range(0.45, 0.9);
    g.moveTo(hx, yj);
    g.lineTo(hx, yj + r.range(14, 40));
    g.stroke();
    this.light(x, apex, 1);
    this.light(x + dir * jib, yj, 0.8);
  }

  paint(b: Building): void {
    const g = this.g;
    const s = this.s;
    const q = this.q;
    const r = new Rng(b.seed);
    const x = b.x;
    const w = b.w;
    const top = b.top;
    const sh = r.range(0.1, 0.34);
    const cx = x + w / 2;
    switch (b.kind) {
      case SLAB: {
        this.shaft(x, top, w, sh);
        this.windows(x, top, w, this.base - top, r);
        this.clutter(x, top, w, sh, r);
        break;
      }
      case SETBACK: {
        const n = r.int(2, 4);
        const crown = r.range(46, 150);
        const align = r.pick([0, 0.5, 0.5, 1]);
        this.shaft(x, top + crown, w, sh);
        this.windows(x, top + crown, w, this.base - top - crown, r);
        const th = crown / (n - 1);
        const tw0 = w * (0.3 + 0.62 / n);
        for (let i = n - 2; i >= 0; i--) {
          const tw = w * (0.3 + (0.62 * (i + 1)) / n);
          const tx = x + (w - tw) * align;
          this.body(tx, top + th * i, tw, th + q, sh + 0.03 * (n - i));
          if (th > s.cellH * 2.2) this.windows(tx, top + th * i, tw, th, r);
        }
        if (r.chance(0.6)) this.needle(x + (w - tw0) * align + tw0 / 2, top - r.range(22, 80), top, r);
        break;
      }
      case SPIRE: {
        const ch = Math.min(w * r.range(0.5, 1.2), 150);
        const tw = w * r.range(0.1, 0.34);
        this.shaft(x, top + ch, w, sh);
        this.windows(x, top + ch, w, this.base - top - ch, r);
        g.fillStyle = shade(sh + 0.08);
        g.beginPath();
        g.moveTo(x, top + ch + q);
        g.lineTo(cx - tw / 2, top);
        g.lineTo(cx + tw / 2, top);
        g.lineTo(x + w, top + ch + q);
        g.closePath();
        g.fill();
        g.strokeStyle = shade(sh + 0.4);
        g.lineWidth = Math.max(q * 1.2, 1.2);
        g.beginPath();
        g.moveTo(cx + tw / 2 - q * 0.6, top + q);
        g.lineTo(x + w - q * 0.6, top + ch);
        g.stroke();
        this.needle(cx, top - r.range(30, 96), top, r);
        break;
      }
      case DOME: {
        const dh = w * r.range(0.26, 0.5);
        const rx = w * r.range(0.4, 0.5);
        this.shaft(x, top + dh, w, sh);
        this.windows(x, top + dh, w, this.base - top - dh, r);
        g.fillStyle = shade(sh + 0.06);
        g.beginPath();
        g.ellipse(cx, top + dh + q, rx, dh, 0, Math.PI, Math.PI * 2);
        g.fill();
        g.strokeStyle = shade(sh + 0.42);
        g.lineWidth = Math.max(q * 1.3, 1.3);
        g.beginPath();
        g.ellipse(cx, top + dh + q, rx - q * 0.7, dh - q * 0.7, 0, Math.PI * 1.5, Math.PI * 1.97);
        g.stroke();
        g.fillStyle = shade(sh + 0.1);
        g.fillRect(this.snap(cx - 3), this.snap(top - 6), 6, 8);
        this.needle(cx, top - 6 - r.range(14, 44), top - 6, r);
        break;
      }
      case STACK: {
        const n = r.int(3, 5);
        let y = top;
        for (let i = 0; i < n; i++) {
          const bh = i === n - 1 ? this.base - y : r.range(48, 124);
          const off = (i % 2 === 0 ? -1 : 1) * w * r.range(0.03, 0.13);
          const bw = w * r.range(0.86, 1.04);
          const bx = cx - bw / 2 + off;
          this.body(bx, y, bw, bh, sh + r.range(-0.04, 0.05));
          this.windows(bx, y, bw, bh - 5, r);
          if (i === 0) this.clutter(bx, y, bw, sh, r);
          y += bh;
          if (y >= this.base) break;
        }
        break;
      }
      case TWIN: {
        const wl = w * r.range(0.3, 0.4);
        const wr = w * r.range(0.3, 0.4);
        const topR = top + r.range(-30, 70);
        this.shaft(x, top, wl, sh);
        this.windows(x, top, wl, this.base - top, r);
        this.shaft(x + w - wr, topR, wr, sh + 0.03);
        this.windows(x + w - wr, topR, wr, this.base - topR, r);
        const nb = r.int(1, 2);
        let by = Math.max(top, topR) + r.range(26, 90);
        for (let i = 0; i < nb; i++) {
          const bh = this.snap(r.range(6, 10));
          g.fillStyle = shade(sh + 0.08);
          g.fillRect(this.snap(x + wl) - q, this.snap(by), this.snap(w - wl - wr) + 2 * q, bh);
          g.fillStyle = shade(sh + 0.5);
          g.fillRect(this.snap(x + wl) - q, this.snap(by), this.snap(w - wl - wr) + 2 * q, q);
          g.globalCompositeOperation = "lighter";
          g.fillStyle = light(0.5);
          g.fillRect(this.snap(x + wl + 2), this.snap(by + bh * 0.45), this.snap(w - wl - wr - 4), Math.max(q, 1.6));
          g.globalCompositeOperation = "source-over";
          by += r.range(60, 130);
        }
        if (r.chance(0.6)) this.needle(x + wl / 2, top - r.range(20, 60), top, r);
        if (r.chance(0.4)) this.needle(x + w - wr / 2, topR - r.range(16, 50), topR, r);
        break;
      }
      case WEDGE: {
        const slant = Math.min(w * r.range(0.25, 0.7), 110);
        const left = r.chance(0.5);
        this.shaft(x, top + slant, w, sh);
        this.windows(x, top + slant, w, this.base - top - slant, r);
        g.fillStyle = shade(sh + 0.07);
        g.beginPath();
        g.moveTo(x, top + slant + q);
        g.lineTo(left ? x : x + w, top);
        g.lineTo(left ? x + w * 0.12 : x + w * 0.88, top);
        g.lineTo(x + w, top + slant + q);
        g.closePath();
        g.fill();
        if (left) {
          g.strokeStyle = shade(sh + 0.42);
          g.lineWidth = Math.max(q * 1.2, 1.2);
          g.beginPath();
          g.moveTo(x + w * 0.12, top + q * 0.6);
          g.lineTo(x + w - q * 0.6, top + slant);
          g.stroke();
        } else {
          g.fillStyle = shade(sh + 0.34);
          g.fillRect(this.snap(x + w - Math.max(q, 2.4)), this.snap(top), Math.max(q, 2.4), slant + q);
        }
        if (r.chance(0.5)) this.needle(left ? x + w * 0.06 : x + w * 0.94, top - r.range(18, 60), top, r);
        break;
      }
      case PILL: {
        const rad = w / 2;
        const ry = rad * r.range(0.55, 1);
        this.shaft(x, top + ry, w, sh);
        this.windows(x, top + ry, w, this.base - top - ry, r, 0.1);
        g.fillStyle = shade(sh + 0.06);
        g.beginPath();
        g.ellipse(cx, top + ry + q, rad, ry, 0, Math.PI, Math.PI * 2);
        g.fill();
        g.strokeStyle = shade(sh + 0.42);
        g.lineWidth = Math.max(q * 1.3, 1.3);
        g.beginPath();
        g.ellipse(cx, top + ry + q, rad - q * 0.7, ry - q * 0.7, 0, Math.PI * 1.5, Math.PI * 1.97);
        g.stroke();
        const step = r.range(34, 70);
        g.fillStyle = shade(sh - 0.08);
        for (let y = top + ry + step; y < this.base; y += step) g.fillRect(this.snap(x), this.snap(y), this.snap(w), q);
        if (r.chance(0.5)) this.needle(cx, top - r.range(20, 60), top, r);
        break;
      }
      case ZIG: {
        const n = r.int(4, 7);
        const stepH = r.range(14, 30);
        const inset = (w * 0.38) / n;
        this.shaft(x, top + stepH * (n - 1), w, sh);
        // Steps from the widest up to the narrowest (j counts from the top).
        for (let j = n - 2; j >= 0; j--) {
          const in2 = inset * (n - 1 - j);
          this.body(x + in2, top + stepH * j, w - in2 * 2, stepH + q, sh + 0.02 * (n - 1 - j));
        }
        this.windows(x, top + stepH * (n - 1), w, this.base - top - stepH * (n - 1), r, 0.1);
        if (r.chance(0.7)) this.needle(cx, top - r.range(24, 70), top, r);
        break;
      }
      default: {
        this.shaft(x, top, w, sh);
        this.windows(x, top, w, this.base - top, r);
        this.clutter(x, top, w, sh, r);
      }
    }
  }
}

function layoutRow(rng: Rng, s: PlaneSpec, back: boolean): Building[] {
  const out: Building[] = [];
  const span = s.roofMax - s.roofMin;
  const phase = rng.next();
  const waves = rng.int(1, 2);
  let x = rng.range(0, 30);
  while (x < s.tileW - s.wMin * 0.4) {
    const kind = rng.weighted(KINDS, back ? W_BACK : W_FRONT);
    let w = rng.range(s.wMin, s.wMax);
    if (kind === ZIG) w *= 1.5;
    else if (kind === TWIN) w *= 1.35;
    else if (kind === LOW) w *= 1.15;
    else if (back) w *= 0.82;
    // Downtown clusters and low valleys: a periodic swell (so the tile wraps) plus per-building chance.
    const swell = 0.5 + 0.5 * Math.sin(Math.PI * 2 * ((x / s.tileW) * waves + phase));
    const hf = 0.5 * rng.next() + 0.5 * swell;
    let top: number;
    if (back) top = s.roofMin + span * 0.55 * (1 - Math.pow(hf, 0.8));
    else if (kind === LOW) top = s.roofMax + span * rng.range(-0.08, 0.1);
    else top = s.roofMin + span * (0.42 + 0.58 * (1 - hf));
    out.push({ kind, x, w, top, seed: rng.nextU32(), tint: rng.weighted([0, 128, 255], [5, 3, 2]) });
    x += w + (rng.chance(back ? 0.6 : 0.22) ? rng.range(8, s.wMax * (back ? 1.3 : 0.5)) : rng.range(0, 3));
  }
  return out;
}

/** Paint one plane's strip. `seed` decides everything. Returns null where no 2D canvas is available. */
export function bakePlane(s: PlaneSpec, seed: number): PlaneBake | null {
  if (typeof document === "undefined") return null;
  const width = Math.max(8, Math.round(s.tileW * s.k));
  const height = Math.max(8, Math.round(s.bandH * s.k));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) return null;
  g.fillStyle = "#000";
  g.fillRect(0, 0, width, height);

  const rng = new Rng(seed);
  const back = layoutRow(rng, s, true);
  const front = layoutRow(rng, s, false);
  const painter = new Painter(g, s);
  const tint = new Uint8Array(width);
  const base = s.bandTop + s.bandH;
  const rows = [back, front];
  for (let pass = 0; pass < 2; pass++) {
    const list = rows[pass];
    for (let shift = 0; shift >= -1; shift--) {
      g.setTransform(s.k, 0, 0, s.k, shift * s.tileW * s.k, -s.bandTop * s.k);
      painter.record = shift === 0;
      painter.front = pass === 1;
      for (const b of list) {
        // Cranes and stacked blocks reach past the footprint: repaint anything near the right edge on the left.
        if (shift < 0 && b.x + b.w * 1.3 + 160 < s.tileW) continue;
        painter.paint(b);
      }
    }
    for (const b of list) {
      const c0 = Math.floor(b.x * s.k);
      const c1 = Math.ceil((b.x + b.w) * s.k);
      for (let c = c0; c < c1; c++) tint[((c % width) + width) % width] = b.tint;
    }
  }
  // A solid podium so the strip's last rows are fully covered (the shader extends them downwards).
  g.setTransform(s.k, 0, 0, s.k, 0, -s.bandTop * s.k);
  g.fillStyle = shade(0.1);
  g.fillRect(0, base - 10, s.tileW, 10);
  g.setTransform(1, 0, 0, 1, 0, 0);

  const img = g.getImageData(0, 0, width, height);
  const px = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.length);
  for (let y = 0; y < height; y++) {
    let i = y * width * 4 + 3;
    for (let x = 0; x < width; x++, i += 4) px[i] = tint[x];
  }
  // Free the backing store now instead of waiting for the collector.
  canvas.width = 1;
  canvas.height = 1;
  return {
    width,
    height,
    pixels: px,
    lights: new Float32Array(painter.lights),
    ads: new Float32Array(painter.ads),
    roofs: new Float32Array(painter.roofs),
  };
}
