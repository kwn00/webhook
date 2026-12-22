/**
 * The things the course is made of: floating structures (billboards, signs,
 * monorail, cranes) as static sets, and drones, boost rings, checkpoint gates
 * and the finish line, posed every frame.
 *
 * Collision rects are authoritative: the underside of every structure (what
 * the hook bites) sits exactly at `y + h`, a drone's eye exactly at its anchor.
 */
import { HOOK_RANGE, PLAYER_RADIUS, STREET_Y } from "@/game/constants";
import { type Level, type Solid, lowerBoundX } from "@/game/level";
import { Rng } from "@/game/rng";
import type { FrameCtx } from "../frame";
import type { GLTheme } from "../theme";
import { StaticBuilder } from "./instances";
import type { LightSet } from "./lights";
import type { MeshPack } from "./pack";
import type { Scene3 } from "./scene";

const RAIL_H = 9;
const RING_COLLAPSE = 0.45;
const CRANE_PAINT = 0xffb524;

function flash(t: number, at: number, span: number): number {
  const u = (t - at) / span;
  return u >= 0 && u < 1 ? 1 - u : 0;
}

/** Lattice mast from the street up to `top` (world y) at (x, z). */
function mast(b: StaticBuilder, x: number, z: number, top: number, s = 1, tint = 0xffffff): void {
  b.put("mast_base", x, STREET_Y, z, { scale: s, tint });
  const h = STREET_Y - 60 * s - top;
  const n = Math.max(1, Math.round(h / (100 * s)));
  const sy = h / n / 100;
  for (let i = 0; i < n; i++) b.put("mast", x, STREET_Y - 60 * s - i * (h / n), z, { sx: s, sz: s, sy, tint });
}

function rail(b: StaticBuilder, x: number, bottom: number, w: number): void {
  const n = Math.max(1, Math.round(w / 100));
  const sx = w / n / 100;
  for (let i = 0; i < n; i++) b.put("hook_rail", x + (i + 0.5) * (w / n), bottom, 0, { sx });
  b.put("hook_rail_end", x, bottom, 0);
  b.put("hook_rail_end", x + w, bottom, 0, { yaw: Math.PI });
}

export function buildStructures(level: Level, theme: GLTheme, pack: MeshPack, lights: LightSet): StaticBuilder {
  const b = new StaticBuilder(pack, { zNear: 60, zFar: -220, shadows: true });
  const p = theme.primary;
  for (const s of level.solids) {
    const rng = new Rng((s.style ^ 0x9d2c5) >>> 0);
    const bottom = s.y + s.h;
    const cx = s.x + s.w / 2;
    if (s.kind === "building" || s.kind === "tower") continue;
    for (let x = s.x; x < s.x + s.w; x += 400) {
      const x1 = Math.min(s.x + s.w, x + 400);
      lights.add(x, bottom + 8, 8, x1, bottom + 8, 8, 240, p, 1.3);
    }
    if (s.kind === "billboard" || s.kind === "sign") {
      rail(b, s.x, bottom, s.w);
      const ph = s.h - RAIL_H;
      const cy = s.y + ph / 2;
      if (s.kind === "billboard") {
        b.put("bb_back", cx, cy, 12, { sx: (s.w - 6) / 100, sy: (ph - 4) / 100 });
        b.put("bb_panel", cx, cy, 13.4, { sx: (s.w - 14) / 100, sy: (ph - 12) / 100, tintA: (s.w / ph) / 64, seed: rng.next(), glow: 0xffffff });
        b.put("bb_rail", cx, s.y + 3.5, 0, { sx: s.w / 100 });
        b.put("bb_rail", cx, bottom - RAIL_H - 2, 0, { sx: s.w / 100 });
        b.put("bb_post", s.x + 3.5, cy, 0, { sy: ph / 100 });
        b.put("bb_post", s.x + s.w - 3.5, cy, 0, { sy: ph / 100 });
        // One corner brace, rolled a quarter turn for each corner of the panel.
        for (let i = 0; i < 4; i++) {
          const a = (i * Math.PI) / 4;
          b.put("bb_corner", i === 1 || i === 2 ? s.x + s.w - 7 : s.x + 7, i > 1 ? s.y + ph - 7 : s.y + 7, 14, { q: [0, 0, Math.sin(a), Math.cos(a)] });
        }
        lights.add(s.x + 20, cy, 70, s.x + s.w - 20, cy, 70, 330, rng.next() < 0.5 ? theme.secondary : theme.accent, 1.6);
      } else {
        b.put("sign_frame", cx, cy, 12, { sx: s.w / 100, sy: ph / 100 });
        b.put(`hsign_${Math.floor(rng.next() * 8)}`, cx, cy, 6, { sx: (s.w - 10) / 176, sy: (ph - 8) / 44 });
        lights.add(s.x + 20, cy, 60, s.x + s.w - 20, cy, 60, 260, theme.secondary, 1.3);
      }
      b.put("bracket_arm", s.x + s.w * 0.3, cy, -8);
      b.put("bracket_arm", s.x + s.w * 0.7, cy, -8);
      b.put("truss", cx, cy, -150, { sx: (s.w * 0.4 + 44) / 100 });
      mast(b, cx, -150, s.y - 30);
    } else if (s.kind === "bridge") {
      rail(b, s.x, bottom, s.w);
      const n = Math.max(1, Math.round(s.w / 200));
      const sx = s.w / n / 200;
      for (let i = 0; i < n; i++) b.put("rail_beam", s.x + (i + 0.5) * (s.w / n), bottom, 0, { sx, sy: s.h / 24 });
      const piers = Math.max(2, Math.round(s.w / 520));
      for (let i = 0; i < piers; i++) {
        const x = s.x + ((i + 0.5) * s.w) / piers;
        // The head keeps its proportions; only the column below it stretches.
        const rest = STREET_Y - bottom - 200;
        b.put("rail_pier", x, bottom, 0, { sy: rest < 0 ? (STREET_Y - bottom) / 200 : 1 });
        const m = rest > 0 ? Math.max(1, Math.round(rest / 200)) : 0;
        for (let j = 0; j < m; j++) b.put("rail_column", x, bottom + 200 + (j * rest) / m, 0, { sy: rest / m / 200 });
      }
    } else if (s.kind === "crane") {
      rail(b, s.x, bottom, s.w);
      const n = Math.max(1, Math.round(s.w / 100));
      const sx = s.w / n / 100;
      for (let i = 0; i < n; i++) b.put("crane_jib", s.x + (i + 0.5) * (s.w / n), bottom, 0, { sx, sy: s.h / 22 });
      const mx = s.x + 150;
      mast(b, mx, -52, bottom + 6, 1.1, CRANE_PAINT);
      b.put("crane_cab", mx, bottom, -52);
      b.put("crane_head", mx, s.y, -6);
      b.put("crane_weight", s.x + 38, bottom + 1, -24);
      cable(b, mx - 14.8, s.y - 105.4, s.x + 40, s.y - 18, -6);
      cable(b, mx + 14.8, s.y - 105.4, s.x + s.w * 0.55, s.y - 24, -6);
      cable(b, mx + 14.8, s.y - 105.4, s.x + s.w * 0.9, s.y - 24, -6);
      const bx = s.x + s.w * 0.72;
      cable(b, bx, s.y, bx, s.y + 150, -34);
      b.put("crane_block", bx, s.y + 150, -34);
    }
  }
  // Checkpoints and the finish line are static; only their glow moves.
  for (const c of level.checkpoints) {
    const y = c.spawnY + PLAYER_RADIUS;
    b.put("gate", c.x, y, 0);
    lights.add(c.x, y - 230, 20, c.x, y - 20, 20, 260, theme.accent, 1.1);
  }
  const roof = finishRoof(level);
  b.put("finish_tower", level.finishX, roof, 0, { tintA: 0.06, seed: 0.4 });
  lights.add(level.finishX - 80, roof - 400, 40, level.finishX + 80, roof - 400, 40, 420, theme.accent, 1.8);
  return b;
}

/** A taut cable between two points of a z plane. */
function cable(b: StaticBuilder, x0: number, y0: number, x1: number, y1: number, z: number): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const a = Math.atan2(dy, dx) / 2;
  b.put("cable_100", (x0 + x1) / 2, (y0 + y1) / 2, z, { q: [0, 0, Math.sin(a), Math.cos(a)], sx: Math.sqrt(dx * dx + dy * dy) / 100 });
}

export function finishRoof(level: Level): number {
  let best = Infinity;
  for (const s of level.solids as Solid[]) {
    if (s.kind !== "building" && s.kind !== "tower") continue;
    if (level.finishX < s.x || level.finishX > s.x + s.w) continue;
    if (s.y < best) best = s.y;
  }
  return Number.isFinite(best) ? best : level.start.y + PLAYER_RADIUS + 1;
}

/** Drones, rings and the monorail train: posed every frame. */
export class CourseActors {
  private drone = -1;
  private rotor = -1;
  private ring = -1;
  private ringCore = -1;
  private train = -1;
  private rotorAt: [number, number, number][] = [];
  private hookIdx = -1;
  private lastHook = -1;
  private hookAt = -100;
  private releasedAt = -100;
  private usedAt = new Float64Array(0);
  private fresh = true;

  constructor(private readonly scene: Scene3) {
    const p = scene.pack;
    this.drone = p.find("drone");
    this.rotor = p.find("drone_rotor");
    this.ring = p.find("ring");
    this.ringCore = p.find("ring_core");
    this.train = p.find("train");
    if (this.drone >= 0) this.rotorAt = (p.info(this.drone).data?.rotor_at as [number, number, number][] | undefined) ?? [];
  }

  setLevel(level: Level): void {
    this.usedAt = new Float64Array(level.rings.length).fill(NaN);
    this.fresh = true;
    this.hookIdx = this.lastHook = -1;
    this.hookAt = this.releasedAt = -100;
  }

  private find(level: Level, x: number, y: number): number {
    const a = level.anchors;
    for (let i = lowerBoundX(a, x - 0.75); i < a.length && a[i].x <= x + 0.75; i++) if (Math.abs(a[i].y - y) < 0.75) return i;
    return -1;
  }

  update(f: FrameCtx): void {
    const sc = this.scene;
    const cam = sc.cam;
    const level = f.level;
    const t = f.t;
    const p = f.frame.player;
    const th = f.theme;
    const min = cam.minX(0, 120);
    const max = cam.maxX(0, 120);
    const top = cam.minY(0) - 110;
    const bottom = cam.maxY(0) + 110;

    const hook = p.hooked && !p.ledge ? this.find(level, p.hookX, p.hookY) : -1;
    if (hook !== this.hookIdx) {
      if (hook >= 0) this.hookAt = t;
      else {
        this.lastHook = this.hookIdx;
        this.releasedAt = t;
      }
      this.hookIdx = hook;
    }

    const used = f.frame.ringsUsed;
    for (let i = 0; i < this.usedAt.length; i++) {
      if (!(used.length > i && used[i] !== 0)) this.usedAt[i] = NaN;
      else if (this.usedAt[i] !== this.usedAt[i]) this.usedAt[i] = this.fresh ? -100 : t;
    }
    this.fresh = false;

    const anchors = level.anchors;
    const r2 = HOOK_RANGE * HOOK_RANGE;
    for (let i = lowerBoundX(anchors, min); i < anchors.length && anchors[i].x < max; i++) {
      const a = anchors[i];
      if (a.y < top || a.y > bottom) continue;
      const dx = a.x - p.x;
      const dy = a.y - p.y;
      const hooked = i === hook;
      const inRange = f.alive && dx * dx + dy * dy <= r2;
      const y = hooked ? a.y : a.y + Math.sin(t * 2.1 + i * 1.7) * 1.6;
      // The hull hangs from its rotors: it leans into the rope and sways when idle.
      let roll = Math.sin(t * 1.3 + i * 0.9) * 0.035;
      let pitch = 0;
      if (hooked) {
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        const kick = Math.exp(-(t - this.hookAt) * 7);
        roll = -(dx / len) * (0.16 + 0.3 * kick * Math.cos((t - this.hookAt) * 24));
        pitch = 0.05;
      } else if (i === this.lastHook && t - this.releasedAt < 1.2) {
        const s = t - this.releasedAt;
        roll += 0.16 * Math.exp(-s * 4) * Math.sin(s * 17);
      }
      const yaw = 0.34 * Math.sin(i * 2.4) + 0.08 * Math.sin(t * 0.7 + i);
      const gain = hooked ? 1.7 : inRange ? 1.25 : 0.7;
      const seed = (i * 0.618) % 1;
      sc.instance(this.drone, a.x, y, 0, 1, yaw, pitch, roll, th.secondary.hex, gain, 0xffffff, seed);
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cr = Math.cos(roll);
      const sr = Math.sin(roll);
      for (let k = 0; k < this.rotorAt.length; k++) {
        const q = this.rotorAt[k];
        const rx = q[0] * cy + q[2] * sy;
        const rz = -q[0] * sy + q[2] * cy;
        sc.instance(this.rotor, a.x + rx * cr - q[1] * sr, y + rx * sr + q[1] * cr, rz, 1, t * (k % 2 ? 31 : -31) + k, 0, roll, th.secondary.hex, 1);
      }
      sc.lights.point(a.x, a.y + 4, 46, 230, th.secondary, hooked ? 1.9 + flash(t, this.hookAt, 0.25) : inRange ? 1.1 : 0.7);
    }

    const rings = level.rings;
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      if (r.x < min || r.x > max || r.y < top || r.y > bottom) continue;
      const at = this.usedAt[i];
      const gone = at === at;
      const u = gone ? Math.min(1, (t - at) / RING_COLLAPSE) : 0;
      const spin = t * (0.5 + 6 * (gone ? 1 - u : 0)) + i;
      // Turned towards the viewer enough to read as a hoop, spinning about its own axis.
      const yaw = 0.62;
      this.hoop(this.ring, r.x, r.y, yaw, spin, gone ? 0.25 + 1.6 * (1 - u) : 1, th.accent.hex, 1);
      if (!gone) this.hoop(this.ringCore, r.x, r.y, yaw, -spin * 0.6, 0.9 + 0.1 * Math.sin(t * 3.1 + i * 1.9), th.accent.hex, 1);
      else if (u < 1) this.hoop(this.ringCore, r.x, r.y, yaw, spin, 2.4 * (1 - u), th.accent.hex, 1 + u * 0.7);
      sc.lights.point(r.x, r.y, 30, 260, th.accent, gone ? 0.15 + 2.4 * (1 - u) : 1.1);
    }

    if (this.train >= 0) {
      for (const s of level.solids) {
        if (s.kind !== "bridge" || s.x > max + 200 || s.x + s.w < min - 200 || s.y < top - 60 || s.y > bottom + 60) continue;
        // A shuttle that glides from one end of the line to the other and waits there.
        const span = s.w - 260;
        if (span < 100) continue;
        const u = (t * 0.045 + s.style * 0.001) % 2;
        const v = u < 1 ? u : 2 - u;
        const e = v * v * (3 - 2 * v);
        sc.instance(this.train, s.x + 130 + span * e, s.y, 0, 1, 0, 0, 0, th.accent.hex, 1);
      }
    }
  }

  /** The hoop's axis is x: spin about it first, then turn. */
  private hoop(mesh: number, x: number, y: number, yaw: number, spin: number, gain: number, glow: number, scale: number): void {
    if (mesh < 0) return;
    const a = Math.sin(spin / 2);
    const b = Math.cos(spin / 2);
    const c = Math.sin(yaw / 2);
    const d = Math.cos(yaw / 2);
    // q = yaw(y) * spin(x)
    this.scene.quat(mesh, x, y, 0, d * a, c * b, -c * a, d * b, scale, glow, gain);
  }
}
