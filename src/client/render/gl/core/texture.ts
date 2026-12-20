/**
 * Textures and render targets. Storage is immutable (`texStorage2D`): to
 * change the size create a new Texture (RenderTarget.resize does that).
 * Canvas sources are uploaded premultiplied (GLState sets the unpack flag
 * once), matching the renderer's premultiplied-alpha blending.
 */
import type { GLState } from "./context";

export type TexFormat = "rgba8" | "rgba16f" | "r8";
export type TexWrap = "clamp" | "repeat" | "mirror";

export interface TextureOpts {
  format?: TexFormat;
  /** Default "linear". */
  filter?: "linear" | "nearest";
  /** Allocate a full mip chain and use trilinear minification; call `generateMipmaps()` after uploads. */
  mipmaps?: boolean;
  /** Clamp the mip chain (atlases: padding only protects the first few levels). */
  maxLevel?: number;
  /** Default "clamp". */
  wrap?: TexWrap;
}

/** Canvas, image, bitmap or video with a pixel size. */
export type TexSource = TexImageSource & { width: number; height: number };

function bytesPerPixel(f: TexFormat): number {
  return f === "rgba16f" ? 8 : f === "r8" ? 1 : 4;
}

export class Texture {
  readonly handle: WebGLTexture;
  readonly width: number;
  readonly height: number;
  readonly format: TexFormat;
  readonly levels: number;
  /** GPU bytes including the mip chain. */
  readonly bytes: number;
  /** Counted under `stats.targetBytes` instead of `stats.textureBytes`. */
  private readonly asTarget: boolean;

  constructor(
    private readonly st: GLState,
    width: number,
    height: number,
    opts: TextureOpts = {},
    asTarget = false,
  ) {
    const gl = st.gl;
    const handle = gl.createTexture();
    if (!handle) throw new Error("WebGL: cannot create a texture");
    this.handle = handle;
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.format = opts.format ?? "rgba8";
    this.asTarget = asTarget;
    const full = 1 + Math.floor(Math.log2(Math.max(this.width, this.height)));
    this.levels = opts.mipmaps ? Math.max(1, Math.min(full, (opts.maxLevel ?? full) + 1)) : 1;
    const internal = this.format === "rgba16f" ? gl.RGBA16F : this.format === "r8" ? gl.R8 : gl.RGBA8;
    st.bindForEdit(handle);
    gl.texStorage2D(gl.TEXTURE_2D, this.levels, internal, this.width, this.height);
    const linear = opts.filter !== "nearest";
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      this.levels > 1 ? (linear ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_NEAREST) : linear ? gl.LINEAR : gl.NEAREST,
    );
    const wrap = opts.wrap === "repeat" ? gl.REPEAT : opts.wrap === "mirror" ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    let bytes = 0;
    for (let l = 0; l < this.levels; l++) bytes += Math.max(1, this.width >> l) * Math.max(1, this.height >> l);
    this.bytes = bytes * bytesPerPixel(this.format);
    if (asTarget) st.stats.targetBytes += this.bytes;
    else st.stats.textureBytes += this.bytes;
  }

  /** New texture holding `source` (canvas/image), premultiplied. Row 0 of the source is v = 0. */
  static fromSource(st: GLState, source: TexSource, opts: TextureOpts = {}): Texture {
    const t = new Texture(st, source.width, source.height, opts);
    t.upload(source);
    if (t.levels > 1) t.generateMipmaps();
    return t;
  }

  /** New texture from typed data: Uint8Array for rgba8/r8, Float32Array or Uint16Array (half floats) for rgba16f. Stored as given: premultiply colour by alpha yourself. */
  static fromData(st: GLState, width: number, height: number, data: ArrayBufferView, opts: TextureOpts = {}): Texture {
    const t = new Texture(st, width, height, opts);
    t.uploadData(data, 0, 0, width, height);
    if (t.levels > 1) t.generateMipmaps();
    return t;
  }

  /** Copy a whole canvas/image into the texture at (x, y). RGBA8 textures only. */
  upload(source: TexSource, x = 0, y = 0): void {
    const gl = this.st.gl;
    this.st.bindForEdit(this.handle);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  /** Copy typed data into the rectangle (x, y, width, height), byte for byte. */
  uploadData(data: ArrayBufferView, x: number, y: number, width: number, height: number): void {
    const gl = this.st.gl;
    this.st.bindForEdit(this.handle);
    const format = this.format === "r8" ? gl.RED : gl.RGBA;
    const type = this.format === "rgba16f" ? (data instanceof Float32Array ? gl.FLOAT : gl.HALF_FLOAT) : gl.UNSIGNED_BYTE;
    // The premultiply flag is for canvas sources; raw data must arrive untouched.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, format, type, data);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }

  generateMipmaps(): void {
    if (this.levels <= 1) return;
    this.st.bindForEdit(this.handle);
    this.st.gl.generateMipmap(this.st.gl.TEXTURE_2D);
  }

  dispose(): void {
    this.st.unbindTexture(this.handle);
    this.st.gl.deleteTexture(this.handle);
    if (this.asTarget) this.st.stats.targetBytes -= this.bytes;
    else this.st.stats.textureBytes -= this.bytes;
  }
}

/** A colour-only framebuffer (no depth: the renderer is painter's-order 2D). */
export class RenderTarget {
  readonly fbo: WebGLFramebuffer;
  tex: Texture;
  width = 0;
  height = 0;

  constructor(
    private readonly st: GLState,
    width: number,
    height: number,
    private readonly format: TexFormat,
    private readonly filter: "linear" | "nearest" = "linear",
  ) {
    const fbo = st.gl.createFramebuffer();
    if (!fbo) throw new Error("WebGL: cannot create a framebuffer");
    this.fbo = fbo;
    this.tex = this.allocate(width, height);
  }

  private allocate(width: number, height: number): Texture {
    const st = this.st;
    const gl = st.gl;
    const tex = new Texture(st, width, height, { format: this.format, filter: this.filter }, true);
    this.width = tex.width;
    this.height = tex.height;
    st.bindFramebuffer(this.fbo, this.width, this.height);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.handle, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) {
      throw new Error(`WebGL: ${this.format} render target is incomplete`);
    }
    return tex;
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w === this.width && h === this.height) return;
    this.tex.dispose();
    this.tex = this.allocate(w, h);
  }

  /** Bind as the draw target (viewport = its size). */
  bind(): void {
    this.st.bindFramebuffer(this.fbo, this.width, this.height);
  }

  dispose(): void {
    this.tex.dispose();
    this.st.forgetFramebuffer(this.fbo);
    this.st.gl.deleteFramebuffer(this.fbo);
  }
}
