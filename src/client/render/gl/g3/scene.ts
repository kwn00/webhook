/**
 * The 3D scene: GPU data of the asset pack, instance sets, the shadow map, the
 * depth-buffered (multisampled on 'high') colour target and the draw loop.
 *
 * Frame, driven by GLRenderer:
 *   scene.begin(f)            camera, lights and dynamic instances start empty
 *   ...world.update fills them...
 *   scene.finish(f)           upload lights, dynamic instances, the uniform block
 *   scene.renderShadows()     depth-only pass ('high')
 *   scene.beginTarget(post)   bind the 3D target; the 2D sky is drawn into it first
 *   scene.draw()              everything opaque, depth-tested
 *   scene.resolve(post)       into the 2D scene target; 2D layers continue on top
 */
import type { Quality } from "../../../types";
import type { GLState } from "../core/context";
import { Blend } from "../core/context";
import { FULLSCREEN_VS } from "../core/chunks";
import type { Program } from "../core/shader";
import type { FrameCtx, RenderCtx } from "../frame";
import type { Post } from "../post";
import type { GfxAssets } from "./assets";
import { Camera3 } from "./camera";
import { DynamicSet, REC_BYTES, REC_FLOATS, type StaticBuilder, type StaticRun } from "./instances";
import { Lights3, MAX_PER_CELL } from "./lights";
import { CELL } from "./lights";
import { type Look, defaultLook } from "./look";
import { MATERIALS, SLOTS } from "./materials";
import { type MeshPack, SKIN_STRIDE, VERTEX_STRIDE } from "./pack";
import { DEPTH_FS, ENV_FS, MATERIAL_FS, MAX_BONES, MESH_FS, MESH_VS, OUTLINE_FS } from "./shaders";

const SCENE_BINDING = 1;
const UNIT_MAT_A = 8;
const UNIT_MAT_B = 9;
const UNIT_SHADOW = 10;
const UNIT_ENV = 11;
const UNIT_LIGHTS = 12;
const UNIT_GRID = 13;
const UNIT_ATLAS = 14;
const UNIT_ROOMS = 15;

/** Edge of one material square: a texel per screen pixel or better, at the zooms and pixel ratios each tier draws at. */
const MAT_SIZE = { high: 512, low: 256 } as const;
const SHADOW_SIZE = 2048;
const MAX_DYNAMIC = 640;
/** Float offsets inside the Scene3 block. */
const SCENE_VEC4S = 13 + SLOTS + 4;
const S_SLOTS = 13;
const S_SHADOW = 13 + SLOTS;

interface GpuSet {
  vao: WebGLVertexArrayObject;
  ibo: WebGLBuffer;
  data: Float32Array;
  runs: StaticRun[];
  zNear: number;
  zFar: number;
  shadows: boolean;
  highOnly: boolean;
  far: boolean;
}

/** One skinned character to draw this frame. */
export interface SkinDraw {
  mesh: number;
  /** Lighter twin on the same skeleton for the shadow map and 'low'. */
  lod: number;
  /** 8 floats per bone: quaternion, translation (relative to the camera centre), scale. */
  bones: Float32Array;
  boneCount: number;
  tint: [number, number, number, number];
  glow: [number, number, number, number];
  /** Width of the contour (world units), 0 = none, and its colour (display space, hot) with a gain. */
  outline: number;
  outlineColor: [number, number, number, number];
}

export class Scene3 {
  readonly cam = new Camera3();
  readonly lights: Lights3;
  readonly pack: MeshPack;
  readonly look: Look = defaultLook();
  private readonly st: GLState;
  private readonly gl: WebGL2RenderingContext;
  private readonly dyn: DynamicSet;
  /** Per mesh: 1 = only ever seen far away (flying traffic), so never drawn in full. */
  private readonly remote: Uint8Array;
  private readonly dynVao: WebGLVertexArrayObject;
  private readonly dynIbo: WebGLBuffer;
  private readonly vbo: WebGLBuffer;
  private readonly ebo: WebGLBuffer;
  private readonly skinVbo: WebGLBuffer | null = null;
  private readonly skinEbo: WebGLBuffer | null = null;
  private readonly skinVao: WebGLVertexArrayObject | null = null;
  private readonly sets: GpuSet[] = [];
  private readonly skins: SkinDraw[] = [];
  private readonly block = new Float32Array(SCENE_VEC4S * 4);
  private readonly blockBuf: WebGLBuffer;
  private readonly textures: WebGLTexture[] = [];
  /** GPU bytes of the textures and mesh streams, as counted in the stats. */
  private bytes = 0;
  private matA: WebGLTexture | null = null;
  private matB: WebGLTexture | null = null;
  private matSize = 0;
  private readonly env: WebGLTexture;
  private readonly atlas: WebGLTexture;
  private readonly rooms: WebGLTexture;
  private readonly shadowTex: WebGLTexture;
  private readonly shadowFbo: WebGLFramebuffer;
  private shadowSize = 0;
  private readonly shadowClip = new Float32Array(16);
  private readonly programs = new Map<string, Program>();
  private quality: Quality = "high";
  // Target
  private fbo: WebGLFramebuffer | null = null;
  private colorRb: WebGLRenderbuffer | null = null;
  private depthRb: WebGLRenderbuffer | null = null;
  private targetW = 0;
  private targetH = 0;
  private samples = 0;
  private targetBytes = 0;

  constructor(
    private readonly rc: RenderCtx,
    assets: GfxAssets,
  ) {
    const st = rc.st;
    const gl = rc.gl;
    this.st = st;
    this.gl = gl;
    this.quality = rc.quality;
    this.pack = assets.pack;
    this.lights = new Lights3(st);
    this.vbo = this.buffer(gl.ARRAY_BUFFER, this.pack.vertices);
    st.bindVertexArray(null);
    this.ebo = this.buffer(gl.ELEMENT_ARRAY_BUFFER, this.pack.indices);
    this.dyn = new DynamicSet(MAX_DYNAMIC, this.pack.meshes.length);
    this.remote = Uint8Array.from(assets.pack.meshes, (m) => (m.name.startsWith("flyer") ? 1 : 0));
    const ibo = gl.createBuffer();
    if (!ibo) throw new Error("WebGL: cannot create a buffer");
    this.dynIbo = ibo;
    gl.bindBuffer(gl.ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_DYNAMIC * REC_BYTES, gl.DYNAMIC_DRAW);
    this.dynVao = this.instanceVao(ibo);
    if (this.pack.skinIndices.length > 0) {
      this.skinVbo = this.buffer(gl.ARRAY_BUFFER, this.pack.skinVertices);
      st.bindVertexArray(null);
      this.skinEbo = this.buffer(gl.ELEMENT_ARRAY_BUFFER, this.pack.skinIndices);
      this.skinVao = this.makeSkinVao();
    }
    const block = gl.createBuffer();
    if (!block) throw new Error("WebGL: cannot create the scene uniform buffer");
    this.blockBuf = block;
    gl.bindBuffer(gl.UNIFORM_BUFFER, block);
    gl.bufferData(gl.UNIFORM_BUFFER, this.block.byteLength, gl.DYNAMIC_DRAW);
    this.atlas = this.image(UNIT_ATLAS, assets.atlas);
    this.rooms = this.image(UNIT_ROOMS, assets.rooms);
    this.env = this.bakeEnv();
    this.bakeMaterials(assets.materials);
    const shadowTex = gl.createTexture();
    const shadowFbo = gl.createFramebuffer();
    if (!shadowTex || !shadowFbo) throw new Error("WebGL: cannot create the shadow map");
    this.shadowTex = shadowTex;
    this.shadowFbo = shadowFbo;
    this.count(this.pack.vertices.byteLength + this.pack.indices.byteLength + this.pack.skinVertices.byteLength + this.pack.skinIndices.byteLength);
  }

  // ------------------------------------------------------------ GPU helpers

  private buffer(target: number, data: ArrayBufferView): WebGLBuffer {
    const gl = this.gl;
    const b = gl.createBuffer();
    if (!b) throw new Error("WebGL: cannot create a buffer");
    gl.bindBuffer(target, b);
    gl.bufferData(target, data, gl.STATIC_DRAW);
    return b;
  }

  private pointVertices(stride: number): void {
    const gl = this.gl;
    const at = (loc: number, size: number, type: number, norm: boolean, off: number): void => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, norm, stride, off);
    };
    at(0, 3, gl.SHORT, false, 0);
    at(1, 4, gl.BYTE, true, 8);
    at(2, 2, gl.SHORT, false, 12);
    at(3, 4, gl.UNSIGNED_BYTE, false, 16);
    at(4, 4, gl.UNSIGNED_BYTE, true, 20);
  }

  private pointInstances(first: number): void {
    const gl = this.gl;
    const o = first * REC_BYTES;
    gl.vertexAttribPointer(5, 4, gl.FLOAT, false, REC_BYTES, o);
    gl.vertexAttribPointer(6, 4, gl.SHORT, true, REC_BYTES, o + 16);
    gl.vertexAttribPointer(7, 4, gl.FLOAT, false, REC_BYTES, o + 24);
    gl.vertexAttribPointer(8, 4, gl.UNSIGNED_BYTE, true, REC_BYTES, o + 40);
    gl.vertexAttribPointer(9, 4, gl.UNSIGNED_BYTE, true, REC_BYTES, o + 44);
  }

  private instanceVao(ibo: WebGLBuffer): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error("WebGL: cannot create a vertex array");
    this.st.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    this.pointVertices(VERTEX_STRIDE);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ebo);
    gl.bindBuffer(gl.ARRAY_BUFFER, ibo);
    for (let l = 5; l <= 9; l++) {
      gl.enableVertexAttribArray(l);
      gl.vertexAttribDivisor(l, 1);
    }
    this.pointInstances(0);
    return vao;
  }

  private makeSkinVao(): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error("WebGL: cannot create a vertex array");
    this.st.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.skinVbo);
    this.pointVertices(SKIN_STRIDE);
    gl.enableVertexAttribArray(10);
    gl.vertexAttribPointer(10, 4, gl.UNSIGNED_BYTE, false, SKIN_STRIDE, 24);
    gl.enableVertexAttribArray(11);
    gl.vertexAttribPointer(11, 4, gl.UNSIGNED_BYTE, true, SKIN_STRIDE, 28);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.skinEbo);
    return vao;
  }

  private count(bytes: number): void {
    this.bytes += bytes;
    this.st.stats.textureBytes += bytes;
  }

  private track(t: WebGLTexture | null, bytes: number): WebGLTexture {
    if (!t) throw new Error("WebGL: cannot create a texture");
    this.textures.push(t);
    this.count(bytes);
    return t;
  }

  private anisotropy(target: number): void {
    const gl = this.gl;
    const ext = gl.getExtension("EXT_texture_filter_anisotropic");
    if (ext) gl.texParameterf(target, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number));
  }

  private image(unit: number, src: ImageBitmap): WebGLTexture {
    const gl = this.gl;
    const t = this.track(gl.createTexture(), Math.round(src.width * src.height * 4 * 1.33));
    this.st.editTarget(unit, gl.TEXTURE_2D, t);
    const levels = 1 + Math.floor(Math.log2(Math.max(src.width, src.height)));
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, src.width, src.height);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.anisotropy(gl.TEXTURE_2D);
    return t;
  }

  /** What glossy surfaces reflect: a generic neon street canyon in four masks, tinted per palette in the shader. */
  private bakeEnv(): WebGLTexture {
    const gl = this.gl;
    const st = this.st;
    const w = 512;
    const h = 256;
    const t = this.track(gl.createTexture(), Math.round(w * h * 4 * 1.33));
    st.editTarget(UNIT_ENV, gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 8, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const prog = this.rc.programs.create("g3-env", FULLSCREEN_VS, ENV_FS);
    const fbo = gl.createFramebuffer();
    st.bindFramebuffer(fbo, w, h);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    st.setBlend(Blend.NONE);
    prog.use();
    st.drawFullscreen();
    if (fbo) {
      st.bindFramebuffer(null, 1, 1);
      gl.deleteFramebuffer(fbo);
    }
    prog.dispose();
    st.editTarget(UNIT_ENV, gl.TEXTURE_2D, t);
    gl.generateMipmap(gl.TEXTURE_2D);
    return t;
  }

  private materialArray(unit: number, size: number): WebGLTexture {
    const gl = this.gl;
    const n = MATERIALS.length;
    const t = this.track(gl.createTexture(), materialBytes(size));
    this.st.editTarget(unit, gl.TEXTURE_2D_ARRAY, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.log2(size) + 1, gl.RGBA8, size, size, n);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
    this.anisotropy(gl.TEXTURE_2D_ARRAY);
    return t;
  }

  /** Finish the two arrays (mip chains) and draw with them from now on; the ones they replace are freed. */
  private useMaterials(a: WebGLTexture, b: WebGLTexture, size: number): void {
    const gl = this.gl;
    const st = this.st;
    for (const old of [this.matA, this.matB]) {
      if (!old) continue;
      st.unbindTexture(old);
      gl.deleteTexture(old);
      this.textures.splice(this.textures.indexOf(old), 1);
      this.count(-materialBytes(this.matSize));
    }
    st.editTarget(UNIT_MAT_A, gl.TEXTURE_2D_ARRAY, a);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    st.editTarget(UNIT_MAT_B, gl.TEXTURE_2D_ARRAY, b);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    this.matA = a;
    this.matB = b;
    this.matSize = size;
  }

  /** On "high" with the half-size sheets of "low": `bakeMaterials` wants the decoded sheets again. */
  get coarse(): boolean {
    return this.quality === "high" && this.matSize < MAT_SIZE.high;
  }

  /** Step down to "low": the second mip level is the half-size sheet. */
  private halveMaterials(): void {
    const gl = this.gl;
    const st = this.st;
    const size = MAT_SIZE.low;
    const fbo = gl.createFramebuffer();
    st.bindFramebuffer(fbo, size, size);
    const half = (unit: number, from: WebGLTexture | null): WebGLTexture => {
      const t = this.materialArray(unit, size);
      for (let i = 0; i < MATERIALS.length; i++) {
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, from, 1, i);
        gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, 0, 0, size, size);
      }
      return t;
    };
    const a = half(UNIT_MAT_A, this.matA);
    const b = half(UNIT_MAT_B, this.matB);
    st.bindFramebuffer(null, 1, 1);
    gl.deleteFramebuffer(fbo);
    this.useMaterials(a, b, size);
  }

  /** Unpack the material sheets (see MATERIAL_FS) into two mipmapped array textures, in the size the quality asks for. */
  bakeMaterials(sheets: readonly ImageBitmap[]): void {
    const gl = this.gl;
    const st = this.st;
    const size = MAT_SIZE[this.quality];
    const a = this.materialArray(UNIT_MAT_A, size);
    const b = this.materialArray(UNIT_MAT_B, size);
    const prog = this.rc.programs.create("g3-material", FULLSCREEN_VS, MATERIAL_FS);
    prog.sampler("uSrc", 0);
    const fbo = gl.createFramebuffer();
    st.setBlend(Blend.NONE);
    for (let i = 0; i < MATERIALS.length; i++) {
      const img = sheets[Math.min(i, sheets.length - 1)];
      const src = gl.createTexture();
      if (!src) throw new Error("WebGL: cannot create a texture");
      st.bindForEdit(src);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, img.width, img.height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, img);
      st.bindFramebuffer(fbo, size, size);
      for (let k = 0; k < 2; k++) {
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, k === 0 ? a : b, 0, i);
        prog.u1f("uPart", k);
        st.bindTexture(0, src);
        st.drawFullscreen();
      }
      st.unbindTexture(src);
      gl.deleteTexture(src);
    }
    st.bindFramebuffer(null, 1, 1);
    if (fbo) gl.deleteFramebuffer(fbo);
    prog.dispose();
    this.useMaterials(a, b, size);
  }

  /**
   * Compile everything the scene can draw with, so that a driver that refuses a shader says so before the scene
   * is shown, and so that a step down from "high" does not compile in the middle of the game.
   */
  warm(): void {
    if (this.quality === "high") {
      this.program("static", true);
      this.program("skin", true);
      this.program("static-depth");
      this.program("skin-depth");
    }
    this.program("static", false);
    this.program("skin", false);
    this.program("skin-outline");
  }

  private program(name: "static" | "skin" | "skin-outline" | "static-depth" | "skin-depth", high = this.quality === "high"): Program {
    const depth = name.endsWith("depth");
    const outline = name === "skin-outline";
    const key = depth || outline ? name : `${name}-${high ? "high" : "low"}`;
    let p = this.programs.get(key);
    if (p) return p;
    const gl = this.gl;
    p = this.rc.programs.create(`g3-${key}`, MESH_VS, depth ? DEPTH_FS : outline ? OUTLINE_FS : MESH_FS, {
      SKIN: name.startsWith("skin"),
      DEPTH: depth,
      OUTLINE: outline,
      HIGH: high && !depth && !outline,
    });
    const block = gl.getUniformBlockIndex(p.handle, "Scene3");
    if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(p.handle, block, SCENE_BINDING);
    if (!depth && !outline) {
      p.sampler("uMatA", UNIT_MAT_A);
      p.sampler("uMatB", UNIT_MAT_B);
      p.sampler("uShadowTex", UNIT_SHADOW);
      p.sampler("uEnvTex", UNIT_ENV);
      p.sampler("uLightData", UNIT_LIGHTS);
      p.sampler("uLightGrid", UNIT_GRID);
      p.sampler("uAtlas", UNIT_ATLAS);
      p.sampler("uRooms", UNIT_ROOMS);
    }
    this.programs.set(key, p);
    return p;
  }

  // ------------------------------------------------------------ level data

  clearStatic(): void {
    const gl = this.gl;
    for (const s of this.sets) {
      this.st.forgetVertexArray(s.vao);
      gl.deleteVertexArray(s.vao);
      gl.deleteBuffer(s.ibo);
    }
    this.sets.length = 0;
  }

  addStatic(b: StaticBuilder): void {
    if (b.size === 0) return;
    const { data, runs } = b.build();
    const ibo = this.buffer(this.gl.ARRAY_BUFFER, data);
    this.sets.push({
      vao: this.instanceVao(ibo),
      ibo,
      data,
      runs,
      zNear: b.opts.zNear ?? 0,
      zFar: b.opts.zFar,
      shadows: b.opts.shadows === true,
      highOnly: b.opts.highOnly === true,
      far: b.opts.far === true,
    });
  }

  setQuality(q: Quality): void {
    this.quality = q;
    this.lights.setCap(q === "high" ? MAX_PER_CELL : 5);
    if (this.matSize > MAT_SIZE[q]) this.halveMaterials();
  }

  // ------------------------------------------------------------ frame

  begin(f: FrameCtx, swayX = 0, swayY = 0): void {
    this.cam.update(f.view, swayX, swayY);
    this.lights.begin(this.cam);
    this.dyn.begin();
    this.skins.length = 0;
  }

  /** One dynamic instance this frame, rotated about the vertical (yaw), then lateral (pitch) and view (roll) axes. */
  instance(mesh: number, x: number, y: number, z: number, scale: number, yaw: number, pitch: number, roll: number, glow: number, gain: number, tint = 0xffffff, seed = 0.5, flicker = 0): void {
    const cy = Math.cos(yaw * 0.5);
    const sy = Math.sin(yaw * 0.5);
    const cx = Math.cos(pitch * 0.5);
    const sx = Math.sin(pitch * 0.5);
    const cz = Math.cos(roll * 0.5);
    const sz = Math.sin(roll * 0.5);
    // q = roll * pitch * yaw (yaw applied first)
    const ax = sx * cy;
    const ay = cx * sy;
    const az = sx * sy;
    const aw = cx * cy;
    this.dyn.push(mesh, x, y, z, seed, cz * ax - sz * ay, cz * ay + sz * ax, cz * az + sz * aw, cz * aw - sz * az, scale, scale, scale, gain, tint, 1, glow, flicker);
  }

  /** One dynamic instance with a free rotation. */
  quat(mesh: number, x: number, y: number, z: number, qx: number, qy: number, qz: number, qw: number, scale: number, glow: number, gain: number): void {
    this.dyn.push(mesh, x, y, z, 0.5, qx, qy, qz, qw, scale, scale, scale, gain, 0xffffff, 1, glow, 0);
  }

  /** One dynamic instance with a free scale and only a yaw. */
  stretched(mesh: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number, glow: number, gain: number, tint = 0xffffff, seed = 0.5): void {
    this.dyn.push(mesh, x, y, z, seed, 0, Math.sin(yaw * 0.5), 0, Math.cos(yaw * 0.5), sx, sy, sz, gain, tint, 1, glow, 0);
  }

  skin(d: SkinDraw): void {
    if (this.skinVao) this.skins.push(d);
  }

  private slot(i: number, v: ArrayLike<number>, w: number): void {
    const o = i * 4;
    this.block[o] = v[0];
    this.block[o + 1] = v[1];
    this.block[o + 2] = v[2];
    this.block[o + 3] = w;
  }

  private vec(i: number, x: number, y: number, z: number, w: number): void {
    const o = i * 4;
    this.block[o] = x;
    this.block[o + 1] = y;
    this.block[o + 2] = z;
    this.block[o + 3] = w;
  }

  /** Light-space matrices: an orthographic box around the visible play plane, snapped to whole texels. */
  private updateShadow(): void {
    const c = this.cam;
    const k = this.look.keyDir;
    // Basis: d towards the light, u right, v down.
    let ux = k[2];
    let uz = -k[0];
    const ul = Math.hypot(ux, uz) || 1;
    ux /= ul;
    uz /= ul;
    const vx = k[1] * uz;
    const vy = k[2] * ux - k[0] * uz;
    const vz = -k[1] * ux;
    const half = Math.max(520, Math.min(1500, Math.max(c.halfW + 160, c.halfH + 220)));
    const texel = (half * 2) / SHADOW_SIZE;
    // World coordinates of the centre in light space, snapped; the matrix takes camera-relative positions.
    const cu = c.cx * ux;
    const cv = c.cx * vx + c.cy * vy;
    const ou = cu - Math.round(cu / texel) * texel;
    const ov = cv - Math.round(cv / texel) * texel;
    const zShift = -110;
    const pu = zShift * uz;
    const pv = zShift * vz;
    const pd = zShift * k[2];
    const range = 1500;
    const m = this.shadowClip;
    // clip = R * rel + t, column-major
    m[0] = ux / half;
    m[4] = 0;
    m[8] = uz / half;
    m[12] = (ou - pu) / half;
    m[1] = vx / half;
    m[5] = vy / half;
    m[9] = vz / half;
    m[13] = (ov - pv) / half;
    m[2] = -k[0] / range;
    m[6] = -k[1] / range;
    m[10] = -k[2] / range;
    m[14] = pd / range;
    m[3] = 0;
    m[7] = 0;
    m[11] = 0;
    m[15] = 1;
    const s = S_SHADOW * 4;
    for (let col = 0; col < 4; col++) {
      for (let row = 0; row < 3; row++) this.block[s + col * 4 + row] = m[col * 4 + row] * 0.5 + (col === 3 ? 0.5 : 0);
      this.block[s + col * 4 + 3] = col === 3 ? 1 : 0;
    }
  }

  finish(f: FrameCtx): void {
    const gl = this.gl;
    const c = this.cam;
    const l = this.look;
    this.lights.upload();
    this.dyn.finish();
    if (this.dyn.count > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynIbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.dyn.data, 0, this.dyn.count * REC_FLOATS);
    }
    this.vec(0, c.sx, c.sy, c.ox, c.oy);
    this.vec(1, c.cx, c.cy, c.dist, f.time);
    this.vec(2, c.eyeX, c.eyeY, c.a, c.b);
    this.slot(3, l.keyDir, l.shadow);
    this.slot(4, l.keyCol, l.wet);
    this.slot(5, l.rimDir, l.rain);
    this.slot(6, l.rimCol, l.lightning);
    this.slot(7, l.sky, l.exposure);
    this.slot(8, l.horizon, l.windows);
    this.slot(9, l.ground, l.streetY);
    this.slot(10, l.fogLow, l.fogDensity);
    this.slot(11, l.fogHigh, l.groundFog);
    this.vec(12, this.lights.gx, this.lights.gy, 1 / CELL, this.lights.perCell);
    for (let i = 0; i < SLOTS; i++) this.slot(S_SLOTS + i, l.slots[i], 1);
    this.updateShadow();
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.blockBuf);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.block);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, SCENE_BINDING, this.blockBuf);
  }

  /** Issue every static run whose x range touches [min, max] (at the set's depths), then the dynamic runs. */
  private drawInstances(shadowPass: boolean): void {
    const st = this.st;
    const pack = this.pack;
    const high = this.quality === "high";
    const c = this.cam;
    for (const s of this.sets) {
      if (s.highOnly && !high) continue;
      if (shadowPass && !s.shadows) continue;
      const pad = shadowPass ? 260 : 0;
      const min = Math.min(c.minX(s.zNear), c.minX(s.zFar)) - pad;
      const max = Math.max(c.maxX(s.zNear), c.maxX(s.zFar)) + pad;
      const minY = Math.min(c.minY(s.zNear), c.minY(s.zFar)) - pad * 2;
      const maxY = Math.max(c.maxY(s.zNear), c.maxY(s.zFar)) + pad;
      const eye = c.cx + c.eyeX;
      let bound = false;
      for (const run of s.runs) {
        if (run.bottom < minY || run.top > maxY) continue;
        const from = run.side < 0 && !shadowPass ? Math.max(min - run.right, eye) : min - run.right;
        const to = run.side > 0 && !shadowPass ? Math.min(max + run.left, eye) : max + run.left;
        const lo = lower(s.data, run.first, run.first + run.count, from);
        const hi = lower(s.data, lo, run.first + run.count, to);
        if (hi <= lo) continue;
        if (!bound) {
          st.bindVertexArray(s.vao);
          this.gl.bindBuffer(this.gl.ARRAY_BUFFER, s.ibo);
          bound = true;
        }
        this.pointInstances(lo);
        // Far twins for the block across the street, shadows and 'low'; what has none drops its fittings instead.
        const id = s.far || shadowPass || !high ? pack.far[run.mesh] : run.mesh;
        const m = pack.meshes[id];
        const lite = shadowPass || (!high && id === run.mesh);
        st.drawElementsInstanced32(lite ? (m.lite ?? m.count) : m.count, m.first, hi - lo);
      }
    }
    if (this.dyn.runs > 0) {
      st.bindVertexArray(this.dynVao);
      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.dynIbo);
      for (let r = 0; r < this.dyn.runs; r++) {
        this.pointInstances(this.dyn.runFirst[r]);
        const id = this.dyn.runMesh[r];
        const m = pack.meshes[id];
        st.drawElementsInstanced32(shadowPass || !high || this.remote[id] ? (m.lite ?? m.count) : m.count, m.first, this.dyn.runCount[r]);
      }
    }
  }

  /** A hot contour around the bodies that ask for one (`outline` > 0): readable in front of anything, at any size. */
  private drawOutlines(): void {
    const gl = this.gl;
    let p: Program | null = null;
    for (const s of this.skins) {
      if (!(s.outline > 0)) continue;
      if (!p) {
        p = this.program("skin-outline");
        p.use();
        gl.cullFace(gl.FRONT);
      }
      const loc = p.loc("uBones[0]") ?? p.loc("uBones");
      if (loc) gl.uniform4fv(loc, s.bones, 0, Math.min(MAX_BONES, s.boneCount) * 8);
      p.u4f("uSkinGlow", s.outlineColor[0], s.outlineColor[1], s.outlineColor[2], s.outlineColor[3]);
      p.u1f("uWidth", s.outline);
      this.st.bindVertexArray(this.skinVao);
      const m = this.pack.meshes[this.quality !== "high" ? s.lod : s.mesh];
      this.st.drawElementsInstanced32(m.count, m.first, 1);
    }
    if (p) gl.cullFace(gl.BACK);
  }

  private drawSkins(p: Program, depth: boolean): void {
    const st = this.st;
    for (const s of this.skins) {
      const loc = p.loc("uBones[0]") ?? p.loc("uBones");
      p.use();
      if (loc) this.gl.uniform4fv(loc, s.bones, 0, Math.min(MAX_BONES, s.boneCount) * 8);
      if (!depth) {
        p.u4f("uSkinTint", s.tint[0], s.tint[1], s.tint[2], s.tint[3]);
        p.u1f("uDither", this.samples > 0 ? 0 : 1);
        p.u4f("uSkinGlow", s.glow[0], s.glow[1], s.glow[2], s.glow[3]);
      }
      st.bindVertexArray(this.skinVao);
      const m = this.pack.meshes[depth || this.quality !== "high" ? s.lod : s.mesh];
      st.drawElementsInstanced32(m.count, m.first, 1);
    }
  }

  private allocateShadow(size: number): void {
    if (this.shadowSize === size) return;
    const gl = this.gl;
    this.st.stats.targetBytes += (size * size - this.shadowSize * this.shadowSize) * 4;
    this.shadowSize = size;
    this.st.editTarget(UNIT_SHADOW, gl.TEXTURE_2D, this.shadowTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    this.st.bindFramebuffer(this.shadowFbo, size, size);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
  }

  renderShadows(): void {
    // The sampler needs a depth texture behind it on every quality level; 'low' keeps a token one.
    this.allocateShadow(this.quality === "high" ? SHADOW_SIZE : 16);
    if (this.quality !== "high") return;
    const gl = this.gl;
    const st = this.st;
    st.bindFramebuffer(this.shadowFbo, this.shadowSize, this.shadowSize);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(gl.LEQUAL);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.6, 2);
    st.setBlend(Blend.NONE);
    this.matrix(this.program("static-depth"));
    this.drawInstances(true);
    if (this.skins.length > 0) {
      const p = this.program("skin-depth");
      this.matrix(p);
      this.drawSkins(p, true);
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
  }

  private matrix(p: Program): void {
    p.use();
    const l = p.loc("uShadowClip");
    if (l) this.gl.uniformMatrix4fv(l, false, this.shadowClip);
  }

  private allocateTarget(w: number, h: number, samples: number, post: Post): void {
    if (w === this.targetW && h === this.targetH && samples === this.samples && this.fbo) return;
    const gl = this.gl;
    const st = this.st;
    this.dropTarget(post);
    this.targetW = w;
    this.targetH = h;
    this.samples = samples;
    const depth = gl.createRenderbuffer();
    this.depthRb = depth;
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    if (samples > 0) {
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
      const color = gl.createRenderbuffer();
      this.colorRb = color;
      gl.bindRenderbuffer(gl.RENDERBUFFER, color);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, st.caps.hdr ? gl.RGBA16F : gl.RGBA8, w, h);
      this.fbo = gl.createFramebuffer();
      st.bindFramebuffer(this.fbo, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) {
        this.noMsaa = true;
        this.allocateTarget(w, h, 0, post);
        return;
      }
      this.targetBytes = w * h * samples * ((st.caps.hdr ? 8 : 4) + 4);
    } else {
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      this.fbo = gl.createFramebuffer();
      st.bindFramebuffer(this.fbo, w, h);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, post.sceneTexture, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      this.targetBytes = w * h * 4;
    }
    st.stats.targetBytes += this.targetBytes;
  }

  private noMsaa = false;

  private dropTarget(post: Post | null): void {
    const gl = this.gl;
    if (this.fbo) {
      this.st.forgetFramebuffer(this.fbo);
      gl.deleteFramebuffer(this.fbo);
      if (post) post.bindScene();
    }
    if (this.colorRb) gl.deleteRenderbuffer(this.colorRb);
    if (this.depthRb) gl.deleteRenderbuffer(this.depthRb);
    this.fbo = null;
    this.colorRb = null;
    this.depthRb = null;
    this.st.stats.targetBytes -= this.targetBytes;
    this.targetBytes = 0;
  }

  /** Bind and clear the 3D target. `phone`: a small screen, antialiased on "low" as well. */
  beginTarget(post: Post, phone = false): void {
    const gl = this.gl;
    const want = (this.quality === "high" || phone) && !this.noMsaa ? this.maxSamples() : 0;
    // The scene texture is recreated by a resize: without MSAA the attachment has to follow it.
    if (want === 0 && this.attached !== post.sceneTexture) {
      this.dropTarget(post);
      this.attached = post.sceneTexture;
    }
    this.allocateTarget(post.sceneWidth, post.sceneHeight, want, post);
    this.st.bindFramebuffer(this.fbo, this.targetW, this.targetH);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.depthMask(false);
    this.st.setBlend(Blend.PREMULT);
  }

  private attached: WebGLTexture | null = null;
  private samplesCap = -1;

  private maxSamples(): number {
    if (this.samplesCap < 0) {
      const gl = this.gl;
      const list = gl.getInternalformatParameter(gl.RENDERBUFFER, this.st.caps.hdr ? gl.RGBA16F : gl.RGBA8, gl.SAMPLES) as Int32Array | null;
      let best = 0;
      if (list) for (const s of list) if (s <= 4 && s > best) best = s;
      this.samplesCap = best > 1 ? best : 0;
    }
    return this.samplesCap;
  }

  draw(): void {
    const gl = this.gl;
    const st = this.st;
    st.flush();
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.depthMask(true);
    gl.depthFunc(gl.LEQUAL);
    st.setBlend(Blend.NONE);
    st.bindTarget(UNIT_MAT_A, gl.TEXTURE_2D_ARRAY, this.matA);
    st.bindTarget(UNIT_MAT_B, gl.TEXTURE_2D_ARRAY, this.matB);
    st.bindTarget(UNIT_SHADOW, gl.TEXTURE_2D, this.shadowTex);
    st.bindTarget(UNIT_ENV, gl.TEXTURE_2D, this.env);
    st.bindTarget(UNIT_ATLAS, gl.TEXTURE_2D, this.atlas);
    st.bindTarget(UNIT_ROOMS, gl.TEXTURE_2D, this.rooms);
    this.lights.bind();
    this.program("static").use();
    this.drawInstances(false);
    if (this.skins.length > 0) {
      // Ghosts write their opacity as alpha: coverage turns it into real translucency on the multisampled target.
      if (this.samples > 0) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      this.drawSkins(this.program("skin"), false);
      if (this.samples > 0) gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      this.drawOutlines();
    }
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
  }

  /** Bring the picture into the 2D scene target and leave that bound. */
  resolve(post: Post): void {
    const gl = this.gl;
    const st = this.st;
    st.flush();
    if (this.samples > 0) {
      const w = this.targetW;
      const h = this.targetH;
      post.bindScene();
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, st.framebuffer);
    } else {
      gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
      post.bindScene();
    }
    st.setBlend(Blend.PREMULT);
  }

  dispose(): void {
    const gl = this.gl;
    const st = this.st;
    this.clearStatic();
    this.dropTarget(null);
    this.lights.dispose();
    this.count(-this.bytes);
    st.stats.targetBytes -= this.shadowSize * this.shadowSize * 4;
    for (const p of this.programs.values()) p.dispose();
    this.programs.clear();
    for (const t of [...this.textures, this.shadowTex]) {
      st.unbindTexture(t);
      gl.deleteTexture(t);
    }
    st.forgetFramebuffer(this.shadowFbo);
    gl.deleteFramebuffer(this.shadowFbo);
    st.forgetVertexArray(this.dynVao);
    gl.deleteVertexArray(this.dynVao);
    if (this.skinVao) {
      st.forgetVertexArray(this.skinVao);
      gl.deleteVertexArray(this.skinVao);
    }
    for (const b of [this.vbo, this.ebo, this.dynIbo, this.skinVbo, this.skinEbo, this.blockBuf]) if (b) gl.deleteBuffer(b);
  }
}

/** GPU bytes of one material array, mip chain included. */
function materialBytes(size: number): number {
  return Math.round(size * size * 4 * MATERIALS.length * 1.33);
}

/** First record in [lo, hi) whose x is >= v (records sorted by x). */
function lower(data: Float32Array, lo: number, hi: number, v: number): number {
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (data[mid * REC_FLOATS] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
