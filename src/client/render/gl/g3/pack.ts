/**
 * Asset pack: every 3D mesh of the game in one binary, written by the Blender
 * pipeline (tools/art/lib/pack.py) and read here without copies.
 *
 *   bytes 0..3   magic "WHG3"
 *   bytes 4..7   u32 byte length of the JSON header
 *   JSON         { version, vertices, indices, skinVertices, skinIndices, meshes: MeshInfo[], extra }
 *   padding to 4 bytes, then the streams in this order:
 *   vertices     VERTEX_STRIDE bytes each (layout below)
 *   indices      u32, absolute into `vertices`
 *   skinVertices SKIN_STRIDE bytes each: the same layout + u8x4 bone indices + u8x4 weights
 *   skinIndices  u32, absolute into `skinVertices`
 *
 * Vertex (24 bytes): i16x3 position * POS_SCALE + i16 pad, i8x4 normal (w: curvature / free),
 * i16x2 uv / UV_SCALE, u8x4 material (layer, kind, slot, strength), u8x4 colour (rgb albedo
 * multiplier in display space, a = baked ambient occlusion).
 * Positions are game space: x right, y down, z towards the viewer.
 */
export const VERTEX_STRIDE = 24;
export const SKIN_STRIDE = 32;
/** World units per position step: +-2047 units in 1/16 steps. */
export const POS_SCALE = 1 / 16;
export const UV_SCALE = 1 / 1024;
const MAGIC = 0x33474857; // "WHG3" little-endian

export interface MeshInfo {
  name: string;
  /** First index and index count (into the static or skinned stream). */
  first: number;
  count: number;
  min: [number, number, number];
  max: [number, number, number];
  skinned?: boolean;
  /** Index count of the prefix that is the model without its small fittings (its level of detail). */
  lite?: number;
  /** Free-form data from the art pipeline (sockets, light positions, sizes...). */
  data?: Record<string, unknown>;
}

export interface BoneInfo {
  name: string;
  parent: number;
  /** Rest head and tail in game space. */
  head: [number, number, number];
  tail: [number, number, number];
}

interface Header {
  version: number;
  vertices: number;
  indices: number;
  skinVertices: number;
  skinIndices: number;
  meshes: MeshInfo[];
  bones?: Record<string, BoneInfo[]>;
}

export class MeshPack {
  readonly meshes: MeshInfo[];
  readonly bones: Record<string, BoneInfo[]>;
  readonly vertices: Uint8Array;
  readonly indices: Uint32Array;
  readonly skinVertices: Uint8Array;
  readonly skinIndices: Uint32Array;
  /** Per mesh: its `<name>_far` twin (same shape without chamfers), or the mesh itself. */
  readonly far: Int32Array;
  private readonly byName = new Map<string, number>();

  constructor(buffer: ArrayBuffer) {
    const dv = new DataView(buffer);
    if (dv.getUint32(0, true) !== MAGIC) throw new Error("mesh pack: bad magic");
    const jsonLen = dv.getUint32(4, true);
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, jsonLen))) as Header;
    let o = (8 + jsonLen + 3) & ~3;
    this.vertices = new Uint8Array(buffer, o, header.vertices * VERTEX_STRIDE);
    o += this.vertices.byteLength;
    this.indices = new Uint32Array(buffer, o, header.indices);
    o += this.indices.byteLength;
    this.skinVertices = new Uint8Array(buffer, o, header.skinVertices * SKIN_STRIDE);
    o += this.skinVertices.byteLength;
    this.skinIndices = new Uint32Array(buffer, o, header.skinIndices);
    this.meshes = header.meshes;
    this.bones = header.bones ?? {};
    header.meshes.forEach((m, i) => this.byName.set(m.name, i));
    this.far = Int32Array.from(header.meshes, (m, i) => this.byName.get(`${m.name}_far`) ?? i);
  }

  /** Index of a mesh, or -1. */
  find(name: string): number {
    return this.byName.get(name) ?? -1;
  }

  /** Index of a mesh that must exist. */
  id(name: string): number {
    const i = this.byName.get(name);
    if (i === undefined) throw new Error(`mesh pack: no mesh "${name}"`);
    return i;
  }

  /** Every mesh whose name starts with `prefix`, in pack order. */
  ids(prefix: string): number[] {
    const out: number[] = [];
    this.meshes.forEach((m, i) => {
      if (m.name.startsWith(prefix)) out.push(i);
    });
    return out;
  }

  info(id: number): MeshInfo {
    return this.meshes[id];
  }
}
