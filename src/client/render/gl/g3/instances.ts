/**
 * Instance records and the two ways to fill them.
 *
 * A record is 12 floats (48 bytes): x y z seed | quaternion as 4 x i16 | sx sy sz gain |
 * tint rgba8 | glow rgba8 (a = flicker amount). See MESH_VS for how each is used.
 *
 *   StaticSet   built once per level; records are grouped by mesh and sorted by x, so a frame
 *               draws one contiguous range per mesh (a binary search, no per-instance work)
 *   DynamicSet  refilled every frame without allocating; grouped by mesh on `finish`
 */
import type { MeshPack } from "./pack";

export const REC_FLOATS = 12;
export const REC_BYTES = REC_FLOATS * 4;

export interface Place {
  /** 0..1: texture offset, window content, flicker phase. Derived from the position when omitted. */
  seed?: number;
  /** Rotation about the vertical axis in radians (0 = as modelled, facing the viewer; positive turns the front to the right). */
  yaw?: number;
  /** Full rotation (x, y, z, w); wins over `yaw`. */
  q?: readonly [number, number, number, number];
  scale?: number;
  sx?: number;
  sy?: number;
  sz?: number;
  /** 0xRRGGBB albedo tint for `Slot.TINT` parts (default white; mid grey 0x808080 leaves a texture as it is painted). */
  tint?: number;
  /** 0..1 alpha of the tint; screens use it as their horizontal repeat (1 = 4 repeats). */
  tintA?: number;
  /** 0xRRGGBB colour of `Slot.GLOW` parts. */
  glow?: number;
  /** Multiplier on everything this instance emits (default 1). */
  gain?: number;
  /** 0..1 how much the glow buzzes. */
  flicker?: number;
  /** The whole instance only shows from one side: -1 = when it is right of the eye (a left wall), 1 = when left of it. */
  side?: -1 | 0 | 1;
}

/** Instances are also grouped by height, so storeys above or below the picture cost nothing. */
const BAND = 340;

/** Writes one record at float offset `o`. `u8` and `i16` view the same buffer as `f`. */
export function writeRecord(
  f: Float32Array,
  i16: Int16Array,
  u8: Uint8Array,
  o: number,
  x: number,
  y: number,
  z: number,
  seed: number,
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  sx: number,
  sy: number,
  sz: number,
  gain: number,
  tint: number,
  tintA: number,
  glow: number,
  flicker: number,
): void {
  f[o] = x;
  f[o + 1] = y;
  f[o + 2] = z;
  f[o + 3] = seed;
  const s = (o + 4) * 2;
  i16[s] = Math.round(qx * 32767);
  i16[s + 1] = Math.round(qy * 32767);
  i16[s + 2] = Math.round(qz * 32767);
  i16[s + 3] = Math.round(qw * 32767);
  f[o + 6] = sx;
  f[o + 7] = sy;
  f[o + 8] = sz;
  f[o + 9] = gain;
  const b = (o + 10) * 4;
  u8[b] = (tint >> 16) & 255;
  u8[b + 1] = (tint >> 8) & 255;
  u8[b + 2] = tint & 255;
  u8[b + 3] = Math.round(Math.max(0, Math.min(1, tintA)) * 255);
  u8[b + 4] = (glow >> 16) & 255;
  u8[b + 5] = (glow >> 8) & 255;
  u8[b + 6] = glow & 255;
  u8[b + 7] = Math.round(Math.max(0, Math.min(1, flicker)) * 255);
}

/** One mesh's share of a static set. */
export interface StaticRun {
  mesh: number;
  first: number;
  count: number;
  /** Largest distance from an instance origin to its geometry, left and right. */
  left: number;
  right: number;
  /** World y range of the geometry. */
  top: number;
  bottom: number;
  /** See `Place.side`. */
  side: number;
}

export interface SetOptions {
  /** Nearest and farthest depth of the set's geometry (z, negative = behind the play plane). */
  zNear?: number;
  zFar: number;
  /** Drawn into the shadow map. */
  shadows?: boolean;
  /** Skipped on quality 'low'. */
  highOnly?: boolean;
  /** Far enough away that chamfers do not show: use the `_far` twins of its meshes. */
  far?: boolean;
}

/** Collects static instances; `Scene3.addStatic` turns it into GPU data. */
export class StaticBuilder {
  private readonly rows: number[][] = [];

  constructor(
    readonly pack: MeshPack,
    readonly opts: SetOptions,
  ) {}

  get size(): number {
    return this.rows.length;
  }

  /** Place a mesh by index (`pack.id(name)`) with its origin at (x, y, z). */
  add(mesh: number, x: number, y: number, z: number, p: Place = {}): void {
    if (mesh < 0) return;
    const s = p.scale ?? 1;
    const q = p.q;
    // Game space is y-down: a positive yaw turns the front (+z) towards +x.
    const half = (p.yaw ?? 0) * 0.5;
    const seed = p.seed ?? Math.abs(Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453) % 1;
    this.rows.push([
      mesh, x, y, z, seed,
      q ? q[0] : 0, q ? q[1] : Math.sin(half), q ? q[2] : 0, q ? q[3] : Math.cos(half),
      (p.sx ?? 1) * s, (p.sy ?? 1) * s, (p.sz ?? 1) * s, p.gain ?? 1,
      p.tint ?? 0xffffff, p.tintA ?? 1, p.glow ?? 0xffffff, p.flicker ?? 0,
      (Math.floor(y / BAND) + 512) * 4 + (p.side ?? 0) + 1,
    ]);
  }

  /** Place a mesh by name; unknown names are ignored so a missing asset never breaks a level. */
  put(name: string, x: number, y: number, z: number, p?: Place): void {
    this.add(this.pack.find(name), x, y, z, p);
  }

  /** How far a mesh stands out in front of its origin plane. */
  reach(name: string): number {
    const i = this.pack.find(name);
    return i < 0 ? 0 : this.pack.info(i).max[2];
  }

  build(): { data: Float32Array; runs: StaticRun[] } {
    const rows = this.rows;
    rows.sort((a, b) => a[0] - b[0] || a[17] - b[17] || a[1] - b[1]);
    const data = new Float32Array(rows.length * REC_FLOATS);
    const i16 = new Int16Array(data.buffer);
    const u8 = new Uint8Array(data.buffer);
    const runs: StaticRun[] = [];
    let run: StaticRun | null = null;
    let group = -1;
    rows.forEach((r, i) => {
      if (!run || run.mesh !== r[0] || group !== r[17]) {
        group = r[17];
        run = { mesh: r[0], first: i, count: 0, left: 0, right: 0, top: Infinity, bottom: -Infinity, side: (group & 3) - 1 };
        runs.push(run);
      }
      run.count++;
      const m = this.pack.info(r[0]);
      // Any yaw: use the largest horizontal extent.
      const ex = Math.max(Math.abs(m.min[0]), Math.abs(m.max[0])) * Math.abs(r[9]);
      const ey = Math.max(Math.abs(m.min[1]), Math.abs(m.max[1])) * Math.abs(r[10]);
      const ez = Math.max(Math.abs(m.min[2]), Math.abs(m.max[2])) * Math.abs(r[11]);
      const straight = r[5] === 0 && r[6] === 0 && r[7] === 0;
      const tilted = r[5] !== 0 || r[7] !== 0;
      const reach = straight ? ex : tilted ? Math.sqrt(ex * ex + ey * ey + ez * ez) : Math.sqrt(ex * ex + ez * ez);
      run.left = Math.max(run.left, reach);
      run.right = Math.max(run.right, reach);
      const up = tilted ? reach : -m.min[1] * Math.abs(r[10]);
      const down = tilted ? reach : m.max[1] * Math.abs(r[10]);
      run.top = Math.min(run.top, r[2] - up);
      run.bottom = Math.max(run.bottom, r[2] + down);
      writeRecord(data, i16, u8, i * REC_FLOATS, r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], r[12], r[13], r[14], r[15], r[16]);
    });
    return { data, runs };
  }
}

/** Instances submitted anew every frame. */
export class DynamicSet {
  readonly data: Float32Array;
  private readonly dataI32: Int32Array;
  private readonly raw: Float32Array;
  private readonly rawI32: Int32Array;
  private readonly rawI16: Int16Array;
  private readonly rawU8: Uint8Array;
  private readonly mesh: Int32Array;
  private readonly next: Int32Array;
  private readonly head: Int32Array;
  /** After `finish`: runs of (mesh, first, count). */
  readonly runMesh: Int32Array;
  readonly runFirst: Int32Array;
  readonly runCount: Int32Array;
  runs = 0;
  count = 0;

  constructor(
    readonly capacity: number,
    meshCount: number,
  ) {
    this.data = new Float32Array(capacity * REC_FLOATS);
    this.dataI32 = new Int32Array(this.data.buffer);
    this.raw = new Float32Array(capacity * REC_FLOATS);
    this.rawI32 = new Int32Array(this.raw.buffer);
    this.rawI16 = new Int16Array(this.raw.buffer);
    this.rawU8 = new Uint8Array(this.raw.buffer);
    this.mesh = new Int32Array(capacity);
    this.next = new Int32Array(capacity);
    this.head = new Int32Array(meshCount).fill(-1);
    this.runMesh = new Int32Array(meshCount);
    this.runFirst = new Int32Array(meshCount);
    this.runCount = new Int32Array(meshCount);
  }

  begin(): void {
    this.count = 0;
    this.runs = 0;
    this.head.fill(-1);
  }

  /** Full-control push; see `Scene3.draw` for the friendly version. */
  push(mesh: number, x: number, y: number, z: number, seed: number, qx: number, qy: number, qz: number, qw: number, sx: number, sy: number, sz: number, gain: number, tint: number, tintA: number, glow: number, flicker: number): void {
    if (mesh < 0 || this.count >= this.capacity) return;
    const i = this.count++;
    this.mesh[i] = mesh;
    this.next[i] = this.head[mesh];
    this.head[mesh] = i;
    writeRecord(this.raw, this.rawI16, this.rawU8, i * REC_FLOATS, x, y, z, seed, qx, qy, qz, qw, sx, sy, sz, gain, tint, tintA, glow, flicker);
  }

  /** Group by mesh into `data`. */
  finish(): void {
    let o = 0;
    for (let m = 0; m < this.head.length; m++) {
      let i = this.head[m];
      if (i < 0) continue;
      const r = this.runs++;
      this.runMesh[r] = m;
      this.runFirst[r] = o;
      let n = 0;
      while (i >= 0) {
        const s = i * REC_FLOATS;
        const d = (o + n) * REC_FLOATS;
        // Integer views: packed bytes can form NaN patterns, which a float copy may rewrite.
        for (let k = 0; k < REC_FLOATS; k++) this.dataI32[d + k] = this.rawI32[s + k];
        n++;
        i = this.next[i];
      }
      this.runCount[r] = n;
      o += n;
    }
  }
}
