/**
 * The `Frame` uniform block (chunk `frame`): per-frame values every shader
 * can read without per-program uniform uploads. Layout: eight std140 vec4s,
 * in the order declared in chunks.ts.
 */
import { FRAME_BINDING, type GLState } from "./context";

const VEC4S = 8;

export class FrameBlock {
  /** uWorld, uScreen, uTarget, uCamera, uClock, uVisible, uAmbient, uFog: four floats each. */
  readonly data = new Float32Array(VEC4S * 4);
  private readonly buffer: WebGLBuffer;

  constructor(private readonly st: GLState) {
    const gl = st.gl;
    const buffer = gl.createBuffer();
    if (!buffer) throw new Error("WebGL: cannot create the frame uniform buffer");
    this.buffer = buffer;
    gl.bindBuffer(gl.UNIFORM_BUFFER, buffer);
    gl.bufferData(gl.UNIFORM_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, FRAME_BINDING, buffer);
  }

  /** Write a vec4 slot (0 = uWorld ... 7 = uFog). */
  set(slot: number, x: number, y: number, z: number, w: number): void {
    const o = slot * 4;
    this.data[o] = x;
    this.data[o + 1] = y;
    this.data[o + 2] = z;
    this.data[o + 3] = w;
  }

  upload(): void {
    const gl = this.st.gl;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.buffer);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.data);
  }

  dispose(): void {
    this.st.gl.deleteBuffer(this.buffer);
  }
}
