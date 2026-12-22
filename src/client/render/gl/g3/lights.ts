/**
 * Local lights of the 3D scene and the screen-space-free grid the shader reads
 * them from.
 *
 * The course is a long thin strip, so lights are binned on the play plane: a
 * GRID_W x GRID_H grid of CELL-unit cells centred on the camera, each holding
 * the indices of the strongest lights that reach it. A fragment looks up its
 * cell and loops over at most MAX_PER_CELL lights, however many are on screen.
 *
 * Per-frame use (allocation-free):
 *   lights.begin(cam)
 *   lights.point(x, y, z, radius, color, intensity)
 *   lights.line(x0, y0, z0, x1, y1, z1, radius, color, intensity)   tubes, roof edges, screens
 *   lights.upload()
 *
 * Static lights (signs, lamps) are registered once per level in a LightSet
 * sorted by x; `addSet` feeds the visible ones.
 */
import type { GLState } from "../core/context";
import type { Rgb } from "../theme";
import type { Camera3 } from "./camera";

export const MAX_LIGHTS3 = 160;
const FAR_LIGHT_Z = -540;
export const GRID_W = 32;
export const GRID_H = 16;
export const CELL = 128;
export const MAX_PER_CELL = 12;
/** RGBA32F texels per light: a.xyz + radius, b.xyz + kind, linear rgb * intensity. */
const TEXELS = 3;
export const UNIT_LIGHTS = 12;
export const UNIT_GRID = 13;

function toLinear(v: number): number {
  return Math.pow(v, 2.2);
}

/** Static lights of a level, sorted by x. */
export class LightSet {
  private readonly rows: number[][] = [];
  data = new Float32Array(0);
  count = 0;
  /** Widest reach of any light in the set (for the range search). */
  reach = 0;
  /** The largest radius of the set. */
  maxRadius = 0;

  add(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, radius: number, c: Rgb, intensity: number, flicker = 0): void {
    this.rows.push([x0, y0, z0, radius, x1, y1, z1, c.r, c.g, c.b, intensity, flicker]);
  }

  finish(): void {
    this.rows.sort((a, b) => a[0] - b[0]);
    this.count = this.rows.length;
    this.data = new Float32Array(this.count * 12);
    this.reach = 0;
    this.maxRadius = 0;
    this.rows.forEach((r, i) => {
      this.data.set(r, i * 12);
      this.maxRadius = Math.max(this.maxRadius, r[3]);
      this.reach = Math.max(this.reach, r[3] + Math.abs(r[4] - r[0]));
    });
    this.rows.length = 0;
  }
}

export class Lights3 {
  count = 0;
  private readonly data = new Float32Array(MAX_LIGHTS3 * TEXELS * 4);
  private readonly score = new Float32Array(GRID_W * GRID_H * MAX_PER_CELL);
  private readonly cells = new Uint8Array(GRID_W * GRID_H * MAX_PER_CELL);
  private readonly fill = new Uint8Array(GRID_W * GRID_H);
  private readonly lightTex: WebGLTexture;
  private readonly gridTex: WebGLTexture;
  private cap = MAX_PER_CELL;
  /** Grid origin (world units). */
  gx = 0;
  gy = 0;

  constructor(private readonly st: GLState) {
    const gl = st.gl;
    this.lightTex = this.make(UNIT_LIGHTS, gl.RGBA32F, TEXELS, MAX_LIGHTS3);
    this.gridTex = this.make(UNIT_GRID, gl.R8UI, MAX_PER_CELL * GRID_W, GRID_H);
  }

  private make(unit: number, format: number, w: number, h: number): WebGLTexture {
    const gl = this.st.gl;
    const t = gl.createTexture();
    if (!t) throw new Error("WebGL: cannot create a light texture");
    this.st.editTarget(unit, gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  setCap(n: number): void {
    this.cap = Math.max(1, Math.min(MAX_PER_CELL, n));
  }

  get perCell(): number {
    return this.cap;
  }

  begin(cam: Camera3): void {
    this.count = 0;
    this.fill.fill(0);
    this.gx = Math.floor((cam.cx - (GRID_W * CELL) / 2) / CELL) * CELL;
    this.gy = Math.floor((cam.cy - (GRID_H * CELL) / 2) / CELL) * CELL;
  }

  point(x: number, y: number, z: number, radius: number, c: Rgb, intensity: number): void {
    this.line(x, y, z, x, y, z, radius, c, intensity);
  }

  line(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, radius: number, c: Rgb, intensity: number): void {
    this.add(x0, y0, z0, x1, y1, z1, radius, c.r, c.g, c.b, intensity);
  }

  add(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, radius: number, r: number, g: number, b: number, k: number): void {
    if (this.count >= MAX_LIGHTS3 || k <= 0.002) return;
    const minX = Math.min(x0, x1) - radius;
    const maxX = Math.max(x0, x1) + radius;
    const minY = Math.min(y0, y1) - radius;
    const maxY = Math.max(y0, y1) + radius;
    const c0 = Math.max(0, Math.floor((minX - this.gx) / CELL));
    const c1 = Math.min(GRID_W - 1, Math.floor((maxX - this.gx) / CELL));
    const r0 = Math.max(0, Math.floor((minY - this.gy) / CELL));
    const r1 = Math.min(GRID_H - 1, Math.floor((maxY - this.gy) / CELL));
    if (c0 > c1 || r0 > r1) return;
    const id = this.count++;
    const o = id * TEXELS * 4;
    const d = this.data;
    d[o] = x0;
    d[o + 1] = y0;
    d[o + 2] = z0;
    d[o + 3] = radius;
    d[o + 4] = x1;
    d[o + 5] = y1;
    d[o + 6] = z1;
    d[o + 7] = x0 === x1 && y0 === y1 && z0 === z1 ? 0 : 1;
    d[o + 8] = toLinear(r) * k;
    d[o + 9] = toLinear(g) * k;
    d[o + 10] = toLinear(b) * k;
    d[o + 11] = 0;
    const power = (d[o + 8] + d[o + 9] + d[o + 10]) * radius;
    for (let row = r0; row <= r1; row++) {
      const cy = this.gy + (row + 0.5) * CELL;
      const dy = cy < Math.min(y0, y1) ? Math.min(y0, y1) - cy : cy > Math.max(y0, y1) ? cy - Math.max(y0, y1) : 0;
      for (let col = c0; col <= c1; col++) {
        const cx = this.gx + (col + 0.5) * CELL;
        const dx = cx < Math.min(x0, x1) ? Math.min(x0, x1) - cx : cx > Math.max(x0, x1) ? cx - Math.max(x0, x1) : 0;
        this.insert(row * GRID_W + col, id, power / (60 + Math.sqrt(dx * dx + dy * dy)));
      }
    }
  }

  /** Keep the cell's strongest `cap` lights, strongest first. */
  private insert(cell: number, id: number, score: number): void {
    const base = cell * MAX_PER_CELL;
    let n = this.fill[cell];
    if (n === this.cap) {
      if (this.score[base + n - 1] >= score) return;
      n--;
    } else {
      this.fill[cell]++;
    }
    let i = n;
    while (i > 0 && this.score[base + i - 1] < score) {
      this.score[base + i] = this.score[base + i - 1];
      this.cells[base + i] = this.cells[base + i - 1];
      i--;
    }
    this.score[base + i] = score;
    this.cells[base + i] = id;
  }

  /** Register the lights of a level set that reach the visible range; `t` drives the flicker of buzzing ones. */
  addSet(set: LightSet, cam: Camera3, t: number): void {
    const d = set.data;
    // As deep as the signs across the street, and early enough for a light whose pool comes into view first.
    const min = cam.minX(FAR_LIGHT_Z, set.reach);
    const max = cam.maxX(FAR_LIGHT_Z, set.maxRadius);
    let lo = 0;
    let hi = set.count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (d[mid * 12] < min) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < set.count; i++) {
      const o = i * 12;
      if (d[o] > max) break;
      let k = d[o + 10];
      const f = d[o + 11];
      if (f > 0) {
        const n = Math.sin(t * (17 + f * 23) + f * 91) * Math.sin(t * (3.1 + f * 5) + f * 37);
        k *= n > 0.86 ? 0.35 : 1;
      }
      this.add(d[o], d[o + 1], d[o + 2], d[o + 4], d[o + 5], d[o + 6], d[o + 3], d[o + 7], d[o + 8], d[o + 9], k);
    }
  }

  upload(): void {
    const gl = this.st.gl;
    // Terminate short lists with 255.
    for (let c = 0; c < GRID_W * GRID_H; c++) {
      if (this.fill[c] < MAX_PER_CELL) this.cells[c * MAX_PER_CELL + this.fill[c]] = 255;
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (this.count > 0) {
      this.st.editTarget(UNIT_LIGHTS, gl.TEXTURE_2D, this.lightTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEXELS, this.count, gl.RGBA, gl.FLOAT, this.data);
    }
    this.st.editTarget(UNIT_GRID, gl.TEXTURE_2D, this.gridTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAX_PER_CELL * GRID_W, GRID_H, gl.RED_INTEGER, gl.UNSIGNED_BYTE, this.cells);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }

  bind(): void {
    const gl = this.st.gl;
    this.st.bindTarget(UNIT_LIGHTS, gl.TEXTURE_2D, this.lightTex);
    this.st.bindTarget(UNIT_GRID, gl.TEXTURE_2D, this.gridTex);
  }

  dispose(): void {
    const gl = this.st.gl;
    this.st.unbindTexture(this.lightTex);
    this.st.unbindTexture(this.gridTex);
    gl.deleteTexture(this.lightTex);
    gl.deleteTexture(this.gridTex);
  }
}
