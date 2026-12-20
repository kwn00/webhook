/**
 * Texture atlas painted with Canvas 2D.
 *
 *   const drone = rc.atlas.add(64, 30, (g, w, h) => { ...paint in a w x h box... }, 3);
 *   batch.sprite(drone, x, y, drone.w, drone.h);
 *
 * Each sprite is painted into a scratch canvas and copied straight into the
 * GPU texture (premultiplied alpha), with `padding` transparent pixels around
 * it so bilinear filtering and the first mip levels never bleed a neighbour
 * in. Nothing is kept on the CPU. The texture starts small and doubles its
 * height when full (existing regions are updated in place, so a Region may be
 * held across frames; it stays valid until `reset()`).
 *
 * The shared `rc.atlas` is reset by the renderer right before `setLevel`, so
 * layers add their sprites in `setLevel`. Everything in it batches without a
 * texture switch.
 */
import type { GLState } from "./context";
import { Texture } from "./texture";

/** A rectangle of a texture. u/v in 0..1 with v growing downward in the image; w/h are the draw size in the painter's units. */
export interface Region {
  tex: Texture;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  w: number;
  h: number;
}

/**
 * Skyline (bottom-left) rectangle packer. Pure logic, no GL.
 * Every rectangle is surrounded by `padding` free pixels on all sides.
 */
export class SkylinePacker {
  /** Top-left of the last successful `place` (already inset by the padding). */
  x = 0;
  y = 0;
  private nodeX: number[] = [0];
  private nodeY: number[] = [0];
  private nodeW: number[];

  constructor(
    readonly width: number,
    public height: number,
    readonly padding = 0,
  ) {
    this.nodeW = [width];
  }

  reset(): void {
    this.nodeX = [0];
    this.nodeY = [0];
    this.nodeW = [this.width];
  }

  /** More room at the bottom; existing placements stay where they are. */
  grow(height: number): void {
    if (height > this.height) this.height = height;
  }

  /** Reserve a w x h rectangle. Returns false (and reserves nothing) when it does not fit. */
  place(w: number, h: number): boolean {
    const pw = w + this.padding * 2;
    const ph = h + this.padding * 2;
    if (pw > this.width || ph > this.height) return false;
    let best = -1;
    let bestTop = Infinity;
    let bestW = Infinity;
    const n = this.nodeX.length;
    for (let i = 0; i < n; i++) {
      const x = this.nodeX[i];
      if (x + pw > this.width) break;
      let y = 0;
      let left = pw;
      for (let j = i; j < n && left > 0; j++) {
        if (this.nodeY[j] > y) y = this.nodeY[j];
        left -= this.nodeW[j];
      }
      if (y + ph > this.height) continue;
      if (y + ph < bestTop || (y + ph === bestTop && this.nodeW[i] < bestW)) {
        best = i;
        bestTop = y + ph;
        bestW = this.nodeW[i];
      }
    }
    if (best < 0) return false;
    const x = this.nodeX[best];
    this.x = x + this.padding;
    this.y = bestTop - ph + this.padding;
    // Raise the skyline over [x, x + pw): one new node, trimming what it covers.
    const end = x + pw;
    let k = best;
    while (k < this.nodeX.length && this.nodeX[k] + this.nodeW[k] <= end) k++;
    const removed = k - best;
    if (k < this.nodeX.length && this.nodeX[k] < end) {
      const cut = end - this.nodeX[k];
      this.nodeX[k] = end;
      this.nodeW[k] -= cut;
    }
    this.nodeX.splice(best, removed, x);
    this.nodeY.splice(best, removed, bestTop);
    this.nodeW.splice(best, removed, pw);
    // Merge neighbours at the same height so the skyline stays short.
    for (let i = this.nodeX.length - 2; i >= 0; i--) {
      if (this.nodeY[i] !== this.nodeY[i + 1]) continue;
      this.nodeW[i] += this.nodeW[i + 1];
      this.nodeX.splice(i + 1, 1);
      this.nodeY.splice(i + 1, 1);
      this.nodeW.splice(i + 1, 1);
    }
    return true;
  }
}

export interface AtlasOpts {
  /** Texture width in px; default 2048 (clamped to MAX_TEXTURE_SIZE). */
  width?: number;
  /** Starting height; default 512. */
  height?: number;
  /** The texture doubles its height up to this; default 4096. */
  maxHeight?: number;
  /** Transparent px around every sprite; default 2. */
  padding?: number;
  /** Trilinear minification (levels beyond log2(padding) + 1 are not generated, they would bleed). */
  mipmaps?: boolean;
}

export type Painter = (g: CanvasRenderingContext2D, w: number, h: number) => void;

export class Atlas {
  /** Fully white 2x2 px, for textured programs that sometimes need a flat fill. */
  white: Region;
  private tex: Texture;
  private readonly packer: SkylinePacker;
  private readonly maxHeight: number;
  private readonly mipmaps: boolean;
  private readonly maxLevel: number;
  private readonly regions: Region[] = [];
  private scratch: HTMLCanvasElement | null = null;
  private dirty = false;
  private warned = false;

  constructor(
    private readonly st: GLState,
    opts: AtlasOpts = {},
  ) {
    const cap = st.caps.maxTextureSize;
    const width = Math.min(cap, opts.width ?? 2048);
    const padding = opts.padding ?? 2;
    this.maxHeight = Math.min(cap, opts.maxHeight ?? 4096);
    this.mipmaps = opts.mipmaps === true;
    this.maxLevel = Math.max(0, Math.floor(Math.log2(Math.max(1, padding))) + 1);
    this.packer = new SkylinePacker(width, Math.min(this.maxHeight, opts.height ?? 512), padding);
    this.tex = this.allocate(this.packer.height);
    this.white = this.addWhite();
  }

  private allocate(height: number): Texture {
    return new Texture(this.st, this.packer.width, height, { mipmaps: this.mipmaps, maxLevel: this.maxLevel });
  }

  private addWhite(): Region {
    return this.add(2, 2, (g, w, h) => {
      g.fillStyle = "#ffffff";
      // Bleed into the padding so the edge texels stay white under filtering.
      g.fillRect(-2, -2, w + 4, h + 4);
    });
  }

  /** GPU bytes of the atlas texture. */
  /** Current texture height in px. Sprite v coordinates are relative to it, so it must not change under baked geometry. */
  get height(): number {
    return this.packer.height;
  }

  get bytes(): number {
    return this.tex.bytes;
  }

  /**
   * Paint a w x h sprite (painter units, origin top-left) at `scale` texels per
   * unit and return its region. When the atlas is full the white region comes
   * back and a warning is logged once; this never throws.
   */
  add(w: number, h: number, paint: Painter, scale = 1): Region {
    const pad = this.packer.padding;
    const pw = Math.max(1, Math.ceil(w * scale));
    const ph = Math.max(1, Math.ceil(h * scale));
    if (!this.reserve(pw, ph)) return this.white;
    const c = this.canvas(pw + pad * 2, ph + pad * 2);
    const g = c.getContext("2d");
    if (!g) return this.white;
    g.setTransform(scale, 0, 0, scale, pad, pad);
    g.save();
    paint(g, w, h);
    g.restore();
    return this.commit(c, pw, ph, w, h);
  }

  /** Copy a finished canvas/image in as is (one texel per source pixel). */
  addSource(source: HTMLCanvasElement | HTMLImageElement | ImageBitmap): Region {
    const pad = this.packer.padding;
    if (!this.reserve(source.width, source.height)) return this.white;
    const c = this.canvas(source.width + pad * 2, source.height + pad * 2);
    const g = c.getContext("2d");
    if (!g) return this.white;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(source, pad, pad);
    return this.commit(c, source.width, source.height, source.width, source.height);
  }

  private reserve(pw: number, ph: number): boolean {
    const p = this.packer;
    while (!p.place(pw, ph)) {
      if (p.height >= this.maxHeight || pw + p.padding * 2 > p.width) {
        if (!this.warned) {
          this.warned = true;
          console.warn(`[gl] atlas full (${p.width}x${p.height}): sprite ${pw}x${ph} dropped`);
        }
        return false;
      }
      this.growTo(Math.min(this.maxHeight, p.height * 2));
    }
    return true;
  }

  /** Scratch canvas of exactly w x h, cleared. */
  private canvas(w: number, h: number): HTMLCanvasElement {
    let c = this.scratch;
    if (!c) c = this.scratch = document.createElement("canvas");
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    } else {
      const g = c.getContext("2d");
      if (g) {
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, w, h);
      }
    }
    return c;
  }

  private commit(c: HTMLCanvasElement, pw: number, ph: number, w: number, h: number): Region {
    const p = this.packer;
    const pad = p.padding;
    this.tex.upload(c, p.x - pad, p.y - pad);
    this.dirty = true;
    const r: Region = {
      tex: this.tex,
      u0: p.x / p.width,
      v0: p.y / p.height,
      u1: (p.x + pw) / p.width,
      v1: (p.y + ph) / p.height,
      w,
      h,
    };
    this.regions.push(r);
    return r;
  }

  /** Double the texture height on the GPU and repoint the regions. */
  private growTo(height: number): void {
    const st = this.st;
    const gl = st.gl;
    // A sprite may be added mid-frame: draw what is queued with the old texture, and put the draw target back afterwards.
    st.flush();
    const old = this.tex;
    const next = this.allocate(height);
    const target = st.framebuffer;
    const targetW = st.viewportWidth;
    const targetH = st.viewportHeight;
    const fbo = gl.createFramebuffer();
    st.bindFramebuffer(fbo, old.width, old.height);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, old.handle, 0);
    st.bindForEdit(next.handle);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, old.width, old.height);
    st.bindFramebuffer(target, targetW, targetH);
    gl.deleteFramebuffer(fbo);
    const k = old.height / height;
    for (let i = 0; i < this.regions.length; i++) {
      const r = this.regions[i];
      r.tex = next;
      r.v0 *= k;
      r.v1 *= k;
    }
    old.dispose();
    this.tex = next;
    this.packer.grow(height);
    this.dirty = true;
  }

  /** Forget every sprite (Regions handed out before are dead). The white region is re-added. */
  reset(): void {
    // Quads already queued still point at the old sprites: draw them before the texels are reused.
    this.st.flush();
    this.packer.reset();
    this.regions.length = 0;
    this.warned = false;
    this.white = this.addWhite();
  }

  /** Finish pending work (mip chain). The renderer calls this once per frame before drawing. */
  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.tex.generateMipmaps();
  }

  dispose(): void {
    this.tex.dispose();
    this.regions.length = 0;
    if (this.scratch) {
      this.scratch.width = 0;
      this.scratch.height = 0;
      this.scratch = null;
    }
  }
}
