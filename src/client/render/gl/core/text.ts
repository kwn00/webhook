/**
 * Text sprites: strings rasterized with Canvas 2D (any script the browser can
 * shape, so Korean works) into a small atlas of their own and cached.
 *
 *   const TAG = textStyle(11, 700);                 // module constant: styles are compared by identity
 *   const r = f.text.get(ghost.name, TAG);          // no allocation on a cache hit
 *   f.batch.stamp(r, x, y, 0.5, 1, 1, color, 0.9);  // r.w / r.h are CSS px
 *
 * Glyphs are white (tint them with the sprite colour) and rasterized at the
 * current device pixel ratio, so they are crisp when drawn 1:1 in the OVERLAY
 * pass. The cache is bounded: when it holds `maxEntries` strings or its atlas
 * is full, everything not used in the last two frames is dropped and the rest
 * is repacked (least-recently-used strings go first). Call `get` every frame
 * you draw a string rather than holding the Region.
 */
import { FONT_STACK } from "../../text";
import { Atlas, type Region } from "./atlas";
import type { GLState } from "./context";

export interface TextStyle {
  /** Font size in CSS px. */
  readonly size: number;
  readonly weight: number;
  readonly family: string;
}

export function textStyle(size: number, weight = 700, family: string = FONT_STACK): TextStyle {
  return { size, weight, family };
}

interface Entry {
  text: string;
  style: TextStyle;
  region: Region;
  /** Frame number of the last `get`. */
  used: number;
}

const KEEP_FRAMES = 2;

export class TextCache {
  private readonly atlas: Atlas;
  private readonly byStyle = new Map<TextStyle, Map<string, Entry>>();
  private count = 0;
  private scale = 1;
  private frame = 0;
  private measurer: CanvasRenderingContext2D | null = null;
  private blankRegion: Region | null = null;

  constructor(
    st: GLState,
    private readonly maxEntries = 160,
  ) {
    this.atlas = new Atlas(st, { width: 1024, height: 256, maxHeight: 1024, padding: 1 });
    if (typeof document !== "undefined" && document.fonts) document.fonts.addEventListener("loadingdone", this.onFonts);
  }

  /** A web font arrived: strings rasterized with the fallback font are stale. */
  private readonly onFonts = (): void => {
    this.clear();
  };

  /** Device px per CSS px to rasterize at (quantized to halves, 1..3). Changing it drops the cache. */
  setScale(dpr: number): void {
    const s = Math.max(1, Math.min(3, Math.ceil(dpr * 2 - 1e-3) / 2));
    if (s === this.scale) return;
    this.scale = s;
    this.clear();
  }

  beginFrame(): void {
    this.frame++;
    this.atlas.flush();
  }

  get bytes(): number {
    return this.atlas.bytes;
  }

  /** The sprite for `text` in `style`; rasterized on first use. Size in CSS px: `region.w` x `region.h`. */
  get(text: string, style: TextStyle): Region {
    let map = this.byStyle.get(style);
    if (!map) {
      map = new Map();
      this.byStyle.set(style, map);
    }
    let e = map.get(text);
    if (e) {
      e.used = this.frame;
      return e.region;
    }
    if (this.count >= this.maxEntries) this.evict();
    let region = this.rasterize(text, style);
    if (region === this.atlas.white) {
      this.evict();
      region = this.rasterize(text, style);
    }
    if (region === this.atlas.white) return this.blank();
    e = { text, style, region, used: this.frame };
    // `evict` may have dropped this style's (then empty) map.
    map = this.byStyle.get(style);
    if (!map) {
      map = new Map();
      this.byStyle.set(style, map);
    }
    map.set(text, e);
    this.count++;
    return region;
  }

  /** Zero-sized stand-in when a string cannot be cached (more live strings than the atlas holds): draws nothing. */
  private blank(): Region {
    if (!this.blankRegion) {
      const w = this.atlas.white;
      this.blankRegion = { tex: w.tex, u0: w.u0, v0: w.v0, u1: w.u1, v1: w.v1, w: 0, h: 0 };
    }
    return this.blankRegion;
  }

  private rasterize(text: string, style: TextStyle): Region {
    const font = `${style.weight} ${style.size}px ${style.family}`;
    let m = this.measurer;
    if (!m) m = this.measurer = document.createElement("canvas").getContext("2d");
    if (!m) return this.atlas.white;
    m.font = font;
    const w = Math.ceil(m.measureText(text).width) + 2;
    const h = Math.ceil(style.size * 1.4);
    return this.atlas.add(
      w,
      h,
      (g) => {
        g.font = font;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillStyle = "#ffffff";
        g.fillText(text, w / 2, h / 2 + style.size * 0.04);
      },
      this.scale,
    );
  }

  /** Drop everything not used in the last KEEP_FRAMES frames and repack the survivors. */
  private evict(): void {
    const keep: Entry[] = [];
    const limit = this.frame - KEEP_FRAMES;
    for (const map of this.byStyle.values()) {
      for (const e of map.values()) {
        if (e.used >= limit) keep.push(e);
      }
    }
    this.byStyle.clear();
    this.atlas.reset();
    this.blankRegion = null;
    this.count = 0;
    // Freshest first, so if even the survivors do not fit, the most recent ones win the space.
    keep.sort((a, b) => b.used - a.used);
    const room = Math.max(1, this.maxEntries >> 1);
    for (let i = 0; i < keep.length && i < room; i++) {
      const e = keep[i];
      const region = this.rasterize(e.text, e.style);
      if (region === this.atlas.white) break;
      e.region = region;
      let map = this.byStyle.get(e.style);
      if (!map) {
        map = new Map();
        this.byStyle.set(e.style, map);
      }
      map.set(e.text, e);
      this.count++;
    }
  }

  clear(): void {
    this.byStyle.clear();
    this.atlas.reset();
    this.blankRegion = null;
    this.count = 0;
  }

  dispose(): void {
    if (typeof document !== "undefined" && document.fonts) document.fonts.removeEventListener("loadingdone", this.onFonts);
    this.byStyle.clear();
    this.atlas.dispose();
  }
}
