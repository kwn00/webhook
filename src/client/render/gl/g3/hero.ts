/**
 * Poses the skinned courier (and the ghosts) from the 2D rig. The rig thinks
 * in a side view; here its joints become bone rotations in the body's own
 * plane, the body turns towards the viewer a little, twists at the shoulders
 * and swings round through the front when it changes direction.
 */
import { ANB, ANF, ELB, ELF, HAB, HAF, HEAD, HIP, HPB, HPF, KNB, KNF, NECK, type Rig, SHB, SHO, TOB, TOF } from "../layers/actors-rig";
import type { Scarf } from "../layers/actors-scarf";
import type { Camera3 } from "./camera";
import type { MeshPack } from "./pack";
import type { SkinDraw } from "./scene";

const BONES = 16;
/** The model is built at four times rig scale. */
const MODEL = 0.25;
/** How far the body is turned out of profile towards the viewer (radians). */
const OUT = 0.42;

/** Start and end joint of every bone (-1: a point on the torso). */
const FROM = [HIP, HIP, HIP, NECK, SHO, ELF, HAF, SHB, ELB, HAB, HPF, KNF, ANF, HPB, KNB, ANB];
const A = [HIP, HIP, HIP, NECK, SHO, ELF, ELF, SHB, ELB, ELB, HPF, KNF, ANF, HPB, KNB, ANB];
const B = [NECK, NECK, NECK, HEAD, ELF, HAF, HAF, ELB, HAB, HAB, KNF, ANF, TOF, KNB, ANB, TOB];
/** Torso bones start this far up the spine (rig units). */
const ALONG = [0, 5, 10];

export class HeroPose {
  readonly draw: SkinDraw;
  /** Palm of the rope hand and the scarf knot, on the play plane (world units). */
  palmX = 0;
  palmY = 0;
  knotX = 0;
  knotY = 0;
  knotZ = 0;
  readonly ready: boolean;
  private readonly rest: Float32Array;
  private readonly restAngle: Float32Array;
  private readonly palm: [number, number, number];
  private readonly knot: [number, number, number];

  constructor(pack: MeshPack, mesh: string) {
    const id = pack.find(mesh);
    const bones = pack.bones.hero;
    this.ready = id >= 0 && bones !== undefined && bones.length >= BONES;
    const lod = pack.find(`${mesh}_lod`);
    this.draw = { mesh: Math.max(0, id), lod: Math.max(0, lod >= 0 ? lod : id), bones: new Float32Array(BONES * 8), boneCount: BONES, tint: [1, 1, 1, 1], glow: [1, 1, 1, 1], outline: 0, outlineColor: [1, 1, 1, 1] };
    this.rest = new Float32Array(BONES * 3);
    this.restAngle = new Float32Array(BONES);
    const data = id >= 0 ? (pack.info(id).data ?? {}) : {};
    this.palm = (data.palm_at as [number, number, number] | undefined) ?? [1.2, 14, 25.6];
    this.knot = (data.scarf_at as [number, number, number] | undefined) ?? [-10, -58, 0];
    if (!this.ready) return;
    for (let i = 0; i < BONES; i++) {
      const b = bones[i];
      this.rest.set(b.head, i * 3);
      this.restAngle[i] = Math.atan2(b.tail[1] - b.head[1], b.tail[0] - b.head[0]);
    }
  }

  pose(rig: Rig, cam: Camera3): void {
    if (!this.ready) return;
    const L = rig.L;
    const k = rig.scale;
    const out = this.draw.bones;
    const face = rig.face < -1 ? -1 : rig.face > 1 ? 1 : rig.face;
    // Facing right: turned out by OUT; facing left: the mirror image; in between the chest passes the viewer.
    const yaw = -(OUT + ((1 - face) / 2) * (Math.PI - 2 * OUT));
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const roll = rig.rot;
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);
    const qy1 = Math.sin(yaw / 2);
    const qy3 = Math.cos(yaw / 2);
    const qr2 = Math.sin(roll / 2);
    const qr3 = Math.cos(roll / 2);
    // body = roll(z) * yaw(y)
    const bx = -qr2 * qy1;
    const by = qr3 * qy1;
    const bz = qr2 * qy3;
    const bw = qr3 * qy3;
    const lean = Math.atan2(L[NECK * 2] - L[HIP * 2], -(L[NECK * 2 + 1] - L[HIP * 2 + 1]));
    const tx = Math.sin(lean);
    const ty = -Math.cos(lean);
    // Shoulders counter the arms: the chest turns with the leading hand.
    const swing = (L[HAF * 2] - L[SHO * 2] - (L[HAB * 2] - L[SHB * 2])) / 22;
    const twist = Math.max(-0.5, Math.min(0.5, swing * 0.42)) * (1 - 0.5 * rig.rope);
    const ox = rig.x - cam.cx;
    const oy = rig.y - rig.hop - cam.cy;
    const pivot = rig.pivotY;

    for (let i = 0; i < BONES; i++) {
      // Joint in body space.
      let jx = L[FROM[i] * 2];
      let jy = L[FROM[i] * 2 + 1];
      let jz = this.rest[i * 3 + 2] * MODEL;
      if (i < 3) {
        jx = L[HIP * 2] + tx * ALONG[i];
        jy = L[HIP * 2 + 1] + ty * ALONG[i];
        jz = 0;
      } else if (i === 4 || i === 7) {
        // Shoulders ride on the twisted chest.
        const s = Math.sin(twist);
        jx += jz * s;
        jz *= Math.cos(twist);
      } else if (i === 5 || i === 8) {
        jx += jz * Math.sin(twist) * 0.45;
      }
      const a = Math.atan2(L[B[i] * 2 + 1] - L[A[i] * 2 + 1], L[B[i] * 2] - L[A[i] * 2]) - this.restAngle[i];
      // local = swing about z, then (chest) the twist about the spine
      const lz = Math.sin(a / 2);
      const lw = Math.cos(a / 2);
      let ux = 0;
      let uy = 0;
      let uz = lz;
      let uw = lw;
      const tw = i === 2 ? twist : i === 1 ? twist * 0.45 : i === 3 ? -twist * 0.35 : 0;
      if (tw !== 0) {
        const s = Math.sin(tw / 2);
        const c = Math.cos(tw / 2);
        // q = swing(z) * twist(y)
        ux = -lz * s;
        uy = lw * s;
        uz = lz * c;
        uw = lw * c;
      }
      // q = body * local
      const qx = bw * ux + bx * uw + by * uz - bz * uy;
      const qy = bw * uy - bx * uz + by * uw + bz * ux;
      const qz = bw * uz + bx * uy - by * ux + bz * uw;
      const qw = bw * uw - bx * ux - by * uy - bz * uz;
      // Joint to camera-relative world: scale about the pivot, yaw, roll, translate.
      const px = jx * k;
      const py = pivot + (jy - pivot) * k;
      const pz = jz * k;
      const yx = px * cy + pz * sy;
      const yz = -px * sy + pz * cy;
      const wx = ox + yx * cr - py * sr;
      const wy = oy + yx * sr + py * cr;
      const s = MODEL * k;
      const hx = this.rest[i * 3];
      const hy = this.rest[i * 3 + 1];
      const hz = this.rest[i * 3 + 2];
      // t = joint - R(q) * head * s
      const cx1 = qy * hz - qz * hy + qw * hx;
      const cy1 = qz * hx - qx * hz + qw * hy;
      const cz1 = qx * hy - qy * hx + qw * hz;
      const rx = hx + 2 * (qy * cz1 - qz * cy1);
      const ry = hy + 2 * (qz * cx1 - qx * cz1);
      const rz = hz + 2 * (qx * cy1 - qy * cx1);
      const o = i * 8;
      out[o] = qx;
      out[o + 1] = qy;
      out[o + 2] = qz;
      out[o + 3] = qw;
      out[o + 4] = wx - rx * s;
      out[o + 5] = wy - ry * s;
      out[o + 6] = yz - rz * s;
      out[o + 7] = s;
    }
    const p = this.point(6, this.palm);
    this.palmX = cam.planeX(p[0] + cam.cx, p[2]);
    this.palmY = cam.planeY(p[1] + cam.cy, p[2]);
    const n = this.point(2, this.knot);
    this.knotX = n[0] + cam.cx;
    this.knotY = n[1] + cam.cy;
    this.knotZ = n[2];
  }

  private readonly tmp: [number, number, number] = [0, 0, 0];

  /** A rest-pose point carried by a bone, camera-relative. */
  private point(bone: number, v: readonly [number, number, number]): [number, number, number] {
    const m = this.draw.bones;
    const o = bone * 8;
    const qx = m[o];
    const qy = m[o + 1];
    const qz = m[o + 2];
    const qw = m[o + 3];
    const cx = qy * v[2] - qz * v[1] + qw * v[0];
    const cy = qz * v[0] - qx * v[2] + qw * v[1];
    const cz = qx * v[1] - qy * v[0] + qw * v[2];
    this.tmp[0] = (v[0] + 2 * (qy * cz - qz * cy)) * m[o + 7] + m[o + 4];
    this.tmp[1] = (v[1] + 2 * (qz * cx - qx * cz)) * m[o + 7] + m[o + 5];
    this.tmp[2] = (v[2] + 2 * (qx * cy - qy * cx)) * m[o + 7] + m[o + 6];
    return this.tmp;
  }
}

const SCARF_BONES = 14;

/** The scarf: a cloth ribbon whose bones follow the simulated strand. */
export class ScarfPose {
  readonly draw: SkinDraw;
  readonly ready: boolean;
  private readonly length: number;

  constructor(pack: MeshPack) {
    const id = pack.find("scarf");
    this.ready = id >= 0;
    this.length = id >= 0 ? ((pack.info(id).data?.length as number | undefined) ?? 13) : 13;
    this.draw = { mesh: Math.max(0, id), lod: Math.max(0, id), bones: new Float32Array(SCARF_BONES * 8), boneCount: SCARF_BONES, tint: [1, 1, 1, 1], glow: [1, 1, 1, 1], outline: 0, outlineColor: [1, 1, 1, 1] };
  }

  pose(scarf: Scarf, cam: Camera3, knotX: number, knotY: number, knotZ: number, t: number, width: number): void {
    const n = scarf.n;
    const m = this.draw.bones;
    const dx0 = knotX - scarf.x[0];
    const dy0 = knotY - scarf.y[0];
    for (let i = 0; i < SCARF_BONES; i++) {
      const u = (i / (SCARF_BONES - 1)) * (n - 1);
      const a = Math.min(n - 2, Math.floor(u));
      const f = u - a;
      const x = scarf.x[a] + (scarf.x[a + 1] - scarf.x[a]) * f;
      const y = scarf.y[a] + (scarf.y[a + 1] - scarf.y[a]) * f;
      const c = a > 0 && f < 0.5 ? a - 1 : a;
      const d = Math.min(n - 1, c + 2);
      let dx = scarf.x[d] - scarf.x[c];
      let dy = scarf.y[d] - scarf.y[c];
      const l = Math.sqrt(dx * dx + dy * dy) || 1;
      dx /= l;
      dy /= l;
      const fade = 1 - u / (n - 1);
      const angle = Math.atan2(dy, dx) / 2;
      // The ribbon rolls about its own length as it flaps.
      const roll = (0.55 + 0.45 * Math.sin(t * 5.2 - i * 0.55)) / 2;
      const sz = Math.sin(angle);
      const cz = Math.cos(angle);
      const sx = Math.sin(roll);
      const cx = Math.cos(roll);
      const o = i * 8;
      // q = angle(z) * roll(x); each bone's rest head is at (i * length, 0, 0)
      m[o] = cz * sx;
      m[o + 1] = sz * sx;
      m[o + 2] = sz * cx;
      m[o + 3] = cz * cx;
      const s = width;
      const h = i * this.length * s;
      m[o + 4] = x + dx0 * fade * fade - cam.cx - dx * h;
      m[o + 5] = y + dy0 * fade * fade - cam.cy - dy * h;
      m[o + 6] = knotZ * fade + Math.sin(t * 3.7 - i * 0.6) * 3 * (1 - fade);
      m[o + 7] = s;
    }
  }
}
