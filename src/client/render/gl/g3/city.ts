/**
 * Builds the static city of a level from the asset pack: the collidable
 * buildings, the street behind them, the block across the street and the
 * towers beyond, down to the horizon.
 *
 * Depth layout (z, towards the viewer is positive; the play plane is z = 0):
 *     +20 .. -280   play-plane buildings: roofs exactly at their collision height
 *    -280 .. -540   the street: pavement, four lanes, pavement
 *    -540 .. -800   the block across the street (storey modules, no collision)
 *    -950 .. -6500  towers in rows, thinning into the haze
 *
 * Everything cosmetic is derived from the solid's `style` seed and the level
 * seed through `Rng`, so a day looks the same on every machine.
 */
import { LEDGE_GRAB, STREET_Y } from "@/game/constants";
import type { Level, Solid } from "@/game/level";
import { Rng } from "@/game/rng";
import type { GLTheme, Rgb } from "../theme";
import { type Place, StaticBuilder } from "./instances";
import type { LightSet } from "./lights";
import type { MeshPack } from "./pack";

/** Front face of the play-plane buildings: the courier (z = 0) runs a step behind the edge. */
export const FRONT_Z = 20;
export const DEPTH = 300;
const BACK_Z = FRONT_Z - DEPTH;
const STOREY = 84;
const GROUND = 104;
/** The street behind the course. */
export const ROAD_NEAR = -330;
export const ROAD_FAR = -482;
const ROW1_Z = -544;
const ROW1_DEPTH = 270;
/** The ground beyond the block across the street, out to the last row of towers. */
const FAR_GROUND_Z = ROW1_Z - 330;
const FAR_GROUND_DEPTH = 6200;
/** Where it ends and the sky begins. */
export const HORIZON_Z = FAR_GROUND_Z - FAR_GROUND_DEPTH;
/** How far that ground goes on beyond the ends of the course: at its far edge a wide picture sees this much further to the side. */
const FAR_GROUND_SIDE = 8000;
/** Nothing may stand on a roof in front of this depth: the courier's lane. */
const LANE_BACK = -46;

interface Style {
  modules: string[];
  column: string;
  /** Wall tints (display space; neutral grey 0xbcbcbc keeps the texture's own value). */
  tints: number[];
  band: boolean;
}

const STYLES: Style[] = [
  { modules: ["f0_0", "f0_1", "f0_2", "f0_3"], column: "col_plain", tints: [0xc9c1b4, 0xb7bdc4, 0xc7a98f, 0x9fb0a8, 0xb9a3a8], band: false },
  { modules: ["f1_0", "f1_1", "f1_2"], column: "col_metal", tints: [0xaab4c0, 0x8f9aa8, 0xb9b4ac, 0x7f8a99], band: false },
  { modules: ["f2_0", "f2_1", "f2_2"], column: "col_plain", tints: [0xb9c9c4, 0xd0c4ae, 0xb48f84, 0x93a7b8, 0xc4c8cc], band: true },
  { modules: ["f3_0", "f3_1", "f3_2"], column: "col_brick", tints: [0xc09a86, 0xa88474, 0x9a8f8a, 0xb78f78], band: true },
  { modules: ["f4_0", "f4_1", "f4_2"], column: "col_metal", tints: [0x9aa6a8, 0xa89a86, 0x7f9499, 0xb0aaa0], band: false },
  { modules: ["f5_0", "f5_1"], column: "col_metal", tints: [0x8f9cae, 0xa3a9b0, 0x7d8aa0], band: false },
];

/** Roof props: name, half width, depth, weight. */
const ROOF_PROPS: [string, number, number, number][] = [
  ["ac_unit", 32, 34, 5], ["ac_twin", 57, 38, 4], ["chiller", 78, 70, 3], ["duct", 92, 40, 2], ["vent_pipe", 10, 16, 4], ["vent_turbine", 15, 26, 4],
  ["exhaust", 22, 40, 3], ["water_tank", 50, 96, 3], ["tank_steel", 57, 70, 2], ["stair_hut", 62, 100, 3], ["lift_house", 77, 110, 2], ["antenna", 16, 30, 3],
  ["antenna_small", 8, 14, 3], ["dish", 32, 50, 3], ["dish_cluster", 57, 50, 2], ["solar", 62, 60, 2], ["skylight", 47, 60, 3], ["crates", 37, 44, 2],
  ["planter", 47, 26, 3], ["greenhouse", 67, 70, 1], ["laundry", 67, 30, 2], ["neon_frame", 87, 20, 2], ["pipe_run", 100, 20, 2], ["cable_tray", 100, 14, 2], ["bench", 32, 20, 1],
];

export interface CityContext {
  level: Level;
  theme: GLTheme;
  pack: MeshPack;
  lights: LightSet;
}

interface Build extends CityContext {
  /** Signs are dealt from shuffled decks, so the same one does not hang twice in a view. */
  decks: Map<string, number[]>;
}

/**
 * Signs out of reach carry the same artwork as the ones that can be hooked, so they are dimmer (`Place.gain`):
 * boards of the same shape most of all, upright signs and neon figures less.
 */
const BOARD_ACROSS = 0.5;
const SIGN_ACROSS = 0.72;
const SCREEN_FAR = 0.5;

/** The next of `n` variants of a sign: all of them come up once before any comes back. */
function deal(c: Build, name: string, n: number, rng: Rng): number {
  let deck = c.decks.get(name);
  if (!deck) c.decks.set(name, (deck = []));
  if (deck.length === 0) {
    for (let i = 0; i < n; i++) deck.push(i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      const t = deck[i];
      deck[i] = deck[j];
      deck[j] = t;
    }
  }
  return deck.pop() as number;
}

/** One rectangular volume clad in storey modules. */
interface Block {
  x0: number;
  x1: number;
  top: number;
  zFront: number;
  depth: number;
  style: number;
  tint: number;
  shops: boolean;
  /** Stands in the lane: nothing deep on the side walls beside it, where the courier falls and hooks. */
  lane?: boolean;
  /** Which walls get modules. */
  left: boolean;
  right: boolean;
  /** A building stands right against that wall, up to this height (y): the storeys behind it are left out. */
  coverL?: number;
  coverR?: number;
  /** Rects (x0, y0, x1, y1) on the front wall that stand out or already carry a sign. */
  taken?: number[][];
}

/** Modules standing out further than this (fire escapes, bay windows) would cut through a sign. */
const FLAT = 22;
/** The same for side walls next to the lane, where the courier passes. */
const LANE_REACH = 10;

function isFree(k: Block, x0: number, y0: number, x1: number, y1: number): boolean {
  for (const t of k.taken ?? []) if (x0 < t[2] && x1 > t[0] && y0 < t[3] && y1 > t[1]) return false;
  return true;
}

function pick<T>(rng: Rng, list: readonly T[]): T {
  return list[Math.min(list.length - 1, Math.floor(rng.next() * list.length))];
}

/** Clad a volume: ground floor, storeys, corner columns, bands. */
function clad(b: StaticBuilder, k: Block, rng: Rng): void {
  const style = STYLES[k.style];
  const w = k.x1 - k.x0;
  const wallTop = k.top + 14;
  const height = STREET_Y - wallTop;
  const upper = Math.max(0, height - GROUND);
  const n = Math.max(1, Math.round(upper / STOREY));
  const sy = upper / (n * STOREY);
  const g = STREET_Y - GROUND;
  const seed = (): number => rng.next();
  let shallow = style.modules;
  if (k.lane) {
    const least = Math.min(...style.modules.map((m) => b.reach(m)));
    shallow = style.modules.filter((m) => b.reach(m) <= Math.max(LANE_REACH, least));
  }

  const face = (cx: (t: number) => number, cz: (t: number) => number, yaw: number, length: number, front: boolean, cover = Infinity): void => {
    // Side walls are only ever seen from their own side. Their front bay stays: its fittings show past the corner.
    const sideOf = (t: number): -1 | 0 | 1 => (yaw < 0 ? (length - t > 120 ? -1 : 0) : yaw > 0 ? (t > 120 ? 1 : 0) : 0);
    const bays = Math.max(1, Math.round(length / 104));
    const bw = length / bays;
    const sx = bw / 100;
    // The rhythm of a facade: a repeating bay pattern with a few breaks in it.
    const base = Array.from({ length: bays }, () => Math.floor(seed() * style.modules.length));
    for (let f = 0; f < n; f++) {
      const y = g - f * STOREY * sy;
      if (y - STOREY * sy > cover) continue;
      for (let i = 0; i < bays; i++) {
        const t = (i + 0.5) * bw;
        const pickM = seed() < 0.24 ? Math.floor(seed() * style.modules.length) : base[i];
        const beside = !front && sideOf(t) === 0;
        const part = beside ? shallow[pickM % shallow.length] : style.modules[pickM];
        // Styles without a flat module get their fittings pressed against the wall.
        const sz = beside && k.lane ? Math.min(1, LANE_REACH / b.reach(part)) : 1;
        b.put(part, cx(t), y, cz(t), { yaw, sx, sy, sz, tint: k.tint, seed: seed(), glow: 0xffffff, side: sideOf(t) });
        if (front && b.reach(part) > FLAT) (k.taken ??= []).push([cx(t) - bw / 2, y - STOREY * sy, cx(t) + bw / 2, y]);
      }
      if (style.band && f > 0 && front) {
        for (let i = 0; i < bays; i++) b.put("band", cx((i + 0.5) * bw), y, cz((i + 0.5) * bw), { yaw, sx, tint: k.tint });
      }
    }
    // Ground floor: 200-wide shops where they fit, shutters and service walls between.
    let t = STREET_Y - GROUND > cover ? length : 0;
    while (t < length - 1) {
      const left = length - t;
      if (k.shops && front && left >= 190 && seed() < 0.8) {
        const sw = left < 390 && left > 200 ? Math.min(1.15, left / 200 > 1.4 ? 1 : left / 200) : 1;
        b.put(`shop_${Math.floor(seed() * 6)}`, cx(t + 100 * sw), STREET_Y, cz(t + 100 * sw), { yaw, sx: sw, tint: k.tint, seed: seed() });
        t += 200 * sw;
      } else {
        const bwL = left < 150 ? left : 100;
        b.put(seed() < 0.5 ? "shutter" : "ground_wall", cx(t + bwL / 2), STREET_Y, cz(t + bwL / 2), { yaw, sx: bwL / 100, tint: k.tint, seed: seed(), side: sideOf(t + bwL / 2) });
        t += bwL;
      }
    }
  };

  face((t) => k.x0 + t, () => k.zFront, 0, w, true);
  if (k.left) face(() => k.x0, (t) => k.zFront - k.depth + t, -Math.PI / 2, k.depth, false, k.coverL);
  if (k.right) face(() => k.x1, (t) => k.zFront - t, Math.PI / 2, k.depth, false, k.coverR);
  const colSy = height / STOREY;
  for (const x of [k.x0, k.x1]) b.put(style.column, x, STREET_Y, k.zFront, { sy: colSy, tint: k.tint });
}

/** Roof surface with its edges. `neon`: the glowing line of a playable roof. */
function roof(b: StaticBuilder, c: Build, k: Block, neon: boolean): void {
  const w = k.x1 - k.x0;
  const cx = (k.x0 + k.x1) / 2;
  b.put("roof", cx, k.top, k.zFront - 14, { sx: w / 100, sz: (k.depth - 14) / 100 });
  const n = Math.max(1, Math.round(w / 100));
  const sx = w / n / 100;
  for (let i = 0; i < n; i++) {
    const x = k.x0 + (i + 0.5) * (w / n);
    b.put("coping", x, k.top, k.zFront, { sx });
    b.put("parapet", x, k.top, k.zFront - k.depth + 6, { sx });
    if (neon) b.put("neon_edge", x, k.top + 17.5, k.zFront + 3.2, { sx });
  }
  const ny = Math.max(1, Math.round(k.depth / 100));
  const sd = k.depth / ny / 100;
  for (let i = 0; i < ny; i++) {
    const z = k.zFront - (i + 0.5) * (k.depth / ny);
    b.put("coping", k.x0, k.top, z, { sx: sd, yaw: -Math.PI / 2 });
    b.put("coping", k.x1, k.top, z, { sx: sd, yaw: Math.PI / 2 });
    if (neon) {
      b.put("neon_edge", k.x0 - 3.2, k.top + 17.5, z, { sx: sd, yaw: -Math.PI / 2 });
      b.put("neon_edge", k.x1 + 3.2, k.top + 17.5, z, { sx: sd, yaw: Math.PI / 2 });
    }
  }
  for (let x = k.x0 + 120; x < k.x1 - 60; x += 160) b.put("roof_seam", x, k.top, k.zFront - 16, { sz: (k.depth - 26) / 100 });
  if (neon) {
    // The ledge zone: where a hook on the wall becomes a zip.
    for (const x of [k.x0 - 2, k.x1 + 2]) {
      for (const z of [k.zFront + 2]) b.put("neon_v", x, k.top + 20, z, { sy: (LEDGE_GRAB - 34) / 100 });
    }
    const p = c.theme.primary;
    for (let x = k.x0; x < k.x1; x += 420) {
      const x1 = Math.min(k.x1, x + 420);
      c.lights.add(x, k.top + 22, k.zFront + 16, x1, k.top + 22, k.zFront + 16, 230, p, 1.1);
    }
    c.lights.add(k.x0 - 14, k.top + 24, k.zFront, k.x0 - 14, k.top + LEDGE_GRAB, k.zFront, 170, p, 0.55);
    c.lights.add(k.x1 + 14, k.top + 24, k.zFront, k.x1 + 14, k.top + LEDGE_GRAB, k.zFront, 170, p, 0.55);
  }
}

/** Stand props on a roof between two depths, back to front, without overlaps. */
function clutter(b: StaticBuilder, c: Build, k: Block, rng: Rng, density: number, front: number): void {
  const taken: [number, number, number, number][] = [];
  const back = k.zFront - k.depth + 26;
  const area = (k.x1 - k.x0) * (front - back);
  const tries = Math.round((area / 9000) * density);
  let total = 0;
  for (const p of ROOF_PROPS) total += p[3];
  for (let i = 0; i < tries; i++) {
    let r = rng.next() * total;
    let p = ROOF_PROPS[0];
    for (const q of ROOF_PROPS) {
      p = q;
      r -= q[3];
      if (r <= 0) break;
    }
    const [name, hw, dp] = p;
    // A board standing free on a roof across the street looks just like a sign of the course: nothing tells that a rope flies through it.
    if (name === "neon_frame" && front < ROAD_FAR) continue;
    if (k.x1 - k.x0 < hw * 2 + 40 || front - back < dp) continue;
    const x = k.x0 + 20 + hw + rng.next() * (k.x1 - k.x0 - 40 - 2 * hw);
    const z = back + dp / 2 + rng.next() * (front - back - dp);
    if (taken.some((t) => Math.abs(t[0] - x) < t[1] + hw + 8 && Math.abs(t[2] - z) < t[3] + dp / 2 + 6)) continue;
    taken.push([x, hw, z, dp / 2]);
    const small = hw < 60 && dp < 45;
    const yaw = small && rng.next() < 0.25 ? (rng.next() < 0.5 ? -0.35 : 0.35) : 0;
    b.put(name, x, k.top, z, { yaw, tint: 0xbcbcbc, glow: c.theme.secondary.hex, seed: rng.next(), scale: 0.92 + rng.next() * 0.16 });
    if (name === "stair_hut") c.lights.add(x, k.top - 84, z + 62, x, k.top - 84, z + 62, 190, WARM, 1.1, rng.next() < 0.2 ? rng.next() : 0);
    else if (name === "greenhouse") c.lights.add(x - 40, k.top - 40, z + 40, x + 40, k.top - 40, z + 40, 190, c.theme.secondary, 0.9);
    else if (name === "skylight") c.lights.add(x, k.top - 30, z, x, k.top - 30, z, 150, WARM, 0.7);
    else if (name === "neon_frame") {
      const id = deal(c, "hsign", 8, rng);
      b.put(`hsign_${id}`, x, k.top - 62, z + 6, { sx: 0.86, sy: 1.7, glow: 0xffffff });
      c.lights.add(x - 50, k.top - 60, z + 50, x + 50, k.top - 60, z + 50, 260, rng.next() < 0.5 ? c.theme.secondary : c.theme.accent, 1.3);
    }
  }
}

const WARM: Rgb = { hex: 0xffb46a, r: 1, g: 0.71, b: 0.42 } as Rgb;
const COOL: Rgb = { hex: 0xbfe0ff, r: 0.75, g: 0.88, b: 1 } as Rgb;

/** Signs on a front wall. `across`: on the far side of the street, where nothing can be hooked. */
function dress(b: StaticBuilder, c: Build, k: Block, rng: Rng, across: boolean): void {
  const w = k.x1 - k.x0;
  const yMin = k.top + 40;
  const yMax = STREET_Y - GROUND - 40;
  if (yMax - yMin < 60) return;
  const color = (): Rgb => pick(rng, [c.theme.secondary, c.theme.accent, c.theme.secondary, c.theme.primary]);
  const n = Math.max(1, Math.round((w / 260) * (across ? 1.5 : 1)));
  const taken = (k.taken ??= []);
  for (let i = 0; i < n; i++) {
    const r = rng.next();
    const z = k.zFront;
    const col = color();
    const kind = r < 0.55 && yMax - yMin > 150 ? "vsign" : r < 0.85 ? "hsign" : "neon";
    const gain = !across ? 1 : kind === "hsign" ? BOARD_ACROSS : SIGN_ACROSS;
    const light = across ? 1.6 * gain : 1.25;
    const s = kind === "vsign" ? 0.85 + rng.next() * 0.55 : kind === "hsign" ? 0.8 + rng.next() * 0.6 : 0.8 + rng.next() * 0.5;
    if (kind === "hsign" && w < 190 * s) continue;
    // A few throws for a spot on plain wall, clear of the other signs.
    for (let tries = 0; tries < 6; tries++) {
      if (kind === "vsign") {
        const x = i === 0 && tries < 2 ? (rng.next() < 0.5 ? k.x0 + 26 : k.x1 - 26) : k.x0 + 40 + rng.next() * (w - 80);
        const y = yMin + rng.next() * Math.max(1, yMax - yMin - 144 * s);
        if (!isFree(k, x - 24 * s, y - 6, x + 24 * s, y + 150 * s)) continue;
        taken.push([x - 40 * s, y - 14, x + 40 * s, y + 158 * s]);
        b.put(`vsign_${deal(c, "vsign", 10, rng)}`, x, y, z + 26, { scale: s, gain, flicker: rng.next() < 0.12 ? 0.8 : 0 });
        c.lights.add(x, y + 20, z + 58, x, y + 124 * s, z + 58, 210, col, light, 0);
      } else if (kind === "hsign") {
        const x = k.x0 + 95 * s + rng.next() * (w - 190 * s);
        const y = yMin + 20 + rng.next() * (yMax - yMin - 20);
        if (!isFree(k, x - 90 * s, y - 24 * s, x + 90 * s, y + 24 * s)) continue;
        taken.push([x - 98 * s, y - 34 * s, x + 98 * s, y + 34 * s]);
        b.put(`hsign_${deal(c, "hsign", 8, rng)}`, x, y, z + 12, { scale: s, gain });
        c.lights.add(x - 70 * s, y, z + 50, x + 70 * s, y, z + 50, 210, col, light, 0);
      } else {
        const x = k.x0 + 50 + rng.next() * (w - 100);
        const y = yMin + 40 + rng.next() * Math.max(1, yMax - yMin - 60);
        if (!isFree(k, x - 36 * s, y - 36 * s, x + 36 * s, y + 36 * s)) continue;
        taken.push([x - 46 * s, y - 46 * s, x + 46 * s, y + 46 * s]);
        b.put(`neon_${deal(c, "neon", 8, rng)}`, x, y, z + 14, { scale: s, gain, flicker: rng.next() < 0.3 ? 0.6 : 0 });
        c.lights.add(x, y, z + 50, x, y, z + 50, 200, col, light, 0);
      }
      break;
    }
  }
}

/** The collidable buildings. Wide ones are split into several fronts under one roof. */
function playBuildings(b: StaticBuilder, props: StaticBuilder, c: Build): void {
  for (const s of c.level.solids) {
    if (s.kind !== "building" && s.kind !== "tower") continue;
    const rng = new Rng((s.style ^ 0x51f15e) >>> 0);
    const fronts = s.kind === "tower" ? 1 : Math.max(1, Math.round(s.w / 430));
    const cuts = [s.x];
    for (let i = 1; i < fronts; i++) cuts.push(s.x + (s.w * i) / fronts + (rng.next() - 0.5) * 60);
    cuts.push(s.x + s.w);
    let last = -1;
    for (let i = 0; i < fronts; i++) {
      let style = s.kind === "tower" ? (rng.next() < 0.5 ? 5 : 1) : Math.floor(rng.next() * STYLES.length);
      if (style === last) style = (style + 1) % STYLES.length;
      last = style;
      const k: Block = {
        x0: cuts[i], x1: cuts[i + 1], top: s.y, zFront: FRONT_Z, depth: DEPTH, style, tint: pick(rng, STYLES[style].tints), shops: true,
        left: i === 0, right: i === fronts - 1, lane: true,
      };
      clad(b, k, rng);
      dress(b, c, k, rng, false);
    }
    const whole: Block = { x0: s.x, x1: s.x + s.w, top: s.y, zFront: FRONT_Z, depth: DEPTH, style: 0, tint: 0xffffff, shops: false, left: true, right: true };
    roof(b, c, whole, true);
    clutter(props, c, whole, rng, 1.5, LANE_BACK);
  }
}

/** The block across the street: a dense wall of buildings with alleys, lower where the course is open sky. */
function acrossTheStreet(b: StaticBuilder, props: StaticBuilder, c: Build, x0: number, x1: number): void {
  const rng = new Rng((c.level.seed ^ 0x2a77b1) >>> 0);
  let x = x0;
  const blocks: Block[] = [];
  while (x < x1) {
    const w = 210 + rng.next() * 260;
    const storeys = 4 + Math.floor(rng.next() * rng.next() * 9);
    const top = STREET_Y - GROUND - storeys * STOREY - 14;
    const style = Math.floor(rng.next() * STYLES.length);
    const z = ROW1_Z - Math.floor(rng.next() * 3) * 14;
    const k: Block = { x0: x, x1: x + w, top, zFront: z, depth: ROW1_DEPTH, style, tint: pick(rng, STYLES[style].tints), shops: true, left: true, right: true };
    const last = blocks[blocks.length - 1];
    if (last && x - last.x1 < 20) {
      last.coverR = top;
      k.coverL = last.top;
    }
    blocks.push(k);
    x += w + (rng.next() < 0.35 ? 90 + rng.next() * 130 : 14);
  }
  for (const k of blocks) {
    clad(b, k, rng);
    roof(b, c, k, false);
    clutter(props, c, k, rng, 0.8, k.zFront - 24);
    dress(b, c, k, rng, true);
  }
}

/** Rows of towers to the horizon. */
function skyline(add: (z: number) => StaticBuilder, c: Build, x0: number, x1: number): void {
  const rng = new Rng((c.level.seed ^ 0x71c3d) >>> 0);
  const rows: [number, number, number, number, number][] = [
    // z, spacing, spread, scale min, scale max
    [-1080, 470, 160, 0.5, 0.82],
    [-1700, 520, 260, 0.62, 1.05],
    [-2600, 560, 420, 0.75, 1.3],
    [-3900, 640, 620, 0.9, 1.6],
    [-5800, 820, 900, 1.2, 2.1],
  ];
  const tints = [0x9aa3b5, 0xb2a79f, 0x8894a8, 0xa8a4b4, 0x7f8ea0];
  const glow = [c.theme.primary.hex, c.theme.secondary.hex, c.theme.accent.hex, 0xffffff];
  for (const [z, step, spread, s0, s1] of rows) {
    const b = add(z);
    const reach = -z * 1.1 + 900;
    for (let x = x0 - reach; x < x1 + reach; x += step * (0.7 + rng.next() * 0.6)) {
      const id = Math.floor(rng.next() * 8);
      const s = s0 + rng.next() * rng.next() * (s1 - s0);
      const zz = z - rng.next() * spread;
      const p: Place = { scale: s, sy: 0.8 + rng.next() * 0.5, tint: pick(rng, tints), glow: pick(rng, glow), seed: rng.next(), yaw: rng.next() < 0.3 ? (rng.next() - 0.5) * 0.9 : 0 };
      b.put(`tower_${id}`, x, STREET_Y, zz, p);
      if (z > -2800 && rng.next() < 0.3) {
        b.put("sky_screen", x + (rng.next() - 0.5) * 80, STREET_Y - (420 + rng.next() * 500) * s, zz + 230 * s, { scale: (0.9 + rng.next() * 0.9) * Math.max(1, s), tintA: 0.05 + rng.next() * 0.05, seed: rng.next(), gain: SCREEN_FAR });
      }
    }
  }
}

function streets(b: StaticBuilder, props: StaticBuilder, c: Build, x0: number, x1: number): void {
  const rng = new Rng((c.level.seed ^ 0x3391) >>> 0);
  const strip = (name: string, zf: number, zb: number, tint = 0xffffff): void => {
    for (let x = x0; x < x1; x += 800) b.put(name, x + 400, STREET_Y, zf, { sx: 8, sz: (zf - zb) / 100, seed: 0, tint });
  };
  strip("road", 760, 90);
  strip("pavement", 90, ROAD_NEAR);
  strip("road", ROAD_NEAR, ROAD_FAR);
  strip("pavement", ROAD_FAR, FAR_GROUND_Z);
  for (let x = x0; x < x1; x += 100) {
    b.put("kerb", x + 50, STREET_Y, ROAD_NEAR);
    b.put("kerb", x + 50, STREET_Y, ROAD_FAR);
    b.put("kerb", x + 50, STREET_Y, 90);
  }
  const mid = (ROAD_NEAR + ROAD_FAR) / 2;
  for (let x = x0; x < x1; x += 84) {
    b.put("lane_dash", x, STREET_Y, mid + 38);
    b.put("lane_dash", x, STREET_Y, mid - 38);
    b.put("lane_dash", x, STREET_Y, mid, { sx: 2.1 });
  }
  for (let x = x0 + 200; x < x1; x += 1500 + rng.next() * 600) {
    b.put("crossing", x, STREET_Y, mid, { sz: 1.25 });
    props.put("traffic_light", x - 62, STREET_Y, ROAD_NEAR + 14, { yaw: Math.PI });
    props.put("traffic_light", x + 62, STREET_Y, ROAD_FAR - 14);
  }
  // Street furniture on both pavements.
  const things: [string, number][] = [["tree", 5], ["bins", 3], ["vending", 4], ["phone_booth", 2], ["kiosk", 3], ["shelter", 2], ["hydrant", 3], ["bollard", 4], ["barrier", 2], ["crowd_a", 4], ["crowd_b", 4], ["crowd_c", 4], ["scooter", 2]];
  let total = 0;
  for (const t of things) total += t[1];
  for (const z of [ROAD_NEAR + 26, ROAD_FAR - 24]) {
    for (let x = x0; x < x1; x += 90 + rng.next() * 110) {
      let r = rng.next() * total;
      let name = things[0][0];
      for (const t of things) {
        name = t[0];
        r -= t[1];
        if (r <= 0) break;
      }
      props.put(name, x, STREET_Y, z, { seed: rng.next(), glow: c.theme.secondary.hex, tint: 0xbcbcbc, yaw: name.startsWith("crowd") ? (rng.next() - 0.5) * 0.6 : 0 });
      if (name === "vending" || name === "phone_booth" || name === "kiosk" || name === "shelter") {
        const w = name === "kiosk";
        c.lights.add(x, STREET_Y - 50, z + 40, x, STREET_Y - 50, z + 40, 190, w ? WARM : c.theme.secondary, 1.1);
      }
    }
  }
  for (let x = x0; x < x1; x += 330) {
    props.put("lamp_post", x, STREET_Y, ROAD_FAR - 10);
    c.lights.add(x, STREET_Y - 214, ROAD_FAR + 66, x, STREET_Y - 214, ROAD_FAR + 66, 420, WARM, 2.4);
    props.put("lamp_post", x + 165, STREET_Y, ROAD_NEAR + 8, { yaw: Math.PI });
    c.lights.add(x + 165, STREET_Y - 214, ROAD_NEAR - 66, x + 165, STREET_Y - 214, ROAD_NEAR - 66, 420, COOL, 2);
  }
}

/** Asphalt under the towers. A set of its own: culled with the depth of the street it vanished under a high camera. */
function farGround(b: StaticBuilder, x0: number, x1: number): void {
  for (let x = x0 - FAR_GROUND_SIDE; x < x1 + FAR_GROUND_SIDE; x += 1600) b.put("road", x + 800, STREET_Y + 1, FAR_GROUND_Z, { sx: 16, sz: FAR_GROUND_DEPTH / 100, seed: 0 });
}

/** All static sets of the city, ready for `Scene3.addStatic`. */
export function buildCity(ctx: CityContext): StaticBuilder[] {
  const c: Build = { ...ctx, decks: new Map() };
  const { level, pack } = c;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const s of level.solids) {
    minX = Math.min(minX, s.x);
    maxX = Math.max(maxX, s.x + s.w);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 1000;
  }
  const near = new StaticBuilder(pack, { zNear: FRONT_Z + 60, zFar: BACK_Z, shadows: true });
  const nearProps = new StaticBuilder(pack, { zNear: FRONT_Z, zFar: BACK_Z, shadows: true });
  const ground = new StaticBuilder(pack, { zNear: 120, zFar: -900 });
  const beyond = new StaticBuilder(pack, { zNear: FAR_GROUND_Z, zFar: HORIZON_Z });
  const streetProps = new StaticBuilder(pack, { zNear: ROAD_NEAR + 60, zFar: ROAD_FAR - 60 });
  const row1 = new StaticBuilder(pack, { zNear: ROW1_Z + 60, zFar: ROW1_Z - ROW1_DEPTH - 30, far: true });
  const row1Props = new StaticBuilder(pack, { zNear: ROW1_Z, zFar: ROW1_Z - ROW1_DEPTH - 30, highOnly: true });
  playBuildings(near, nearProps, c);
  const x0 = minX - 1500;
  // Far enough to fill a 32:9 screen while the courier runs out behind the finish.
  const x1 = maxX + 3500;
  streets(ground, streetProps, c, x0, x1);
  farGround(beyond, x0, x1);
  acrossTheStreet(row1, row1Props, c, x0, x1);
  const rows: StaticBuilder[] = [];
  skyline(
    (z) => {
      const b = new StaticBuilder(pack, { zNear: z + 200, zFar: z * 1.2 });
      rows.push(b);
      return b;
    },
    c,
    minX,
    maxX + 2000,
  );
  return [near, nearProps, streetProps, ground, row1, row1Props, beyond, ...rows];
}

export type { Solid };
