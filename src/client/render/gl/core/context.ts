/**
 * WebGL2 context wrapper: capability detection, a cache of the GL state the
 * renderer touches (program, VAO, textures, framebuffer + viewport, blend) and
 * counted draw calls. Everything in `gl/` goes through one `GLState`, so
 * redundant state changes are dropped and `Stats` stays truthful.
 *
 * Conventions the whole renderer relies on: no depth test and no culling (the
 * 3D scene in g3 enables both for its own passes and restores them),
 * premultiplied-alpha uploads for canvas sources, UNPACK_ALIGNMENT 1.
 */

/** Texture unit reserved for the light buffer (bound once per frame, see lights.ts). */
export const LIGHT_UNIT = 7;
/** Uniform block binding point of the `Frame` block (chunk `frame`). */
export const FRAME_BINDING = 0;
/** Units 0-7: 2D renderer (sampler2D). Units 8-15: the 3D scene (g3), which may bind other targets there. */
const UNITS = 16;
export const FIRST_3D_UNIT = 8;

export const Blend = {
  /** Opaque: blending disabled. */
  NONE: 0,
  /** Premultiplied alpha: `ONE, ONE_MINUS_SRC_ALPHA`. Additive drawing is this with alpha 0. */
  PREMULT: 1,
  /** `ONE, ONE`: light buffer accumulation. */
  ADD: 2,
  /** `dst += src * k` with `k` given to `setBlend` (bloom upsample). */
  ADD_SCALED: 3,
  /** `dst *= src`: tinting or darkening what is already drawn (custom programs; output 1 where nothing should change). */
  MULTIPLY: 4,
} as const;
export type Blend = (typeof Blend)[keyof typeof Blend];

export interface Caps {
  /** RGBA16F can be rendered to (HDR scene, bloom and light targets). False: RGBA8 fallback path. */
  hdr: boolean;
  maxTextureSize: number;
  /** Unmasked renderer string when the browser exposes it, else "". */
  renderer: string;
}

/** Counters for the harness and debugging. Per-frame fields are zeroed by `beginFrame`. */
export class Stats {
  /** Per frame. */
  drawCalls = 0;
  /** Batch quads submitted this frame. */
  quads = 0;
  /** Instances drawn through `Mesh.drawInstanced` this frame. */
  instances = 0;
  /** Lights that made it into the light buffer this frame. */
  lights = 0;
  /** Triangles submitted by the 3D scene this frame (all its passes). */
  triangles = 0;
  /** JS time spent inside the last `render()` call (ms). */
  jsMs = 0;
  /** Live texture memory excluding render targets (bytes, incl. mip chains). */
  textureBytes = 0;
  /** Live render target memory (bytes). */
  targetBytes = 0;
  /** Frames rendered since the context was (re)built. */
  frames = 0;

  beginFrame(): void {
    this.drawCalls = 0;
    this.quads = 0;
    this.instances = 0;
    this.lights = 0;
    this.triangles = 0;
  }
}

/** Something holding draw commands that must reach the GPU before any other draw call (the sprite batch). */
export interface Flushable {
  flush(): void;
}

export interface ContextOptions {
  /** Pretend RGBA16F is not renderable (tests the RGBA8 path). */
  forceLdr?: boolean;
}

function detectCaps(gl: WebGL2RenderingContext, opts: ContextOptions): Caps {
  const float = gl.getExtension("EXT_color_buffer_float");
  const half = gl.getExtension("EXT_color_buffer_half_float");
  let hdr = false;
  if (!opts.forceLdr && (float || half)) {
    // The extension being listed is not proof: attach a real RGBA16F texture and ask.
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 4, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    hdr = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
  }
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  return {
    hdr,
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    renderer: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "",
  };
}

export class GLState {
  readonly gl: WebGL2RenderingContext;
  readonly caps: Caps;
  readonly stats = new Stats();
  /** Set by the sprite batch while it holds unflushed quads; every counted draw flushes it first. */
  pending: Flushable | null = null;

  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private vpW = -1;
  private vpH = -1;
  private blend: Blend = Blend.NONE;
  private blendK = -1;
  private unit = 0;
  private readonly bound: (WebGLTexture | null)[] = [];
  /** Attribute-less VAO for full-screen triangles. */
  private readonly screenVao: WebGLVertexArrayObject;

  constructor(gl: WebGL2RenderingContext, opts: ContextOptions = {}) {
    this.gl = gl;
    this.caps = detectCaps(gl, opts);
    for (let i = 0; i < UNITS; i++) this.bound.push(null);
    const vao = gl.createVertexArray();
    if (!vao) throw new Error("WebGL: cannot create a vertex array");
    this.screenVao = vao;
    // Start from a known state: the context may have served another renderer before.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(null);
    gl.bindVertexArray(null);
    for (let i = UNITS - 1; i >= 0; i--) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DITHER);
    gl.depthMask(false);
    // Flat varyings are equal on all three corners here. By default the last one counts, which D3D and Metal
    // emulate with a geometry shader or rewritten indices for every draw; the first one is native.
    const pv = gl.getExtension("WEBGL_provoking_vertex") as { FIRST_VERTEX_CONVENTION_WEBGL: number; provokingVertexWEBGL(mode: number): void } | null;
    if (pv) pv.provokingVertexWEBGL(pv.FIRST_VERTEX_CONVENTION_WEBGL);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  }

  useProgram(p: WebGLProgram): void {
    if (this.program === p) return;
    this.program = p;
    this.gl.useProgram(p);
  }

  bindVertexArray(v: WebGLVertexArrayObject | null): void {
    if (this.vao === v) return;
    this.vao = v;
    this.gl.bindVertexArray(v);
  }

  /** Bind `tex` to texture unit `unit` (0..7; unit 7 belongs to the light buffer). */
  bindTexture(unit: number, tex: WebGLTexture | null): void {
    if (this.bound[unit] === tex) return;
    const gl = this.gl;
    if (this.unit !== unit) {
      this.unit = unit;
      gl.activeTexture(gl.TEXTURE0 + unit);
    }
    this.bound[unit] = tex;
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

  /** Bind a texture of any target to a 3D-scene unit (8..15; one target per unit for the unit's lifetime). */
  bindTarget(unit: number, target: number, tex: WebGLTexture | null): void {
    if (this.bound[unit] === tex) return;
    this.editTarget(unit, target, tex);
  }

  /** Like `bindTarget`, but also leaves the unit active, for uploads and parameter changes. */
  editTarget(unit: number, target: number, tex: WebGLTexture | null): void {
    const gl = this.gl;
    if (this.unit !== unit) {
      this.unit = unit;
      gl.activeTexture(gl.TEXTURE0 + unit);
    }
    this.bound[unit] = tex;
    gl.bindTexture(target, tex);
  }

  /**
   * Make unit 0 active with `tex` bound for an upload or parameter change.
   * Use this (never raw `gl.bindTexture`) so the cache stays correct.
   */
  bindForEdit(tex: WebGLTexture): void {
    this.bindTexture(0, tex);
    if (this.unit !== 0) {
      this.unit = 0;
      this.gl.activeTexture(this.gl.TEXTURE0);
    }
  }

  /** Call before deleting the framebuffer: GL rebinds the canvas when the bound one is deleted. */
  forgetFramebuffer(fbo: WebGLFramebuffer): void {
    if (this.fbo !== fbo) return;
    this.fbo = null;
    this.vpW = -1;
  }

  /** Call before deleting the vertex array (GL unbinds a deleted one). */
  forgetVertexArray(v: WebGLVertexArrayObject): void {
    if (this.vao === v) this.vao = null;
  }

  /** Forget `tex` everywhere it is bound (call before deleting it). */
  unbindTexture(tex: WebGLTexture): void {
    for (let i = 0; i < UNITS; i++) {
      if (this.bound[i] !== tex) continue;
      if (i < FIRST_3D_UNIT) this.bindTexture(i, null);
      else this.bound[i] = null; // deleting a texture unbinds it from every target
    }
  }

  /** Currently bound framebuffer (null = canvas) and viewport size. */
  get framebuffer(): WebGLFramebuffer | null {
    return this.fbo;
  }

  get viewportWidth(): number {
    return this.vpW;
  }

  get viewportHeight(): number {
    return this.vpH;
  }

  /** Bind a framebuffer (null = canvas) and set the viewport to its size. */
  bindFramebuffer(fbo: WebGLFramebuffer | null, width: number, height: number): void {
    const gl = this.gl;
    if (this.pending) this.pending.flush();
    if (this.fbo !== fbo) {
      this.fbo = fbo;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    }
    if (this.vpW !== width || this.vpH !== height) {
      this.vpW = width;
      this.vpH = height;
      gl.viewport(0, 0, width, height);
    }
  }

  /** `k` is the source factor for `Blend.ADD_SCALED` (ignored otherwise). */
  setBlend(mode: Blend, k = 0): void {
    if (this.blend === mode && (mode !== Blend.ADD_SCALED || this.blendK === k)) return;
    const gl = this.gl;
    if (this.pending) this.pending.flush();
    if (mode === Blend.NONE) {
      gl.disable(gl.BLEND);
    } else {
      if (this.blend === Blend.NONE) gl.enable(gl.BLEND);
      if (mode === Blend.PREMULT) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      else if (mode === Blend.ADD) gl.blendFunc(gl.ONE, gl.ONE);
      else if (mode === Blend.MULTIPLY) gl.blendFunc(gl.DST_COLOR, gl.ZERO);
      else {
        gl.blendColor(0, 0, 0, k);
        gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE);
        this.blendK = k;
      }
    }
    this.blend = mode;
  }

  clear(r: number, g: number, b: number, a: number): void {
    const gl = this.gl;
    if (this.pending) this.pending.flush();
    gl.clearColor(r, g, b, a);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Flush whatever the sprite batch still holds (custom draws must come after it). */
  flush(): void {
    if (this.pending) this.pending.flush();
  }

  /** One triangle covering the target; the vertex stage is the `fullscreen_vs` chunk. */
  drawFullscreen(): void {
    if (this.pending) this.pending.flush();
    this.bindVertexArray(this.screenVao);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
    this.stats.drawCalls++;
  }

  drawArrays(mode: number, first: number, count: number): void {
    if (this.pending) this.pending.flush();
    this.gl.drawArrays(mode, first, count);
    this.stats.drawCalls++;
  }

  /** `offset` in bytes into the bound index buffer (UNSIGNED_SHORT indices). */
  drawElements(mode: number, count: number, offset: number): void {
    if (this.pending) this.pending.flush();
    this.gl.drawElements(mode, count, this.gl.UNSIGNED_SHORT, offset);
    this.stats.drawCalls++;
  }

  /** Indexed instanced draw with 32-bit indices (g3 mesh packs). */
  drawElementsInstanced32(count: number, firstIndex: number, instances: number): void {
    if (this.pending) this.pending.flush();
    const gl = this.gl;
    gl.drawElementsInstanced(gl.TRIANGLES, count, gl.UNSIGNED_INT, firstIndex * 4, instances);
    this.stats.drawCalls++;
    this.stats.instances += instances;
    this.stats.triangles += (count / 3) * instances;
  }

  drawArraysInstanced(mode: number, first: number, count: number, instances: number): void {
    if (this.pending) this.pending.flush();
    this.gl.drawArraysInstanced(mode, first, count, instances);
    this.stats.drawCalls++;
    this.stats.instances += instances;
  }

  /** Names of the errors `gl.getError()` has queued (drains the queue); empty when clean. Debug only: it stalls. */
  errors(): string {
    const gl = this.gl;
    let out = "";
    for (let i = 0; i < 8; i++) {
      const e = gl.getError();
      if (e === gl.NO_ERROR) break;
      const name =
        e === gl.INVALID_ENUM
          ? "INVALID_ENUM"
          : e === gl.INVALID_VALUE
            ? "INVALID_VALUE"
            : e === gl.INVALID_OPERATION
              ? "INVALID_OPERATION"
              : e === gl.INVALID_FRAMEBUFFER_OPERATION
                ? "INVALID_FRAMEBUFFER_OPERATION"
                : e === gl.OUT_OF_MEMORY
                  ? "OUT_OF_MEMORY"
                  : e === gl.CONTEXT_LOST_WEBGL
                    ? "CONTEXT_LOST"
                    : `0x${e.toString(16)}`;
      out += out ? `, ${name}` : name;
      if (e === gl.CONTEXT_LOST_WEBGL) break;
    }
    return out;
  }

  dispose(): void {
    this.gl.deleteVertexArray(this.screenVao);
  }
}
