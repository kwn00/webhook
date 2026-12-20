/**
 * Static and instanced geometry behind a vertex array object.
 *
 * Static mesh (uploaded once, e.g. at setLevel):
 *
 *   const mesh = new Mesh(st, { vertices: { data, stride: 12, attribs: [
 *     { loc: 0, size: 2, offset: 0 },
 *     { loc: 1, size: 4, offset: 8, type: gl.UNSIGNED_BYTE, normalized: true } ] } });
 *   prog.use(); mesh.draw();
 *
 * Instanced quads (omit `vertices`: a unit quad, corner in 0..1 at location 0):
 *
 *   const boxes = new Mesh(st, { instances: { data, stride: 24, attribs: [
 *     { loc: 1, size: 4, offset: 0 }, { loc: 2, size: 2, offset: 16 } ] } });
 *   boxes.drawInstanced(count, first);   // a sub-range: sort instances by x, draw the visible span
 *
 * Attribute locations are the `layout(location = n)` of the vertex shader.
 * Float and normalized-integer attributes only. Draws go through GLState, so
 * the sprite batch is flushed first and the draw is counted.
 */
import type { GLState } from "./context";

export type BufferData = Float32Array | Uint32Array | Int32Array | Uint16Array | Int16Array | Uint8Array | Int8Array;

export interface Attrib {
  /** `layout(location = loc)` in the vertex shader. */
  loc: number;
  /** Components (1..4). */
  size: number;
  /** Byte offset inside one vertex / instance record. */
  offset: number;
  /** GL component type; default FLOAT. */
  type?: number;
  /** Map integer components to 0..1 / -1..1. */
  normalized?: boolean;
}

export interface MeshDesc {
  /** Per-vertex stream. Omitted: the built-in unit quad (location 0, vec2 corner in 0..1, triangle strip). */
  vertices?: { data: BufferData; stride: number; attribs: Attrib[] };
  /** 16-bit indices into `vertices`. */
  indices?: Uint16Array;
  /** GL primitive; default TRIANGLES (TRIANGLE_STRIP for the unit quad). */
  mode?: number;
  /** Per-instance stream. Give `data`, or `capacity` (instances) for a buffer filled later with `setInstances`. */
  instances?: { stride: number; attribs: Attrib[]; data?: BufferData; capacity?: number; dynamic?: boolean };
}

const UNIT_QUAD = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);

export class Mesh {
  /** Vertices in the per-vertex stream. */
  readonly vertexCount: number;
  readonly indexCount: number;
  /** Instances currently uploaded. */
  instanceCount = 0;
  private readonly vao: WebGLVertexArrayObject;
  private readonly vbo: WebGLBuffer;
  private readonly ebo: WebGLBuffer | null = null;
  private readonly ibo: WebGLBuffer | null = null;
  private readonly mode: number;
  private readonly instStride: number;
  private readonly instAttribs: Attrib[];
  private readonly instUsage: number;
  private instCapacity = 0;
  /** First instance the attribute pointers currently start at. */
  private instBase = 0;

  constructor(
    private readonly st: GLState,
    desc: MeshDesc,
  ) {
    const gl = st.gl;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) throw new Error("WebGL: cannot create a mesh");
    this.vao = vao;
    this.vbo = vbo;
    st.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    if (desc.vertices) {
      const v = desc.vertices;
      gl.bufferData(gl.ARRAY_BUFFER, v.data, gl.STATIC_DRAW);
      this.vertexCount = Math.floor(v.data.byteLength / v.stride);
      this.point(v.attribs, v.stride, 0, 0);
      this.mode = desc.mode ?? gl.TRIANGLES;
    } else {
      gl.bufferData(gl.ARRAY_BUFFER, UNIT_QUAD, gl.STATIC_DRAW);
      this.vertexCount = 4;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
      this.mode = desc.mode ?? gl.TRIANGLE_STRIP;
    }
    if (desc.indices) {
      this.ebo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ebo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, desc.indices, gl.STATIC_DRAW);
      this.indexCount = desc.indices.length;
    } else {
      this.indexCount = 0;
    }
    const inst = desc.instances;
    this.instStride = inst ? inst.stride : 0;
    this.instAttribs = inst ? inst.attribs : [];
    this.instUsage = inst && inst.dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW;
    if (inst) {
      this.ibo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.ibo);
      if (inst.data) {
        gl.bufferData(gl.ARRAY_BUFFER, inst.data, this.instUsage);
        this.instCapacity = inst.data.byteLength;
        this.instanceCount = Math.floor(inst.data.byteLength / inst.stride);
      } else {
        this.instCapacity = Math.max(1, inst.capacity ?? 1) * inst.stride;
        gl.bufferData(gl.ARRAY_BUFFER, this.instCapacity, this.instUsage);
      }
      this.point(inst.attribs, inst.stride, 0, 1);
    }
  }

  /** Attribute pointers into the bound ARRAY_BUFFER (the VAO must be bound). */
  private point(attribs: Attrib[], stride: number, base: number, divisor: number): void {
    const gl = this.st.gl;
    for (let i = 0; i < attribs.length; i++) {
      const a = attribs[i];
      gl.enableVertexAttribArray(a.loc);
      gl.vertexAttribPointer(a.loc, a.size, a.type ?? gl.FLOAT, a.normalized === true, stride, base + a.offset);
      gl.vertexAttribDivisor(a.loc, divisor);
    }
  }

  /** Replace the instance data with the first `count` records of `data` (the buffer grows when needed). */
  setInstances(data: BufferData, count: number): void {
    const gl = this.st.gl;
    if (!this.ibo) throw new Error("Mesh has no instance stream");
    const bytes = count * this.instStride;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ibo);
    if (bytes > this.instCapacity) {
      this.instCapacity = data.byteLength;
      gl.bufferData(gl.ARRAY_BUFFER, data, this.instUsage);
    } else if (bytes > 0) {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, bytes / data.BYTES_PER_ELEMENT);
    }
    this.instanceCount = count;
  }

  /** Draw `count` vertices (or indices when indexed) starting at `first`; everything by default. */
  draw(count = -1, first = 0): void {
    const st = this.st;
    st.flush();
    st.bindVertexArray(this.vao);
    if (this.ebo) st.drawElements(this.mode, count < 0 ? this.indexCount - first : count, first * 2);
    else st.drawArrays(this.mode, first, count < 0 ? this.vertexCount - first : count);
  }

  /** Draw instances `first .. first + count` (all uploaded instances by default). Non-indexed base geometry only. */
  drawInstanced(count = -1, first = 0): void {
    const st = this.st;
    const n = count < 0 ? this.instanceCount - first : count;
    if (n <= 0 || !this.ibo) return;
    st.flush();
    st.bindVertexArray(this.vao);
    if (first !== this.instBase) {
      // WebGL2 has no base instance: slide the attribute pointers instead.
      st.gl.bindBuffer(st.gl.ARRAY_BUFFER, this.ibo);
      this.point(this.instAttribs, this.instStride, first * this.instStride, 1);
      this.instBase = first;
    }
    st.drawArraysInstanced(this.mode, 0, this.vertexCount, n);
  }

  dispose(): void {
    const gl = this.st.gl;
    this.st.forgetVertexArray(this.vao);
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.vbo);
    if (this.ebo) gl.deleteBuffer(this.ebo);
    if (this.ibo) gl.deleteBuffer(this.ibo);
  }
}
