/**
 * SpriteBatch: every dynamic 2D primitive of the renderer, as indexed quads in
 * one streaming vertex buffer.
 *
 * Colours are `0xRRGGBB` numbers plus an alpha (0..1), authored in display
 * space. Sticky state decides how they are used:
 *
 *   gain      HDR multiplier. 1 = the colour as authored; above 1 the sprite is
 *             "hot": it blooms and rolls off to white. Neon lines ~1.6-2.5,
 *             hot cores 3-6, wide soft glows 0.3-1.
 *   additive  0 = normal alpha blending, 1 = pure add (light, glows, sparks).
 *             Same blend state for both (premultiplied, alpha scaled by
 *             1 - additive), so they share a draw call.
 *   lit       0 = emissive / unlit, 1 = colour is an albedo multiplied by
 *             ambient + light buffer.
 *
 * Shapes are evaluated in the fragment shader, so discs, rings, glows and
 * anti-aliased lines need no texture and never break the batch. Sizes are in
 * the units of the current view (world units, or CSS px in the screen view);
 * `batch.px` is one device pixel in those units.
 *
 * Cost model: a quad is 36 typed-array writes and no allocation. A draw call
 * is issued only when the texture, program or view changes, when another
 * draw/uniform change needs ordering (GLState flushes the batch for you), or
 * after BATCH_QUADS quads. Lines, glows, rects, rings, circles and sprites
 * are one quad each; `arc` and ribbons one quad per segment; `dashedLine` one
 * per dash.
 */
import { BATCH_FS, BATCH_VS } from "./chunks";
import type { Region } from "./atlas";
import { Blend, type Flushable, type GLState } from "./context";
import type { Program, Programs } from "./shader";
import type { Texture } from "./texture";

/** Quads per vertex buffer; more than this in a frame costs one extra draw call and a buffer orphan. */
export const BATCH_QUADS = 8192;

const VERT_FLOATS = 9;
const VERT_BYTES = VERT_FLOATS * 4;
const QUAD_FLOATS = VERT_FLOATS * 4;

const SHAPE_TEX = 0;
const SHAPE_SOLID = 1 << 16;
const SHAPE_CAPSULE = 2 << 16;
const SHAPE_GLOW = 3 << 16;
const SHAPE_RING = 4 << 16;

const WHITE = 0xffffff;
const MAX_DASHES = 256;
const MAX_ARC_SEGMENTS = 64;
/** Miter length limit of ribbon joins, in half-widths. */
const MITER_LIMIT = 2.5;

function alphaByte(a: number): number {
  return a >= 1 ? 255 : a <= 0 ? 0 : (a * 255 + 0.5) | 0;
}

export class SpriteBatch implements Flushable {
  /** One device pixel in the units of the current view. */
  px = 1;

  private readonly gl: WebGL2RenderingContext;
  private readonly f32: Float32Array;
  private readonly u32: Uint32Array;
  private readonly vbo: WebGLBuffer;
  private readonly ebo: WebGLBuffer;
  private readonly vao: WebGLVertexArrayObject;
  private readonly standard: Program;
  private program: Program;
  private tex: Texture | null = null;
  private targetW = 1;
  private vx = 1;
  private vy = 1;
  private vz = 0;
  private vw = 0;
  /** Quads written / already drawn in the current buffer. */
  private count = 0;
  private drawn = 0;

  private gainV = 1;
  /** additive | lit << 8, both as bytes. */
  private modeBits = 0;

  // Ribbon in progress.
  private rbN = 0;
  private rbShape = SHAPE_CAPSULE;
  private rbFalloff = 2;
  private rbX = 0;
  private rbY = 0;
  private rbW = 0;
  private rbC = 0;
  private rbNX = 0;
  private rbNY = 0;
  /** Left/right vertices and state of the previous finished point. */
  private rbLX = 0;
  private rbLY = 0;
  private rbRX = 0;
  private rbRY = 0;
  private rbPC = 0;
  private rbPS = 0;

  constructor(
    private readonly st: GLState,
    programs: Programs,
  ) {
    const gl = st.gl;
    this.gl = gl;
    const buffer = new ArrayBuffer(BATCH_QUADS * 4 * VERT_BYTES);
    this.f32 = new Float32Array(buffer);
    this.u32 = new Uint32Array(buffer);
    this.standard = programs.create("batch", BATCH_VS, BATCH_FS);
    this.standard.sampler("uTex", 0);
    this.program = this.standard;

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const ebo = gl.createBuffer();
    if (!vao || !vbo || !ebo) throw new Error("WebGL: cannot create the sprite batch");
    this.vao = vao;
    this.vbo = vbo;
    this.ebo = ebo;
    st.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, buffer.byteLength, gl.STREAM_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, VERT_BYTES, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, VERT_BYTES, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, VERT_BYTES, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, VERT_BYTES, 20);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, VERT_BYTES, 24);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 2, gl.FLOAT, false, VERT_BYTES, 28);
    // Quad corners are written in perimeter order: 0-1-2, 0-2-3.
    const idx = new Uint16Array(BATCH_QUADS * 6);
    for (let q = 0, v = 0, i = 0; q < BATCH_QUADS; q++, v += 4) {
      idx[i++] = v;
      idx[i++] = v + 1;
      idx[i++] = v + 2;
      idx[i++] = v;
      idx[i++] = v + 2;
      idx[i++] = v + 3;
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
  }

  // ------------------------------------------------------------------ frame + state

  /** Start a frame: empty the buffer (orphaned, so the GPU never waits on last frame's data). */
  beginFrame(): void {
    this.count = 0;
    this.drawn = 0;
    this.st.pending = null;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.vbo);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, this.f32.byteLength, this.gl.STREAM_DRAW);
  }

  /** Width in device px of the target being drawn to (derives `px`). */
  setTargetWidth(width: number): void {
    this.targetW = Math.max(1, width);
    this.px = 2 / (Math.abs(this.vx) * this.targetW);
  }

  /** Use a view transform from View (`view.world`, `view.screen`, `view.plane(...)`). */
  setView(v: Float32Array): void {
    if (v[0] === this.vx && v[1] === this.vy && v[2] === this.vz && v[3] === this.vw) return;
    this.flush();
    this.vx = v[0];
    this.vy = v[1];
    this.vz = v[2];
    this.vw = v[3];
    this.px = 2 / (Math.abs(this.vx) * this.targetW);
  }

  /**
   * Draw the following sprites with a custom program (null = the standard
   * one). Its vertex stage must be BATCH_VS; see README "Custom batch program".
   */
  setProgram(p: Program | null): void {
    const next = p ?? this.standard;
    if (next === this.program) return;
    this.flush();
    this.program = next;
  }

  /** Texture for `texRect`/`texQuad` and custom programs. `sprite*` calls switch to their region's texture themselves. */
  setTexture(tex: Texture): void {
    if (tex === this.tex) return;
    this.flush();
    this.tex = tex;
  }

  /** HDR multiplier for the following sprites (1 = colour as authored). */
  gain(g: number): this {
    this.gainV = g;
    return this;
  }

  /** 0 = alpha blend, 1 = add. */
  additive(a: number): this {
    this.modeBits = (this.modeBits & 0xff00) | alphaByte(a);
    return this;
  }

  /** 0 = unlit, 1 = multiplied by ambient + light buffer. */
  lit(l: number): this {
    this.modeBits = (this.modeBits & 0xff) | (alphaByte(l) << 8);
    return this;
  }

  /** Set gain, additive and lit at once. */
  mode(gain: number, additive: number, lit: number): this {
    this.gainV = gain;
    this.modeBits = alphaByte(additive) | (alphaByte(lit) << 8);
    return this;
  }

  /** Back to the defaults: gain 1, alpha blending, unlit, standard program. */
  reset(): this {
    this.gainV = 1;
    this.modeBits = 0;
    this.rbN = 0;
    this.setProgram(null);
    return this;
  }

  /** Draw everything queued so far. */
  flush(): void {
    const n = this.count - this.drawn;
    if (n <= 0) return;
    const st = this.st;
    const gl = this.gl;
    st.pending = null;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, this.drawn * 4 * VERT_BYTES, this.f32, this.drawn * QUAD_FLOATS, n * QUAD_FLOATS);
    const p = this.program;
    st.useProgram(p.handle);
    const view = p.loc("uView");
    if (view) gl.uniform4f(view, this.vx, this.vy, this.vz, this.vw);
    if (this.tex) st.bindTexture(0, this.tex.handle);
    st.bindVertexArray(this.vao);
    st.setBlend(Blend.PREMULT);
    gl.drawElements(gl.TRIANGLES, n * 6, gl.UNSIGNED_SHORT, this.drawn * 12);
    st.stats.drawCalls++;
    st.stats.quads += n;
    this.drawn = this.count;
  }

  /** Float offset of the next quad; makes room when the buffer is full. */
  private next(): number {
    if (this.count === BATCH_QUADS) {
      this.flush();
      this.beginFrame();
    }
    this.st.pending = this;
    return this.count++ * QUAD_FLOATS;
  }

  private vert(o: number, x: number, y: number, u: number, v: number, color: number, mode: number, s0: number, s1: number): void {
    const f = this.f32;
    const i = this.u32;
    f[o] = x;
    f[o + 1] = y;
    f[o + 2] = u;
    f[o + 3] = v;
    i[o + 4] = color;
    i[o + 5] = mode;
    f[o + 6] = this.gainV;
    f[o + 7] = s0;
    f[o + 8] = s1;
  }

  // ------------------------------------------------------------------ textured

  /** Atlas sprite with its top-left at (x, y), w x h. */
  sprite(r: Region, x: number, y: number, w: number, h: number, rgb = WHITE, alpha = 1): void {
    if (alpha <= 0) return;
    if (r.tex !== this.tex) this.setTexture(r.tex);
    const c = (alphaByte(alpha) << 24) | rgb;
    const m = this.modeBits | SHAPE_TEX;
    const o = this.next();
    this.vert(o, x, y, r.u0, r.v0, c, m, 0, 0);
    this.vert(o + 9, x + w, y, r.u1, r.v0, c, m, 0, 0);
    this.vert(o + 18, x + w, y + h, r.u1, r.v1, c, m, 0, 0);
    this.vert(o + 27, x, y + h, r.u0, r.v1, c, m, 0, 0);
  }

  /**
   * Atlas sprite at its natural size (`r.w` x `r.h`) times `scale`, with the
   * anchor point (ax, ay in 0..1 of the sprite) at (x, y). Text labels:
   * `stamp(region, x, y, 0.5, 1, 1, color, alpha)` hangs the text above a point.
   */
  stamp(r: Region, x: number, y: number, ax: number, ay: number, scale = 1, rgb = WHITE, alpha = 1): void {
    const w = r.w * scale;
    const h = r.h * scale;
    this.sprite(r, x - w * ax, y - h * ay, w, h, rgb, alpha);
  }

  /** Atlas sprite centred on (cx, cy), rotated by `angle` radians (clockwise on screen). Negative w / h mirror it. */
  spriteRot(r: Region, cx: number, cy: number, w: number, h: number, angle: number, rgb = WHITE, alpha = 1): void {
    if (alpha <= 0) return;
    if (r.tex !== this.tex) this.setTexture(r.tex);
    const c = (alphaByte(alpha) << 24) | rgb;
    const m = this.modeBits | SHAPE_TEX;
    const cs = Math.cos(angle);
    const sn = Math.sin(angle);
    const ax = cs * w * 0.5;
    const ay = sn * w * 0.5;
    const bx = -sn * h * 0.5;
    const by = cs * h * 0.5;
    const o = this.next();
    this.vert(o, cx - ax - bx, cy - ay - by, r.u0, r.v0, c, m, 0, 0);
    this.vert(o + 9, cx + ax - bx, cy + ay - by, r.u1, r.v0, c, m, 0, 0);
    this.vert(o + 18, cx + ax + bx, cy + ay + by, r.u1, r.v1, c, m, 0, 0);
    this.vert(o + 27, cx - ax + bx, cy - ay + by, r.u0, r.v1, c, m, 0, 0);
  }

  /** Atlas sprite stretched over four free corners (top-left, top-right, bottom-right, bottom-left). */
  spriteQuad(
    r: Region,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number,
    rgb = WHITE,
    alpha = 1,
  ): void {
    if (alpha <= 0) return;
    if (r.tex !== this.tex) this.setTexture(r.tex);
    const c = (alphaByte(alpha) << 24) | rgb;
    const m = this.modeBits | SHAPE_TEX;
    const o = this.next();
    this.vert(o, x0, y0, r.u0, r.v0, c, m, 0, 0);
    this.vert(o + 9, x1, y1, r.u1, r.v0, c, m, 0, 0);
    this.vert(o + 18, x2, y2, r.u1, r.v1, c, m, 0, 0);
    this.vert(o + 27, x3, y3, r.u0, r.v1, c, m, 0, 0);
  }

  /**
   * Rectangle textured with explicit uvs of the texture set by `setTexture`
   * (scrolling or tiling content: use a `wrap: "repeat"` texture and uvs beyond 0..1).
   */
  texRect(x: number, y: number, w: number, h: number, u0: number, v0: number, u1: number, v1: number, rgb = WHITE, alpha = 1): void {
    if (alpha <= 0) return;
    const c = (alphaByte(alpha) << 24) | rgb;
    const m = this.modeBits | SHAPE_TEX;
    const o = this.next();
    this.vert(o, x, y, u0, v0, c, m, 0, 0);
    this.vert(o + 9, x + w, y, u1, v0, c, m, 0, 0);
    this.vert(o + 18, x + w, y + h, u1, v1, c, m, 0, 0);
    this.vert(o + 27, x, y + h, u0, v1, c, m, 0, 0);
  }

  // ------------------------------------------------------------------ solid

  rect(x: number, y: number, w: number, h: number, rgb: number, alpha = 1): void {
    if (alpha <= 0) return;
    const c = (alphaByte(alpha) << 24) | rgb;
    const m = this.modeBits | SHAPE_SOLID;
    const o = this.next();
    this.vert(o, x, y, 0, 0, c, m, 0, 0);
    this.vert(o + 9, x + w, y, 0, 0, c, m, 0, 0);
    this.vert(o + 18, x + w, y + h, 0, 0, c, m, 0, 0);
    this.vert(o + 27, x, y + h, 0, 0, c, m, 0, 0);
  }

  /** Vertical gradient: (rgbTop, alphaTop) at y, (rgbBottom, alphaBottom) at y + h. */
  gradient(x: number, y: number, w: number, h: number, rgbTop: number, alphaTop: number, rgbBottom: number, alphaBottom: number): void {
    if (alphaTop <= 0 && alphaBottom <= 0) return;
    const ct = (alphaByte(alphaTop) << 24) | rgbTop;
    const cb = (alphaByte(alphaBottom) << 24) | rgbBottom;
    const m = this.modeBits | SHAPE_SOLID;
    const o = this.next();
    this.vert(o, x, y, 0, 0, ct, m, 0, 0);
    this.vert(o + 9, x + w, y, 0, 0, ct, m, 0, 0);
    this.vert(o + 18, x + w, y + h, 0, 0, cb, m, 0, 0);
    this.vert(o + 27, x, y + h, 0, 0, cb, m, 0, 0);
  }

  /** Horizontal gradient: left colour at x, right colour at x + w. */
  gradientH(x: number, y: number, w: number, h: number, rgbLeft: number, alphaLeft: number, rgbRight: number, alphaRight: number): void {
    if (alphaLeft <= 0 && alphaRight <= 0) return;
    const cl = (alphaByte(alphaLeft) << 24) | rgbLeft;
    const cr = (alphaByte(alphaRight) << 24) | rgbRight;
    const m = this.modeBits | SHAPE_SOLID;
    const o = this.next();
    this.vert(o, x, y, 0, 0, cl, m, 0, 0);
    this.vert(o + 9, x + w, y, 0, 0, cr, m, 0, 0);
    this.vert(o + 18, x + w, y + h, 0, 0, cr, m, 0, 0);
    this.vert(o + 27, x, y + h, 0, 0, cl, m, 0, 0);
  }

  /**
   * Free quad with a colour per corner, corners in perimeter order (e.g.
   * top-left, top-right, bottom-right, bottom-left): parallelograms, light
   * cones, any gradient.
   */
  quad(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number,
    rgb0: number,
    alpha0: number,
    rgb1: number,
    alpha1: number,
    rgb2: number,
    alpha2: number,
    rgb3: number,
    alpha3: number,
  ): void {
    const m = this.modeBits | SHAPE_SOLID;
    const o = this.next();
    this.vert(o, x0, y0, 0, 0, (alphaByte(alpha0) << 24) | rgb0, m, 0, 0);
    this.vert(o + 9, x1, y1, 0, 0, (alphaByte(alpha1) << 24) | rgb1, m, 0, 0);
    this.vert(o + 18, x2, y2, 0, 0, (alphaByte(alpha2) << 24) | rgb2, m, 0, 0);
    this.vert(o + 27, x3, y3, 0, 0, (alphaByte(alpha3) << 24) | rgb3, m, 0, 0);
  }

  // ------------------------------------------------------------------ shapes

  /**
   * Anti-aliased line with round caps, `width` wide. `feather` (same units)
   * softens the edge inward. Lines thinner than a pixel fade instead of
   * breaking up.
   */
  line(x0: number, y0: number, x1: number, y1: number, width: number, rgb: number, alpha = 1, feather = 0): void {
    const px = this.px;
    let a = alpha;
    let hw = width * 0.5;
    if (width < px) {
      a *= width / px;
      hw = px * 0.5;
    }
    if (a <= 0) return;
    const r = hw + px * 0.5;
    this.capsule(x0, y0, x1, y1, r, (alphaByte(a) << 24) | rgb, this.modeBits | SHAPE_CAPSULE, Math.min(1, (px + feather) / r));
  }

  /**
   * Soft line: brightest on the segment, fading to nothing `width / 2` away
   * from it (round ends). `falloff` shapes the fade: 1 linear, 2 (default)
   * soft, 4+ a tight core with a faint skirt.
   */
  glowLine(x0: number, y0: number, x1: number, y1: number, width: number, rgb: number, alpha = 1, falloff = 2): void {
    if (alpha <= 0 || width <= 0) return;
    this.capsule(x0, y0, x1, y1, width * 0.5, (alphaByte(alpha) << 24) | rgb, this.modeBits | SHAPE_GLOW, falloff);
  }

  /** Anti-aliased filled circle. `feather` softens the edge inward. */
  circle(x: number, y: number, radius: number, rgb: number, alpha = 1, feather = 0): void {
    if (alpha <= 0 || radius <= 0) return;
    const r = radius + this.px * 0.5;
    this.capsule(x, y, x, y, r, (alphaByte(alpha) << 24) | rgb, this.modeBits | SHAPE_CAPSULE, Math.min(1, (this.px + feather) / r));
  }

  /** Soft radial glow reaching zero at `radius`. `falloff` as in `glowLine`. */
  glow(x: number, y: number, radius: number, rgb: number, alpha = 1, falloff = 2): void {
    if (alpha <= 0 || radius <= 0) return;
    this.capsule(x, y, x, y, radius, (alphaByte(alpha) << 24) | rgb, this.modeBits | SHAPE_GLOW, falloff);
  }

  /** Soft elliptical glow (rx, ry radii), e.g. a pool of light on a roof. */
  glowEllipse(x: number, y: number, rx: number, ry: number, rgb: number, alpha = 1, falloff = 2): void {
    if (alpha <= 0 || rx <= 0 || ry <= 0) return;
    const c = (alphaByte(alpha) << 24) | rgb;
    const m = this.modeBits | SHAPE_GLOW;
    const o = this.next();
    this.vert(o, x - rx, y - ry, -1, -1, c, m, 0, falloff);
    this.vert(o + 9, x + rx, y - ry, 1, -1, c, m, 0, falloff);
    this.vert(o + 18, x + rx, y + ry, 1, 1, c, m, 0, falloff);
    this.vert(o + 27, x - rx, y + ry, -1, 1, c, m, 0, falloff);
  }

  /** Quad around the segment a-b reaching `r` from it; uv in units of r, shape.x = half length / r. */
  private capsule(x0: number, y0: number, x1: number, y1: number, r: number, c: number, m: number, s1: number): void {
    let dx = x1 - x0;
    let dy = y1 - y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len > 1e-6) {
      dx /= len;
      dy /= len;
    } else {
      dx = 1;
      dy = 0;
    }
    const half = (len * 0.5) / r;
    const u = half + 1;
    const ex = dx * r;
    const ey = dy * r;
    const nx = -ey;
    const ny = ex;
    const o = this.next();
    this.vert(o, x0 - ex + nx, y0 - ey + ny, -u, 1, c, m, half, s1);
    this.vert(o + 9, x1 + ex + nx, y1 + ey + ny, u, 1, c, m, half, s1);
    this.vert(o + 18, x1 + ex - nx, y1 + ey - ny, u, -1, c, m, half, s1);
    this.vert(o + 27, x0 - ex - nx, y0 - ey - ny, -u, -1, c, m, half, s1);
  }

  /**
   * Anti-aliased ring: centre-line radius `radius`, `thickness` wide.
   * `feather` softens both edges inward (feather = thickness / 2 gives a glow ring).
   */
  ring(x: number, y: number, radius: number, thickness: number, rgb: number, alpha = 1, feather = 0): void {
    const px = this.px;
    let a = alpha;
    let half = thickness * 0.5;
    if (thickness < px) {
      a *= thickness / px;
      half = px * 0.5;
    }
    if (a <= 0 || radius <= 0) return;
    const outer = radius + half + px * 0.5;
    const inner = Math.max(0, radius - half - px * 0.5) / outer;
    const ramp = Math.min(1, (px + feather) / outer);
    const c = (alphaByte(a) << 24) | rgb;
    const m = this.modeBits | SHAPE_RING;
    const o = this.next();
    this.vert(o, x - outer, y - outer, -1, -1, c, m, inner, ramp);
    this.vert(o + 9, x + outer, y - outer, 1, -1, c, m, inner, ramp);
    this.vert(o + 18, x + outer, y + outer, 1, 1, c, m, inner, ramp);
    this.vert(o + 27, x - outer, y + outer, -1, 1, c, m, inner, ramp);
  }

  /** Part of a ring from angle a0 to a1 (radians, 0 = +x, growing clockwise on screen), flat ends. */
  arc(x: number, y: number, radius: number, thickness: number, a0: number, a1: number, rgb: number, alpha = 1): void {
    if (alpha <= 0 || radius <= 0) return;
    const span = a1 - a0;
    // Segment angle for a chord error under a quarter pixel.
    const step = 2 * Math.sqrt(Math.min(1, (0.5 * this.px) / radius));
    const n = Math.max(2, Math.min(MAX_ARC_SEGMENTS, Math.ceil(Math.abs(span) / step)));
    this.ribbonBegin();
    for (let i = 0; i <= n; i++) {
      const a = a0 + (span * i) / n;
      this.ribbonPoint(x + Math.cos(a) * radius, y + Math.sin(a) * radius, thickness, rgb, alpha);
    }
    this.ribbonEnd();
  }

  /** Dashed `line`: `dash` on, `gap` off, shifted along the line by `phase` (animate it to make the dashes run). */
  dashedLine(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    width: number,
    dash: number,
    gap: number,
    phase: number,
    rgb: number,
    alpha = 1,
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    const period = dash + gap;
    if (len < 1e-6 || !(period > 0) || alpha <= 0) return;
    const ux = dx / len;
    const uy = dy / len;
    let s = -(((phase % period) + period) % period);
    for (let i = 0; i < MAX_DASHES && s < len; i++, s += period) {
      const a = s > 0 ? s : 0;
      const b = s + dash < len ? s + dash : len;
      if (b > a) this.line(x0 + ux * a, y0 + uy * a, x0 + ux * b, y0 + uy * b, width, rgb, alpha);
    }
  }

  // ------------------------------------------------------------------ ribbon

  /**
   * Start a polyline ribbon: call `ribbonPoint` for every point, then
   * `ribbonEnd`. Width and colour are per point and interpolate along the
   * ribbon; edges are anti-aliased, ends are flat. With `glow` the ribbon is a
   * soft band (as `glowLine`) instead of a crisp one.
   */
  ribbonBegin(glow = false, falloff = 2): void {
    this.rbN = 0;
    this.rbShape = glow ? SHAPE_GLOW : SHAPE_CAPSULE;
    this.rbFalloff = falloff;
  }

  ribbonPoint(x: number, y: number, width: number, rgb: number, alpha = 1): void {
    const px = this.px;
    let a = alpha;
    let hw = width * 0.5;
    if (this.rbShape === SHAPE_CAPSULE) {
      if (width < px) {
        a *= width / px;
        hw = px * 0.5;
      }
      hw += px * 0.5;
    }
    const c = (alphaByte(a) << 24) | rgb;
    if (this.rbN === 0) {
      this.rbX = x;
      this.rbY = y;
      this.rbW = hw;
      this.rbC = c;
      this.rbN = 1;
      return;
    }
    let nx = this.rbY - y;
    let ny = x - this.rbX;
    const len = Math.sqrt(nx * nx + ny * ny);
    if (len < 1e-6) return;
    nx /= len;
    ny /= len;
    if (this.rbN === 1) {
      this.ribbonEdge(nx, ny, 1);
    } else {
      // Join: offset along the bisector of the two segment normals, lengthened to keep the width.
      let mx = this.rbNX + nx;
      let my = this.rbNY + ny;
      const ml = Math.sqrt(mx * mx + my * my);
      if (ml < 1e-3) {
        this.ribbonEdge(nx, ny, 1);
      } else {
        mx /= ml;
        my /= ml;
        const cos = mx * nx + my * ny;
        this.ribbonEdge(mx, my, cos > 1 / MITER_LIMIT ? 1 / cos : MITER_LIMIT);
      }
    }
    this.rbNX = nx;
    this.rbNY = ny;
    this.rbX = x;
    this.rbY = y;
    this.rbW = hw;
    this.rbC = c;
    this.rbN++;
  }

  ribbonEnd(): void {
    if (this.rbN >= 2) this.ribbonEdge(this.rbNX, this.rbNY, 1);
    this.rbN = 0;
  }

  /** Finish the pending point with offset direction (nx, ny) * k and emit the quad from the previous point to it. */
  private ribbonEdge(nx: number, ny: number, k: number): void {
    const hw = this.rbW;
    const ox = nx * hw * k;
    const oy = ny * hw * k;
    const lx = this.rbX + ox;
    const ly = this.rbY + oy;
    const rx = this.rbX - ox;
    const ry = this.rbY - oy;
    const c = this.rbC;
    const s1 = this.rbShape === SHAPE_CAPSULE ? Math.min(1, this.px / hw) : this.rbFalloff;
    if (this.rbN >= 2) {
      const m = this.modeBits | this.rbShape;
      const o = this.next();
      this.vert(o, this.rbLX, this.rbLY, 0, 1, this.rbPC, m, 0, this.rbPS);
      this.vert(o + 9, lx, ly, 0, 1, c, m, 0, s1);
      this.vert(o + 18, rx, ry, 0, -1, c, m, 0, s1);
      this.vert(o + 27, this.rbRX, this.rbRY, 0, -1, this.rbPC, m, 0, this.rbPS);
    }
    this.rbLX = lx;
    this.rbLY = ly;
    this.rbRX = rx;
    this.rbRY = ry;
    this.rbPC = c;
    this.rbPS = s1;
  }

  dispose(): void {
    const gl = this.gl;
    this.st.pending = null;
    this.st.forgetVertexArray(this.vao);
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.vbo);
    gl.deleteBuffer(this.ebo);
    this.standard.dispose();
  }
}
