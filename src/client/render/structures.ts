/**
 * Floating hookable structures: billboards, signs, monorail bridges, crane
 * jibs. Their undersides are the main hook surfaces, so they are always the
 * brightest edge of the shape. Vertical gradients (bridge bodies, light cones)
 * are pre-rendered 1px strips stretched with drawImage (see canvas.ts).
 */
import type { Level, Solid } from "@/game/level";
import type { Quality } from "../types";
import { context2d, makeCanvas, quantizeScale, releaseCanvas, scaleStale, vstrip } from "./canvas";
import { BILLBOARD_WORDS, SIGN_WORDS, font } from "./text";
import { type Theme, mix, rgba } from "./theme";
import type { View } from "./view";

const PANEL_MIN_SCALE = 0.35;
const PANEL_MAX_SCALE = 2;
/** Light cone below a billboard ('high'). */
const CONE_H = 240;
const CONE_SPREAD = 50;
const CONE_INSET = 6;
const CRANE_LIGHT = "#ff2d4a";

/** Animated content modes of a panel. */
const MODE_MARQUEE = 0;
const MODE_STRIPES = 1;
const MODE_BLINK = 2;
const MODE_PULSE = 3;

interface Panel {
  index: number;
  mode: number;
  color: string;
  hot: string;
  /** Inner content size (world units). */
  iw: number;
  ih: number;
  pad: number;
  sprite: HTMLCanvasElement | null;
  scale: number;
  speed: number;
  phase: number;
  word: string;
  /** Light cone strip (shared per color). */
  cone: HTMLCanvasElement;
}

interface Crane {
  index: number;
  /** Mast (decor) from the tower roof up to the jib; NaN when no tower found. */
  mastX: number;
  mastTop: number;
  mastBottom: number;
}

export class Structures {
  private solids: Solid[] = [];
  private panels: Panel[] = [];
  private bridges: number[] = [];
  /** Bridge body gradient (top -> bottom), shared by all bridges. */
  private bridgeStrip: HTMLCanvasElement | null = null;
  private coneStrips: HTMLCanvasElement[] = [];
  /** A panel sprite was painted this frame. */
  private painted = false;
  private cranes: Crane[] = [];
  private theme: Theme | null = null;
  private glowHook: HTMLCanvasElement | null = null;
  private glowRed: HTMLCanvasElement | null = null;

  constructor(private readonly ctx: CanvasRenderingContext2D) {}

  setLevel(level: Level, theme: Theme, glowHook: HTMLCanvasElement, glowRed: HTMLCanvasElement): void {
    this.destroyPanels();
    this.theme = theme;
    this.glowHook = glowHook;
    this.glowRed = glowRed;
    this.solids = level.solids;
    this.bridges = [];
    this.cranes = [];
    const colors = [theme.secondary, theme.primary, theme.accent];
    this.coneStrips = colors.map((c) =>
      vstrip(64, [
        [0, rgba(c, 0.16)],
        [1, rgba(c, 0)],
      ]),
    );
    this.bridgeStrip = vstrip(64, [
      [0, theme.metal],
      [0.3, mix(theme.metal, theme.metalDark, 0.55)],
      [1, theme.metalDark],
    ]);
    level.solids.forEach((s, i) => {
      if (s.kind === "billboard" || s.kind === "sign") {
        const sign = s.kind === "sign";
        const pad = sign ? 5 : 7;
        const mode = sign ? (s.style & 1 ? MODE_BLINK : MODE_PULSE) : s.style % 4;
        const words = sign ? SIGN_WORDS : BILLBOARD_WORDS;
        const ci = (s.style >> 2) % 3;
        const color = colors[ci];
        this.panels.push({
          index: i,
          mode,
          color,
          hot: mix(color, "#ffffff", 0.55),
          iw: s.w - pad * 2,
          ih: s.h - pad * 2,
          pad,
          sprite: null,
          scale: 0,
          speed: 40 + (s.style % 5) * 12,
          phase: (s.style % 97) * 0.13,
          word: words[(s.style >> 4) % words.length],
          cone: this.coneStrips[ci],
        });
      } else if (s.kind === "bridge") {
        this.bridges.push(i);
      } else if (s.kind === "crane") {
        let mastX = NaN;
        let mastTop = 0;
        let mastBottom = 0;
        for (const o of level.solids) {
          if (o.kind === "tower" && Math.abs(o.x - (s.x + 60)) <= 2) {
            mastX = o.x + o.w / 2;
            mastTop = s.y + s.h;
            mastBottom = o.y;
            break;
          }
        }
        this.cranes.push({ index: i, mastX, mastTop, mastBottom });
      }
    });
  }

  /** Masts and cables: dim background lines drawn before buildings. */
  drawBack(v: View, quality: Quality): void {
    const theme = this.theme;
    if (!theme) return;
    const g = this.ctx;
    g.strokeStyle = theme.metalDark;
    g.lineWidth = v.px(1.6);
    g.globalAlpha = 0.9;
    g.beginPath();
    for (const c of this.cranes) {
      if (c.mastX !== c.mastX) continue;
      if (c.mastX < v.x0 - 60 || c.mastX > v.x1 + 60) continue;
      const hw = 13;
      const x0 = c.mastX - hw;
      const x1 = c.mastX + hw;
      g.moveTo(x0, c.mastBottom);
      g.lineTo(x0, c.mastTop);
      g.moveTo(x1, c.mastBottom);
      g.lineTo(x1, c.mastTop);
      let left = true;
      g.moveTo(x0, c.mastBottom);
      for (let y = c.mastBottom - 24; y > c.mastTop; y -= 24) {
        g.lineTo(left ? x1 : x0, y);
        left = !left;
      }
    }
    g.stroke();

    if (quality === "high") {
      // Billboards hang from cables that vanish into the dark above.
      g.strokeStyle = theme.edge;
      g.lineWidth = v.px(1.2);
      for (let seg = 0; seg < 3; seg++) {
        g.globalAlpha = 0.45 - seg * 0.15;
        g.beginPath();
        for (const p of this.panels) {
          const s = this.solids[p.index];
          if (s.kind !== "billboard" || !v.overlaps(s.x, s.y - 480, s.w, 480 + s.h, 20)) continue;
          const y0 = s.y - seg * 160;
          const y1 = y0 - 160;
          g.moveTo(s.x + s.w * 0.18, y0);
          g.lineTo(s.x + s.w * 0.18, y1);
          g.moveTo(s.x + s.w * 0.82, y0);
          g.lineTo(s.x + s.w * 0.82, y1);
        }
        g.stroke();
      }
    }
    g.globalAlpha = 1;
  }

  /** `prefetch`: may paint one off-screen panel sprite ahead of time this frame. */
  draw(v: View, t: number, quality: Quality, prefetch: boolean): void {
    const theme = this.theme;
    if (!theme) return;
    for (let i = 0; i < this.bridges.length; i++) {
      const s = this.solids[this.bridges[i]];
      if (v.overlaps(s.x, s.y, s.w, s.h, 40)) this.drawBridge(v, s, t, theme);
    }
    for (const c of this.cranes) {
      const s = this.solids[c.index];
      if (v.overlaps(s.x, s.y, s.w, s.h, 40)) this.drawCrane(v, s, t, theme);
    }
    this.painted = false;
    for (const p of this.panels) {
      const s = this.solids[p.index];
      if (v.overlaps(s.x - CONE_SPREAD, s.y, s.w + CONE_SPREAD * 2, s.h + (quality === "high" ? CONE_H : 0), 30)) this.drawPanel(v, s, p, t, quality, theme);
    }
    if (prefetch && !this.painted) this.prefetch(v);
  }

  /**
   * Paint the sprite of the next panel about to scroll into view (at most one
   * per frame, and only on frames that painted nothing else), so a panel rarely
   * paints (text with shadow blur: several ms on slow phones) on the frame it appears.
   */
  private prefetch(v: View): void {
    const need = v.density;
    const ahead = v.x1 + (v.x1 - v.x0) * 0.9;
    const vh = v.y1 - v.y0;
    for (const p of this.panels) {
      const s = this.solids[p.index];
      if (s.x + s.w < v.x0 || s.x > ahead || s.y > v.y1 + vh || s.y + s.h < v.y0 - vh) continue;
      if (!p.sprite || scaleStale(p.scale, need, PANEL_MIN_SCALE, PANEL_MAX_SCALE)) {
        this.paintPanel(p, need);
        return;
      }
    }
  }

  private drawPanel(v: View, s: Solid, p: Panel, t: number, quality: Quality, th: Theme): void {
    const g = this.ctx;
    const need = v.density;
    if (!p.sprite || scaleStale(p.scale, need, PANEL_MIN_SCALE, PANEL_MAX_SCALE)) this.paintPanel(p, need);
    const sprite = p.sprite as HTMLCanvasElement;
    const sign = s.kind === "sign";

    if (quality === "high") {
      // Faint light spilling below the panel: the gradient strip clipped to a trapezoid
      // (alpha-blended: at <= 0.16 over the dark city it reads the same as additive).
      const y = s.y + s.h;
      g.save();
      g.beginPath();
      g.moveTo(s.x + CONE_INSET, y);
      g.lineTo(s.x + s.w - CONE_INSET, y);
      g.lineTo(s.x + s.w + CONE_SPREAD, y + CONE_H);
      g.lineTo(s.x - CONE_SPREAD, y + CONE_H);
      g.closePath();
      g.clip();
      g.drawImage(p.cone, s.x - CONE_SPREAD, y, s.w + CONE_SPREAD * 2, CONE_H);
      g.restore();
    }

    // Panel body + animated content.
    g.fillStyle = "#05030b";
    g.fillRect(s.x, s.y, s.w, s.h);
    const ix = s.x + p.pad;
    const iy = s.y + p.pad;
    let alpha = 1;
    let src = 0;
    const spriteW = sprite.width / 2;
    if (p.mode === MODE_MARQUEE || p.mode === MODE_STRIPES) {
      src = ((t * p.speed + p.phase * 100) * p.scale) % spriteW;
    } else if (p.mode === MODE_BLINK) {
      alpha = (t * 1.3 + p.phase) % 1 < 0.72 ? 1 : 0.25;
    } else {
      alpha = 0.7 + 0.3 * Math.sin(t * 3.2 + p.phase);
    }
    if (sign && ((t * 7 + p.phase * 13) | 0) % 41 === 0) alpha *= 0.4;
    g.globalAlpha = alpha;
    g.drawImage(sprite, src, 0, spriteW, sprite.height, ix, iy, p.iw, p.ih);
    g.globalAlpha = 1;

    // Neon frame (bloom: wide faint + thin bright).
    g.globalCompositeOperation = "lighter";
    g.strokeStyle = p.color;
    g.globalAlpha = 0.25;
    g.lineWidth = v.px(7);
    g.strokeRect(s.x + 1.5, s.y + 1.5, s.w - 3, s.h - 3);
    g.globalAlpha = 0.95;
    g.lineWidth = v.px(1.8);
    g.strokeRect(s.x + 1.5, s.y + 1.5, s.w - 3, s.h - 3);
    this.drawUnderside(v, s.x, s.x + s.w, s.y + s.h, th);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
  }

  /** Bright hook rail along an underside, with small hanging ticks. */
  private drawUnderside(v: View, x0: number, x1: number, y: number, th: Theme): void {
    const g = this.ctx;
    g.beginPath();
    g.moveTo(x0, y);
    g.lineTo(x1, y);
    g.strokeStyle = th.primary;
    g.globalAlpha = 0.22;
    g.lineWidth = v.px(14);
    g.stroke();
    g.globalAlpha = 0.75;
    g.lineWidth = v.px(4.5);
    g.stroke();
    g.strokeStyle = th.primaryHot;
    g.globalAlpha = 1;
    g.lineWidth = v.px(2);
    g.stroke();
    const step = 26;
    const tick = v.px(4);
    g.beginPath();
    for (let x = x0 + step * 0.5; x < x1; x += step) {
      g.moveTo(x, y);
      g.lineTo(x, y + tick);
    }
    g.strokeStyle = th.primary;
    g.globalAlpha = 0.7;
    g.lineWidth = v.px(1.4);
    g.stroke();
    g.globalAlpha = 1;
  }

  private drawBridge(v: View, s: Solid, t: number, th: Theme): void {
    const g = this.ctx;
    const strip = this.bridgeStrip;
    if (strip) {
      // Only the visible stretch: the strip is uniform along x.
      const a = Math.max(s.x, v.x0 - 10);
      const b = Math.min(s.x + s.w, v.x1 + 10);
      if (b > a) g.drawImage(strip, a, s.y, b - a, s.h);
    }
    // Rail on top + joints.
    g.fillStyle = th.metal;
    g.globalAlpha = 0.9;
    g.fillRect(s.x, s.y - 3, s.w, 3);
    g.globalAlpha = 0.55;
    g.fillStyle = th.metalDark;
    const j0 = Math.max(s.x + 60, Math.floor(v.x0 / 60) * 60);
    const j1 = Math.min(s.x + s.w, v.x1 + 60);
    for (let x = j0; x < j1; x += 60) g.fillRect(x, s.y + 2, 2, s.h - 4);
    g.globalAlpha = 1;

    g.globalCompositeOperation = "lighter";
    this.drawUnderside(v, s.x, s.x + s.w, s.y + s.h, th);
    // Lamps under the track, chasing toward the finish.
    const glow = this.glowHook;
    if (glow) {
      const step = 110;
      const off = (t * 220) % step;
      const size = 46;
      for (let x = s.x + off; x < s.x + s.w; x += step) {
        if (x < v.x0 - 40 || x > v.x1 + 40) continue;
        g.globalAlpha = 0.85;
        g.drawImage(glow, x - size / 2, s.y + s.h - size / 2 + 2, size, size);
      }
      g.globalAlpha = 1;
    }
    g.globalCompositeOperation = "source-over";
  }

  private drawCrane(v: View, s: Solid, t: number, th: Theme): void {
    const g = this.ctx;
    const y0 = s.y;
    const y1 = s.y + s.h;
    // Counterweight block at the back end (inside the solid).
    g.fillStyle = th.metalDark;
    g.fillRect(s.x, y0, 62, s.h);
    g.fillStyle = "#e8b400";
    g.globalAlpha = 0.55;
    for (let x = s.x + 4; x < s.x + 58; x += 14) g.fillRect(x, y0 + 4, 6, s.h - 8);
    g.globalAlpha = 1;

    // Lattice jib.
    const a = Math.max(s.x + 62, v.x0 - 30);
    const b = Math.min(s.x + s.w, v.x1 + 30);
    if (b > a) {
      g.strokeStyle = th.metal;
      g.lineWidth = v.px(1.3);
      g.globalAlpha = 0.85;
      g.beginPath();
      g.moveTo(a, y0 + 1);
      g.lineTo(b, y0 + 1);
      const p = 22;
      let x = s.x + 62 + Math.max(0, Math.floor((a - s.x - 62) / p)) * p;
      let up = Math.round((x - s.x - 62) / p) % 2 === 0;
      g.moveTo(x, up ? y1 : y0);
      for (; x < b; x += p) {
        g.lineTo(x + p, up ? y0 : y1);
        up = !up;
      }
      g.stroke();
      g.globalAlpha = 1;
    }
    g.globalCompositeOperation = "lighter";
    this.drawUnderside(v, s.x, s.x + s.w, y1, th);
    // Blinking tip light.
    const glow = this.glowRed;
    if (glow && (t * 1.1 + s.style * 0.01) % 1 < 0.45) {
      const tx = s.x + s.w - 4;
      g.drawImage(glow, tx - 30, y0 - 30, 60, 60);
      g.fillStyle = CRANE_LIGHT;
      g.fillRect(tx - 3, y0 - 3, 6, 6);
    }
    g.globalCompositeOperation = "source-over";
  }

  private paintPanel(p: Panel, need: number): void {
    const theme = this.theme as Theme;
    const sc = quantizeScale(need, PANEL_MIN_SCALE, PANEL_MAX_SCALE);
    const w = Math.max(1, Math.ceil(p.iw * sc));
    const h = Math.max(1, Math.ceil(p.ih * sc));
    const c = p.sprite ?? makeCanvas(w * 2, h);
    c.width = w * 2;
    c.height = h;
    const g = context2d(c);
    g.setTransform(sc, 0, 0, sc, 0, 0);
    const s = this.solids[p.index];
    paintPanelContent(g, p, s.style, theme, sc);
    p.sprite = c;
    p.scale = sc;
    this.painted = true;
  }

  private destroyPanels(): void {
    for (const p of this.panels) releaseCanvas(p.sprite);
    this.panels = [];
    for (const c of this.coneStrips) releaseCanvas(c);
    this.coneStrips = [];
    releaseCanvas(this.bridgeStrip);
    this.bridgeStrip = null;
  }

  destroy(): void {
    this.destroyPanels();
    this.solids = [];
  }
}

/** Content strip: two identical copies side by side so it can scroll seamlessly. */
function paintPanelContent(g: CanvasRenderingContext2D, p: Panel, style: number, th: Theme, sc: number): void {
  const w = p.iw;
  const h = p.ih;
  const c1 = p.color;
  const c2 = [th.secondary, th.primary, th.accent][((style >> 2) + 1) % 3];
  for (let copy = 0; copy < 2; copy++) {
    const ox = copy * w;
    const bg = g.createLinearGradient(ox, 0, ox + w, 0);
    bg.addColorStop(0, mix(c1, "#000000", 0.72));
    bg.addColorStop(0.5, mix(c2, "#000000", 0.66));
    bg.addColorStop(1, mix(c1, "#000000", 0.72));
    g.fillStyle = bg;
    g.fillRect(ox, 0, w, h);

    if (p.mode === MODE_STRIPES) {
      g.fillStyle = rgba(c2, 0.4);
      const period = w / 4;
      for (let k = -1; k < 5; k++) {
        const x = ox + k * period;
        g.beginPath();
        g.moveTo(x, h);
        g.lineTo(x + period * 0.45, h);
        g.lineTo(x + period * 0.45 + h * 0.6, 0);
        g.lineTo(x + h * 0.6, 0);
        g.closePath();
        g.fill();
      }
    }

    const size = Math.min(h * (p.word.length <= 2 ? 0.8 : 0.62), (w / Math.max(2, p.word.length)) * 1.35);
    g.font = font(size, 900);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.shadowColor = c1;
    g.shadowBlur = 10 * sc;
    g.fillStyle = p.mode === MODE_STRIPES ? mix(c1, "#ffffff", 0.75) : c1;
    g.fillText(p.word, ox + w / 2, h * 0.54);
    g.shadowBlur = 0;
    g.fillStyle = mix(c1, "#ffffff", 0.7);
    g.fillText(p.word, ox + w / 2, h * 0.54);
  }
  // LED scanlines.
  g.fillStyle = "rgba(0,0,0,0.28)";
  for (let y = 0; y < h; y += 3) g.fillRect(0, y, w * 2, 1);
}
