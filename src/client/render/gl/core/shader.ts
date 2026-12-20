/**
 * Shader programs with a small include system.
 *
 *   const prog = rc.programs.create("sky", FULLSCREEN_VS, `
 *     #include <view>
 *     #include <noise>
 *     #include <scene_out>
 *     in vec2 vUv; out vec4 fragColor;
 *     void main() { ... fragColor = sceneOut(vec4(rgb, 1.0)); }`);
 *
 * Sources are written without `#version` / `precision`: `buildSource` adds
 * them, the stage define (VERTEX or FRAGMENT), `HDR` when the scene target is
 * float, LIGHT_RANGE and the caller's defines. `#include <name>` pulls a chunk
 * from chunks.ts (once per stage, recursively). Vertex inputs use explicit
 * `layout(location = n)`.
 *
 * After linking, the `Frame` uniform block (chunk `frame`) is bound to the
 * shared per-frame buffer and `uLightTex` (chunk `light`) to the light unit,
 * so those need no per-program work.
 */
import { CHUNKS } from "./chunks";
import { FRAME_BINDING, type GLState, LIGHT_UNIT } from "./context";

/** RGBA8 light buffers store light / LIGHT_RANGE_LDR, so light up to this level survives (more range = coarser steps). */
export const LIGHT_RANGE_LDR = 2;

const INCLUDE = /^[ \t]*#include[ \t]+<([\w-]+)>[ \t]*$/gm;

/** Expand `#include <chunk>` lines; each chunk lands once, at its first mention. */
export function resolveIncludes(src: string, chunks: Record<string, string> = CHUNKS, seen: Set<string> = new Set()): string {
  return src.replace(INCLUDE, (_line, name: string) => {
    if (seen.has(name)) return "";
    const chunk = chunks[name];
    if (chunk === undefined) throw new Error(`Unknown shader chunk <${name}>`);
    seen.add(name);
    return resolveIncludes(chunk, chunks, seen);
  });
}

export type Defines = Record<string, string | number | boolean>;

/** Full GLSL ES 3.00 source for one stage. */
export function buildSource(stage: "VERTEX" | "FRAGMENT", src: string, hdr: boolean, defines: Defines = {}): string {
  let head = `#version 300 es\n#define ${stage}\n`;
  if (hdr) head += "#define HDR\n";
  head += `#define LIGHT_RANGE ${hdr ? "1.0" : LIGHT_RANGE_LDR.toFixed(1)}\n`;
  for (const key of Object.keys(defines)) {
    const v = defines[key];
    if (v === false) continue;
    head += v === true ? `#define ${key}\n` : `#define ${key} ${v}\n`;
  }
  head += "precision highp float;\nprecision highp int;\nprecision highp sampler2D;\n";
  return head + resolveIncludes(src);
}

function numbered(src: string): string {
  return src
    .split("\n")
    .map((l, i) => `${String(i + 1).padStart(4)}  ${l}`)
    .join("\n");
}

function compile(gl: WebGL2RenderingContext, type: number, src: string, name: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error(`WebGL: cannot create a shader (${name})`);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  return sh;
}

export class Program {
  readonly handle: WebGLProgram;
  private readonly locs = new Map<string, WebGLUniformLocation | null>();

  constructor(
    private readonly st: GLState,
    readonly name: string,
    vertex: string,
    fragment: string,
    defines?: Defines,
  ) {
    const gl = st.gl;
    const hdr = st.caps.hdr;
    const vsSrc = buildSource("VERTEX", vertex, hdr, defines);
    const fsSrc = buildSource("FRAGMENT", fragment, hdr, defines);
    const vs = compile(gl, gl.VERTEX_SHADER, vsSrc, name);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc, name);
    const handle = gl.createProgram();
    if (!handle) throw new Error(`WebGL: cannot create a program (${name})`);
    gl.attachShader(handle, vs);
    gl.attachShader(handle, fs);
    gl.linkProgram(handle);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS) && !gl.isContextLost()) {
      const vlog = gl.getShaderInfoLog(vs) ?? "";
      const flog = gl.getShaderInfoLog(fs) ?? "";
      const plog = gl.getProgramInfoLog(handle) ?? "";
      const bad = !gl.getShaderParameter(vs, gl.COMPILE_STATUS) ? vsSrc : !gl.getShaderParameter(fs, gl.COMPILE_STATUS) ? fsSrc : "";
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteProgram(handle);
      throw new Error(`Shader "${name}" failed:\n${vlog}${flog}${plog}${bad ? `\n${numbered(bad)}` : ""}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    this.handle = handle;
    const block = gl.getUniformBlockIndex(handle, "Frame");
    if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(handle, block, FRAME_BINDING);
    this.sampler("uLightTex", LIGHT_UNIT);
  }

  /** Make current. Uniform setters do this themselves. */
  use(): this {
    this.st.useProgram(this.handle);
    return this;
  }

  /** Cached uniform location (null when the uniform is unused or optimized out). */
  loc(name: string): WebGLUniformLocation | null {
    let l = this.locs.get(name);
    if (l === undefined) {
      l = this.st.gl.getUniformLocation(this.handle, name);
      this.locs.set(name, l);
    }
    return l;
  }

  /**
   * Uniform setters flush the sprite batch first: quads already queued must be
   * drawn with the values that were current when they were submitted.
   */
  private prep(name: string): WebGLUniformLocation | null {
    const st = this.st;
    if (st.pending) st.pending.flush();
    st.useProgram(this.handle);
    return this.loc(name);
  }

  u1f(name: string, x: number): void {
    const l = this.prep(name);
    if (l) this.st.gl.uniform1f(l, x);
  }

  u2f(name: string, x: number, y: number): void {
    const l = this.prep(name);
    if (l) this.st.gl.uniform2f(l, x, y);
  }

  u3f(name: string, x: number, y: number, z: number): void {
    const l = this.prep(name);
    if (l) this.st.gl.uniform3f(l, x, y, z);
  }

  u4f(name: string, x: number, y: number, z: number, w: number): void {
    const l = this.prep(name);
    if (l) this.st.gl.uniform4f(l, x, y, z, w);
  }

  u1i(name: string, x: number): void {
    const l = this.prep(name);
    if (l) this.st.gl.uniform1i(l, x);
  }

  /** vec3 (or vec3 array) from a Float32Array, e.g. `Rgb.v`. */
  u3fv(name: string, v: Float32Array): void {
    const l = this.prep(name);
    if (l) this.st.gl.uniform3fv(l, v);
  }

  /** vec4 (or vec4 array) from a Float32Array, e.g. a View transform. */
  u4fv(name: string, v: Float32Array): void {
    const l = this.prep(name);
    if (l) this.st.gl.uniform4fv(l, v);
  }

  /** Point a sampler uniform at a texture unit (once, after creation). */
  sampler(name: string, unit: number): void {
    const l = this.prep(name);
    if (l) this.st.gl.uniform1i(l, unit);
  }

  dispose(): void {
    this.st.gl.deleteProgram(this.handle);
  }
}

/** `rc.programs`: the one place programs are created, so every shader gets the same header and chunks. */
export class Programs {
  constructor(private readonly st: GLState) {}

  create(name: string, vertex: string, fragment: string, defines?: Defines): Program {
    return new Program(this.st, name, vertex, fragment, defines);
  }
}
