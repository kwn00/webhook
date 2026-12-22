/**
 * Procedural neon city. `generateLevel(day)` is a pure function of the day key,
 * so every client and the server validator build the exact same course.
 */
import { BUILDING_BOTTOM, COURSE_LENGTH, PLAYER_RADIUS, STREET_Y } from "./constants";
import { dayNumber } from "./day";
import { type Anchor, type Level, type Palette, type Ring, type Solid, type SolidKind, type Weather, indexLevel, lowerBoundX } from "./level";
import { Rng, hashString } from "./rng";
import { HOOK_SOLID, autoAimDirection, previewHook } from "./sim";

export const PALETTES: Palette[] = [
  {
    id: "synth",
    skyTop: "#07021a",
    skyBottom: "#2a0a4a",
    primary: "#00f0ff",
    secondary: "#ff2bd6",
    accent: "#ffe14d",
    building: "#0c0820",
    buildingEdge: "#3b1e6e",
    windows: ["#ff2bd6", "#00f0ff", "#7a5cff", "#ffe14d"],
    haze: "#ff2bd6",
  },
  {
    id: "toxic",
    skyTop: "#010907",
    skyBottom: "#0a2a20",
    primary: "#39ff88",
    secondary: "#00c2ff",
    accent: "#fffb5c",
    building: "#05110d",
    buildingEdge: "#145c43",
    windows: ["#39ff88", "#00c2ff", "#d4ff3a"],
    haze: "#1fd18a",
  },
  {
    id: "sunset",
    skyTop: "#13041d",
    skyBottom: "#5a1233",
    primary: "#ff8a1f",
    secondary: "#ff2e63",
    accent: "#ffd166",
    building: "#160817",
    buildingEdge: "#6b2445",
    windows: ["#ff8a1f", "#ff2e63", "#ffd166"],
    haze: "#ff5e3a",
  },
  {
    id: "ice",
    skyTop: "#01040e",
    skyBottom: "#0c2347",
    primary: "#7df9ff",
    secondary: "#4d7cff",
    accent: "#ff4df0",
    building: "#050b19",
    buildingEdge: "#1f3f78",
    windows: ["#7df9ff", "#4d7cff", "#c9f6ff"],
    haze: "#3a7bff",
  },
  {
    id: "crimson",
    skyTop: "#090105",
    skyBottom: "#320716",
    primary: "#ff5c8a",
    secondary: "#ffb000",
    accent: "#00f0ff",
    building: "#12040a",
    buildingEdge: "#5e1426",
    windows: ["#ff2a4d", "#ffb000", "#ff7a59"],
    haze: "#ff2a4d",
  },
  {
    id: "violet",
    skyTop: "#06021a",
    skyBottom: "#1f0a52",
    primary: "#b26bff",
    secondary: "#00ffd5",
    accent: "#ff5ca8",
    building: "#0a0620",
    buildingEdge: "#3d2385",
    windows: ["#b26bff", "#00ffd5", "#ff5ca8"],
    haze: "#7a3dff",
  },
];

const NAME_A = [
  "NEON", "CHROME", "VOLT", "HYPER", "NULL", "PIXEL", "AURORA", "PHANTOM",
  "CIRCUIT", "QUANTUM", "SYNTH", "LUMEN", "STATIC", "VECTOR", "ECHO", "PRISM",
];
const NAME_B = [
  "DISTRICT", "SPRAWL", "GRID", "BLOCK", "HEIGHTS", "WARD", "STRIP", "ARCOLOGY",
  "MILE", "SECTOR", "ARCADE", "DOCKS",
];

const ROOF_MIN = 780; // highest regular roof (smaller y = higher)
const ROOF_MAX = 1250; // lowest regular roof
const RING_MAX_Y = STREET_Y - 160; // rings hang no lower
/** The last pattern starts within this distance of COURSE_LENGTH. */
const FINALE_ROOM = 1900;
/** The tutorial stretch (gentle rooftops, one clear drone per gap) runs from the start roof to here. */
export const INTRO_END = 2000;

interface Ctx {
  rng: Rng;
  solids: Solid[];
  anchors: Anchor[];
  rings: Ring[];
  /** Right edge of the last structure; the next pattern starts with a gap. */
  x: number;
  /** Roof height of the last building. */
  roof: number;
}

const r = Math.round;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function addSolid(ctx: Ctx, kind: SolidKind, x: number, y: number, w: number, h: number): Solid {
  const s: Solid = { x: r(x), y: r(y), w: r(w), h: r(h), kind, style: ctx.rng.nextU32() & 0xffff };
  ctx.solids.push(s);
  return s;
}

function addBuilding(ctx: Ctx, x: number, w: number, top: number, kind: SolidKind = "building"): Solid {
  return addSolid(ctx, kind, x, top, w, BUILDING_BOTTOM - r(top));
}

function addAnchor(ctx: Ctx, x: number, y: number): void {
  ctx.anchors.push({ x: r(x), y: r(y) });
}

function addRing(ctx: Ctx, x: number, y: number): void {
  if (y > RING_MAX_Y) return;
  ctx.rings.push({ x: r(x), y: r(y) });
}

/** Next roof height: drops are free, climbs are kept small (rising needs momentum). */
function nextRoof(ctx: Ctx, spread: number): number {
  return clamp(ctx.roof + ctx.rng.range(-spread * 0.6, spread), ROOF_MIN, ROOF_MAX);
}

// ---------------------------------------------------------------- patterns
// Heights are relative to `base`, the higher (smaller y) of the two roofs a
// pattern connects, so hooks always sit within reach of a rooftop-level swing.

/** A few rooftops with short gaps, drones over the gaps and floating signs. */
function patRooftops(ctx: Ctx, d: number): void {
  const { rng } = ctx;
  const n = rng.int(2, 4);
  for (let i = 0; i < n; i++) {
    const gap = rng.range(80, 210 + d * 170);
    const w = rng.range(170, 380);
    const top = nextRoof(ctx, 140);
    const base = Math.min(top, ctx.roof);
    const bx = ctx.x + gap;
    if (gap > 130 || rng.chance(0.55)) {
      addAnchor(ctx, ctx.x + gap * 0.5 + rng.range(-40, 40), base - rng.range(300, 400));
    }
    addBuilding(ctx, bx, w, top);
    if (rng.chance(0.4)) {
      // Up at drone height: a hook target, not an obstacle in the flight path over the roof.
      const sw = rng.range(110, 170);
      addSolid(ctx, "sign", bx + rng.range(0.1, 0.5) * w, top - rng.range(390, 440), sw, rng.range(46, 64));
    }
    ctx.x = bx + w;
    ctx.roof = top;
  }
}

/** A wide gap bridged only by hovering drones. */
function patDroneGap(ctx: Ctx, d: number): void {
  const { rng } = ctx;
  const gap = rng.range(520, 760 + d * 620);
  const spacing = rng.range(290, 370 - d * 30);
  const k = Math.max(1, r(gap / spacing));
  const start = ctx.x;
  const top = nextRoof(ctx, 120);
  const base = Math.min(top, ctx.roof);
  let prevAy = 0;
  for (let i = 0; i < k; i++) {
    const ax = start + (gap * (i + 0.5)) / k + rng.range(-30, 30);
    const ay = base - rng.range(290, 420 - d * 40);
    addAnchor(ctx, ax, ay);
    if (i > 0 && rng.chance(0.55)) {
      const px = start + (gap * i) / k;
      addRing(ctx, px, Math.max(ay, prevAy) + rng.range(240, 320));
    }
    prevAy = ay;
  }
  const w = rng.range(220, 400);
  addBuilding(ctx, start + gap, w, top);
  ctx.x = start + gap + w;
  ctx.roof = top;
}

/** Hanging billboards over a deep alley. */
function patBillboardAlley(ctx: Ctx, d: number): void {
  const { rng } = ctx;
  const gap = rng.range(720, 1100 + d * 480);
  const start = ctx.x;
  const top = nextRoof(ctx, 120);
  const base = Math.min(top, ctx.roof);
  if (rng.chance(0.45)) {
    const lw = rng.range(150, 260);
    addBuilding(ctx, start + gap * rng.range(0.35, 0.55) - lw / 2, lw, Math.max(base + 180, 1270));
  }
  const count = Math.max(2, r(gap / rng.range(320, 420)));
  for (let i = 0; i < count; i++) {
    const w = rng.range(150, 290);
    const cx = start + (gap * (i + 0.5)) / count;
    const h = rng.range(58, 96);
    const y = base - rng.range(330, 440 - d * 40) - h;
    addSolid(ctx, "billboard", cx - w / 2, y, w, h);
    if (rng.chance(0.35)) addRing(ctx, cx + rng.range(-60, 60), y + h + rng.range(250, 310));
  }
  const w = rng.range(220, 380);
  addBuilding(ctx, start + gap, w, top);
  ctx.x = start + gap + w;
  ctx.roof = top;
}

/** A skyscraper that has to be swung over. */
function patTowerClimb(ctx: Ctx, d: number): void {
  const { rng } = ctx;
  const gap = rng.range(300, 440);
  const w = rng.range(180, 290);
  const top = ctx.roof - rng.range(110, 200 + d * 70);
  const tx = ctx.x + gap;
  addAnchor(ctx, ctx.x + gap * 0.35, ctx.roof - rng.range(320, 380));
  addAnchor(ctx, tx - rng.range(60, 120), top - rng.range(200, 260));
  addBuilding(ctx, tx, w, top, "tower");
  addAnchor(ctx, tx + w + rng.range(110, 190), top - rng.range(20, 100));
  if (rng.chance(0.5)) addRing(ctx, tx + w * 0.5, top - rng.range(110, 150));
  ctx.x = tx + w;
  ctx.roof = clamp(top + 180, ROOF_MIN, ROOF_MAX);
}

/** An elevated monorail track spanning a gap: hook anywhere underneath. */
function patMonorail(ctx: Ctx, d: number): void {
  const { rng } = ctx;
  const gap = rng.range(640, 980 + d * 300);
  const start = ctx.x;
  const top = nextRoof(ctx, 120);
  const base = Math.min(top, ctx.roof);
  const y = base - rng.range(330, 430);
  const x0 = start - rng.range(40, 140);
  const x1 = start + gap + rng.range(40, 140);
  addSolid(ctx, "bridge", x0, y, x1 - x0, 24);
  if (rng.chance(0.6)) addRing(ctx, start + gap * rng.range(0.4, 0.6), y + rng.range(300, 360));
  const w = rng.range(220, 380);
  addBuilding(ctx, start + gap, w, top);
  ctx.x = start + gap + w;
  ctx.roof = top;
}

/** A crane tower whose jib sticks out over a long gap. */
function patCrane(ctx: Ctx, d: number): void {
  const { rng } = ctx;
  const g0 = rng.range(220, 320);
  const tw = rng.range(120, 170);
  const top = ctx.roof - rng.range(90, 170);
  const tx = ctx.x + g0;
  addAnchor(ctx, ctx.x + g0 * 0.4, ctx.roof - rng.range(320, 380));
  addAnchor(ctx, tx - rng.range(70, 120), top - rng.range(200, 250));
  addBuilding(ctx, tx, tw, top, "tower");
  const armY = top - rng.range(140, 190);
  const armLen = rng.range(620, 880 + d * 160);
  addSolid(ctx, "crane", tx - 60, armY, armLen + 60 + tw, 22);
  const gap = armLen + rng.range(60, 180);
  const w = rng.range(220, 360);
  const roof = clamp(armY + rng.range(380, 470), ROOF_MIN, ROOF_MAX);
  addBuilding(ctx, tx + tw + gap, w, roof);
  if (rng.chance(0.6)) addRing(ctx, tx + tw + gap * 0.5, armY + rng.range(310, 360));
  ctx.x = tx + tw + gap + w;
  ctx.roof = roof;
}

/** A descending chain of drones with a ring lane: the fast line, over a long drop with no roof (early on: one low one). */
function patSpeedLane(ctx: Ctx, d: number): void {
  const { rng } = ctx;
  const rescue = d < 0.4;
  const k = rescue ? 3 : rng.int(3, 4);
  const spacing = rng.range(320, 390);
  const start = ctx.x;
  const top = nextRoof(ctx, 100);
  const base = Math.min(top, ctx.roof);
  let ay = base - rng.range(400, 450);
  for (let i = 0; i < k; i++) {
    const ax = start + spacing * (i + 0.6);
    addAnchor(ctx, ax, ay);
    addRing(ctx, ax + spacing * 0.5, ay + rng.range(250, 300));
    ay += rng.range(15, 45 + d * 20);
  }
  const gap = spacing * (k + 0.3);
  if (rescue) {
    const lw = rng.range(180, 280);
    addBuilding(ctx, start + (gap - lw) / 2, lw, Math.max(base + 180, 1270));
  }
  const w = rng.range(240, 400);
  addBuilding(ctx, start + gap, w, top);
  ctx.x = start + gap + w;
  ctx.roof = top;
}

/**
 * Tutorial stretch: low steps between roomy roofs with one clear drone over
 * the middle of every short gap. No floating structures, towers or cranes.
 */
function patIntro(ctx: Ctx): void {
  const { rng } = ctx;
  while (ctx.x < INTRO_END) {
    const gap = rng.range(150, 230);
    const w = rng.range(280, 420);
    const top = clamp(ctx.roof + rng.range(-50, 70), 940, 1080);
    const base = Math.min(top, ctx.roof);
    addAnchor(ctx, ctx.x + gap * 0.5 + rng.range(-20, 20), base - rng.range(330, 370));
    addBuilding(ctx, ctx.x + gap, w, top);
    ctx.x += gap + w;
    ctx.roof = top;
  }
}

interface Pattern {
  name: string;
  place: (ctx: Ctx, d: number) => void;
  /** Not before this share of the course. */
  from: number;
  weight: (d: number) => number;
  /** Climbs and long drops need speed: never right after a standstill (start roof or checkpoint). */
  needsSpeed?: boolean;
  /** Fit to be the last thing before the finish. */
  finale?: boolean;
}

const PATTERNS: Pattern[] = [
  // The breather: thins out towards the finish.
  { name: "rooftops", place: patRooftops, from: 0, weight: (d) => (d > 0.8 ? 0.4 : 2.2 - d * 1.4) },
  { name: "drones", place: patDroneGap, from: 0, weight: (d) => 1 + d * 0.8 },
  { name: "billboards", place: patBillboardAlley, from: 0, weight: (d) => 1 + d * 0.4 },
  { name: "tower", place: patTowerClimb, from: 0.12, weight: (d) => 0.6 + d * 0.6, needsSpeed: true, finale: true },
  { name: "monorail", place: patMonorail, from: 0.2, weight: (d) => 0.7 + d * 0.3 },
  { name: "crane", place: patCrane, from: 0.35, weight: (d) => 0.5 + d * 0.5, needsSpeed: true, finale: true },
  { name: "speedlane", place: patSpeedLane, from: 0.2, weight: () => 0.6, needsSpeed: true, finale: true },
];

/** In the second half, a pattern the course has not shown yet is this much more likely. */
const OVERDUE = 4;

/** Draw the next pattern. `placed` holds the names so far: never the same one three times in a row. */
function drawPattern(rng: Rng, d: number, placed: readonly string[], calm: boolean, finale: boolean): Pattern {
  const last = placed[placed.length - 1];
  const twice = last === placed[placed.length - 2] ? last : null;
  const weights = PATTERNS.map((p) => {
    if (d < p.from || p.name === twice || (calm && p.needsSpeed) || (finale && !p.finale)) return 0;
    return p.weight(d) * (d > 0.5 && !placed.includes(p.name) ? OVERDUE : 1);
  });
  return rng.weighted(PATTERNS, weights);
}

// ------------------------------------------------------------ set pieces

function placeCheckpointRoof(ctx: Ctx): { gateX: number; spawnX: number; spawnY: number } {
  const { rng } = ctx;
  const gap = rng.range(140, 240);
  const w = rng.range(460, 580);
  const top = rng.range(930, 1030);
  const bx = ctx.x + gap;
  addAnchor(ctx, ctx.x + gap * 0.5, Math.min(top, ctx.roof) - rng.range(300, 380));
  addBuilding(ctx, bx, w, top);
  const gateX = r(bx + w * 0.45);
  addAnchor(ctx, bx + w + rng.range(60, 140), top - rng.range(320, 380));
  ctx.x = bx + w;
  ctx.roof = top;
  return { gateX, spawnX: gateX + 60, spawnY: r(top) - PLAYER_RADIUS };
}

// ------------------------------------------------------------ safety passes

function pointBlocked(solids: Solid[], x: number, y: number, pad: number): Solid | null {
  for (const s of solids) {
    if (x > s.x - pad && x < s.x + s.w + pad && y > s.y - pad && y < s.y + s.h + pad) return s;
  }
  return null;
}

/** Drones keep at least this box distance from every solid. */
const ANCHOR_CLEARANCE = 44;
/** The swing zone under a drone: no floating structure may top out this close below it... */
const CAGE_DEPTH = 260;
/** ...within this horizontal half-width (you would land on it instead of swinging). */
const CAGE_HALF = 130;
/** Drones sit at least this far above a roof right under them (else the swing just scrapes the roof). */
const LOW_ROOF = 240;
/** Drones closer than this (on both axes) to an earlier one are dropped as duplicates. */
const DUP_DIST = 80;
/** Nudges tried, in order, when a drone spot is not clean. */
const SPOT_NUDGES: [number, number][] = [
  [0, 0],
  [0, -60],
  [0, -120],
  [70, 0],
  [-70, 0],
  [70, -60],
  [-70, -60],
  [0, 60],
  [140, -60],
  [0, -180],
];

/** A clean drone spot: clear of solids, nothing caging its swing, not hugging a roof, above the street. */
function anchorSpotOk(solids: Solid[], x: number, y: number): boolean {
  if (y > STREET_Y - 320) return false;
  for (const s of solids) {
    if (Math.max(s.x - x, x - (s.x + s.w), s.y - y, y - (s.y + s.h)) < ANCHOR_CLEARANCE) return false;
    if (s.y <= y || s.x >= x + CAGE_HALF || s.x + s.w <= x - CAGE_HALF) continue;
    if (s.kind === "building" || s.kind === "tower") {
      if (s.y < y + LOW_ROOF && s.x < x + 60 && s.x + s.w > x - 60) return false;
    } else if (s.y < y + CAGE_DEPTH) return false;
  }
  return true;
}

/** Nearest clean spot to (x, y) among SPOT_NUDGES (rounded), or null. */
function findSpot(solids: Solid[], x: number, y: number): Anchor | null {
  for (const [ox, oy] of SPOT_NUDGES) {
    const p = { x: r(x + ox), y: r(y + oy) };
    if (anchorSpotOk(solids, p.x, p.y)) return p;
  }
  return null;
}

/** Is there already a drone within DUP_DIST (both axes) of (x, y)? `as` is sorted by x. */
function nearAnchor(as: Anchor[], x: number, y: number): boolean {
  for (let i = lowerBoundX(as, x - DUP_DIST + 1); i < as.length && as[i].x < x + DUP_DIST; i++) {
    if (Math.abs(as[i].y - y) < DUP_DIST) return true;
  }
  return false;
}

/**
 * Add a drone at the nearest clean spot (not above `minY`) that does not
 * duplicate one, keeping `ctx.anchors` sorted by x. Returns it, or null.
 */
function placeAnchor(ctx: Ctx, x: number, y: number, minY = -Infinity): Anchor | null {
  const p = findSpot(ctx.solids, x, y);
  if (!p || p.y < minY || nearAnchor(ctx.anchors, p.x, p.y)) return null;
  const as = ctx.anchors;
  let i = lowerBoundX(as, p.x);
  while (i < as.length && as[i].x === p.x && as[i].y < p.y) i++;
  as.splice(i, 0, p);
  return p;
}

function removeAnchor(ctx: Ctx, p: Anchor): void {
  const i = ctx.anchors.indexOf(p);
  if (i >= 0) ctx.anchors.splice(i, 1);
}

/** Highest roof (smallest y) of buildings overlapping [x0, x1]. */
function roofNear(solids: Solid[], x0: number, x1: number): number {
  let best = Infinity;
  for (const s of solids) {
    if (s.kind !== "building" && s.kind !== "tower") continue;
    if (s.x + s.w < x0 || s.x > x1) continue;
    if (s.y < best) best = s.y;
  }
  return isFinite(best) ? clamp(best, ROOF_MIN, ROOF_MAX) : 1000;
}

function floating(s: Solid): boolean {
  return s.kind !== "building" && s.kind !== "tower";
}

/** Drop floating structures that overlap an earlier one (looks broken, rare). */
function overlapPass(ctx: Ctx): void {
  const kept: Solid[] = [];
  const out: Solid[] = [];
  for (const s of ctx.solids) {
    if (!floating(s)) {
      out.push(s);
      continue;
    }
    const clash = kept.some(
      (k) => s.x < k.x + k.w + 20 && s.x + s.w + 20 > k.x && s.y < k.y + k.h + 20 && s.y + s.h + 20 > k.y,
    );
    if (clash) continue;
    kept.push(s);
    out.push(s);
  }
  ctx.solids = out;
}

/**
 * Move drones that sit inside or against geometry, cage a swing or hug a roof
 * to the nearest clean spot (or drop them), drop near-duplicates, and sort.
 */
function anchorPass(ctx: Ctx): void {
  const kept: Anchor[] = [];
  for (const a of ctx.anchors) {
    const p = findSpot(ctx.solids, a.x, a.y);
    if (!p) continue;
    if (kept.some((k) => Math.abs(k.x - p.x) < DUP_DIST && Math.abs(k.y - p.y) < DUP_DIST)) continue;
    kept.push(p);
  }
  ctx.anchors = kept.sort((a, b) => a.x - b.x || a.y - b.y);
}

/** Make sure there is always something to hook ahead of the player. */
function coveragePass(ctx: Ctx, fromX: number, toX: number): void {
  const { rng } = ctx;
  for (let x = fromX; x < toX; x += 120) {
    const bx0 = x + 60;
    const bx1 = x + 470;
    const roof = roofNear(ctx.solids, x - 250, x + 650);
    const yTop = roof - 520;
    const yBot = roof - 200;
    let ok = false;
    for (const a of ctx.anchors) {
      if (a.x >= bx0 && a.x <= bx1 && a.y >= yTop && a.y <= yBot) {
        ok = true;
        break;
      }
    }
    if (!ok) {
      for (const s of ctx.solids) {
        if (s.kind === "building" || s.kind === "tower") continue;
        if (s.x + s.w >= bx0 && s.x <= bx1 && s.y + s.h >= yTop && s.y + s.h <= yBot + 40) {
          ok = true;
          break;
        }
      }
    }
    if (!ok) placeAnchor(ctx, x + rng.range(240, 320), roof - rng.range(300, 400));
  }
}

/** Tall buildings need a high anchor in front of them. */
function towerPass(ctx: Ctx): void {
  const sorted = ctx.solids.filter((s) => s.kind === "building" || s.kind === "tower").sort((a, b) => a.x - b.x);
  for (let i = 1; i < sorted.length; i++) {
    const s = sorted[i];
    const prev = sorted[i - 1];
    if (s.y > prev.y - 140) continue;
    let ok = false;
    for (const a of ctx.anchors) {
      if (a.x >= s.x - 460 && a.x <= s.x - 30 && a.y <= s.y - 90) {
        ok = true;
        break;
      }
    }
    if (!ok) placeAnchor(ctx, s.x - 190, s.y - 190);
  }
}

/** Hang depths (below a drone / under a structure) checked by `chainPass`. */
const CHAIN_HANG = [100, 200];
/**
 * Where `chainPass` tries a new drone, relative to the drone / structure
 * underside it rescues. Level-or-lower first, so a rescue chain started high
 * above the course steps back down to it instead of running on.
 */
const CHAIN_SPOTS: [number, number][] = [
  [290, 60],
  [290, 10],
  [220, 30],
  [360, 30],
  [290, -60],
];
/** A rescue drone may end up (after nudges) at most this much higher than what it rescues. */
const CHAIN_MAX_RISE = 80;
/** Standing spots checked on every roof are this far apart. */
const STAND_STEP = 36;
/** Where `chainPass` tries a drone for a roof spot with nothing ahead (relative to the roof top). */
const STAND_SPOTS: [number, number][] = [
  [260, -340],
  [200, -360],
  [320, -320],
  [260, -400],
  [140, -330],
];

/**
 * From a dead hang at (x, y), does auto-aim pick something ahead? Further
 * along the same structure's underside counts (its far end is checked too).
 */
function leadsOn(level: Level, x: number, y: number): boolean {
  const [ux, uy] = autoAimDirection(level, x, y);
  const hit = previewHook(level, x, y, ux, uy);
  return hit !== null && hit.x > x + (hit.kind === HOOK_SOLID ? 20 : 60);
}

/**
 * One-button players must never be stranded. Standing still anywhere on a roof
 * (falls lead back to the last roof passed, so a roof with nothing in reach
 * would trap even manual aimers), and hanging dead under any drone or floating
 * structure, auto-aim (the same code the sim runs) has to find a hook ahead.
 * Where it cannot, add a drone ahead and check again.
 */
function chainPass(ctx: Ctx, level: Level, startX: number, finishX: number): void {
  for (const s of ctx.solids) {
    if (s.kind !== "building" && s.kind !== "tower") continue;
    for (let x = s.x - 6; x < s.x + s.w + PLAYER_RADIUS; x += STAND_STEP) {
      const y = s.y - PLAYER_RADIUS;
      if (x < startX || x >= finishX || pointBlocked(ctx.solids, x, y, PLAYER_RADIUS - 1)) continue;
      if (leadsOn(level, x, y)) continue;
      for (const [ox, oy] of STAND_SPOTS) {
        const p = placeAnchor(ctx, x + ox, s.y + oy);
        if (!p) continue;
        if (leadsOn(level, x, y)) break;
        removeAnchor(ctx, p);
      }
    }
  }
  const spots: { x: number; y: number }[] = [];
  for (const s of ctx.solids) {
    if (s.kind === "building" || s.kind === "tower") continue;
    spots.push({ x: r(s.x + s.w * 0.5), y: s.y + s.h }, { x: s.x + s.w - 12, y: s.y + s.h });
  }
  const check = (hx: number, hy: number): void => {
    for (const depth of CHAIN_HANG) {
      const y = hy + depth;
      if (pointBlocked(ctx.solids, hx, y, PLAYER_RADIUS + 2) || leadsOn(level, hx, y)) continue;
      for (const [ox, oy] of CHAIN_SPOTS) {
        const p = placeAnchor(ctx, hx + ox, hy + oy, hy - CHAIN_MAX_RISE);
        if (!p) continue;
        if (leadsOn(level, hx, y)) break;
        removeAnchor(ctx, p);
      }
    }
  };
  for (const p of spots) if (p.x < finishX - 300) check(p.x, p.y);
  // Drones added here are checked too (the list grows behind the cursor).
  for (let i = 0; i < ctx.anchors.length; i++) {
    const a = ctx.anchors[i];
    if (a.x >= finishX - 300) break;
    check(a.x, a.y);
  }
}

/** Rings keep this box distance from every solid. */
const RING_CLEARANCE = 40;
/** No stretch of the course should be longer than this without a ring. */
const RING_GAP = 4500;
/** Such a ring hangs this far below a hook, where the swing bottoms out. */
const RING_DROP = 280;

/**
 * Drop rings stuck inside geometry, then break up every long stretch without
 * one: a ring goes under the drone or floating structure nearest to its middle
 * that has room for it.
 */
function ringPass(ctx: Ctx, startX: number, finishX: number): void {
  const rings = ctx.rings.filter((g) => !pointBlocked(ctx.solids, g.x, g.y, RING_CLEARANCE)).sort((a, b) => a.x - b.x || a.y - b.y);
  const hooks = [...ctx.anchors, ...ctx.solids.filter(floating).map((s) => ({ x: r(s.x + s.w * 0.5), y: s.y + s.h }))];
  for (let i = 0; i <= rings.length; ) {
    const x0 = i > 0 ? rings[i - 1].x : startX;
    const x1 = i < rings.length ? rings[i].x : finishX;
    let best: Ring | null = null;
    if (x1 - x0 > RING_GAP) {
      const mid = (x0 + x1) / 2;
      let off = (x1 - x0) * 0.3;
      for (const h of hooks) {
        const y = h.y + RING_DROP;
        if (Math.abs(h.x - mid) >= off || y > RING_MAX_Y || pointBlocked(ctx.solids, h.x, y, RING_CLEARANCE)) continue;
        off = Math.abs(h.x - mid);
        best = { x: h.x, y };
      }
    }
    if (best) rings.splice(i, 0, best);
    else i++;
  }
  ctx.rings = rings;
}

// ------------------------------------------------------------ daily look
//
// Dealt from decks, so that a city never looks like the one of the day before.
// Each deck is seeded by its own number: a day needs no other day's course.

/** `cards` in random order. */
function shuffled<T>(cards: readonly T[], rng: Rng): T[] {
  const out = cards.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function deck<T>(cards: readonly T[], label: string, index: number): T[] {
  return shuffled(cards, new Rng(hashString(`${label}:${index}`)));
}

/** Day `n`'s card from decks of different cards: all of them come up before one returns, and never two days running. */
function dealt<T>(cards: readonly T[], label: string, n: number): T {
  const index = Math.floor(n / cards.length);
  const order = deck(cards, label, index);
  // Leaves the last card alone, which is all the next deck looks at.
  if (order[0] === deck(cards, label, index - 1)[cards.length - 1]) [order[0], order[1]] = [order[1], order[0]];
  return order[n - index * cards.length];
}

/** Twenty days of weather. */
const WEATHER: readonly Weather[] = [
  ...Array<Weather>(7).fill("clear"),
  ...Array<Weather>(8).fill("rain"),
  ...Array<Weather>(3).fill("fog"),
  ...Array<Weather>(2).fill("snow"),
];

/** Day `n`'s weather: never the same three days in a row. */
function weatherOf(n: number): Weather {
  const index = Math.floor(n / WEATHER.length);
  const rng = new Rng(hashString(`weather:${index}`));
  const last = WEATHER.length - 1;
  let order: Weather[];
  // Different days at both ends of every deck keep the seam between two decks safe as well.
  do order = shuffled(WEATHER, rng);
  while (order[0] === order[1] || order[last] === order[last - 1] || order.some((w, i) => i > 1 && w === order[i - 1] && w === order[i - 2]));
  return order[n - index * WEATHER.length];
}

// ------------------------------------------------------------ entry point

export function seedForDay(day: string): number {
  return hashString(`webhook:${day}`);
}

/** Where a pattern was placed (tests and tuning tools). */
export interface CourseSection {
  name: string;
  x0: number;
  x1: number;
}

/** `sections`, when given, receives the course's patterns in order. */
export function generateLevel(day: string, sections: CourseSection[] = []): Level {
  const seed = seedForDay(day);
  const root = new Rng(seed);
  const look = root.fork("look");
  const geo = root.fork("geo");

  const n = dayNumber(day) - 1;
  const palette = dealt(PALETTES, "palette", n);
  const weather = weatherOf(n);
  const num = look.int(1, 99);
  const name = `${dealt(NAME_A, "name", n)} ${look.pick(NAME_B)} ${num < 10 ? "0" + num : num}`;

  const ctx: Ctx = { rng: geo, solids: [], anchors: [], rings: [], x: 0, roof: 1000 };

  // Start roof (also acts as the left wall of the world).
  const startTop = 1000;
  addBuilding(ctx, -700, 1100, startTop);
  ctx.x = 400;
  ctx.roof = startTop;
  const start = { x: 160, y: startTop - PLAYER_RADIUS };
  patIntro(ctx);

  const cpTargets = [COURSE_LENGTH * 0.25, COURSE_LENGTH * 0.5, COURSE_LENGTH * 0.75];
  const checkpoints = [];
  let nextCp = 0;
  let calm = true; // nothing placed yet since a standstill point (start / checkpoint)
  let finale = false;
  const placed: string[] = [];
  while (!finale) {
    if (nextCp < cpTargets.length && ctx.x >= cpTargets[nextCp] - 700) {
      const cp = placeCheckpointRoof(ctx);
      checkpoints.push({ x: cp.gateX, spawnX: cp.spawnX, spawnY: cp.spawnY });
      nextCp++;
      calm = true;
      continue;
    }
    finale = ctx.x >= COURSE_LENGTH - FINALE_ROOM;
    const d = clamp(ctx.x / COURSE_LENGTH, 0, 1);
    const p = drawPattern(geo, d, placed, calm, finale);
    const x0 = ctx.x;
    p.place(ctx, d);
    placed.push(p.name);
    sections.push({ name: p.name, x0, x1: ctx.x });
    calm = false;
  }

  // Finish roof: a long landing deck with the gate on it.
  const fGap = geo.range(160, 240);
  const fTop = geo.range(940, 1000);
  addAnchor(ctx, ctx.x + fGap * 0.5, Math.min(fTop, ctx.roof) - geo.range(300, 380));
  const fx = ctx.x + fGap;
  addBuilding(ctx, fx, 1400, fTop);
  const finishX = r(fx + 260);
  // Behind the gate: whoever stops just short of the finish still has a hook ahead.
  addAnchor(ctx, finishX + 140, fTop - geo.range(300, 360));

  overlapPass(ctx);
  ctx.solids.sort((a, b) => a.x - b.x || a.y - b.y);
  anchorPass(ctx);
  coveragePass(ctx, 300, finishX);
  towerPass(ctx);
  ringPass(ctx, start.x, finishX);

  const level: Level = {
    day,
    seed,
    name,
    palette,
    weather,
    start,
    finishX,
    solids: ctx.solids,
    anchors: ctx.anchors,
    rings: ctx.rings,
    checkpoints,
    bucketSize: 256,
    bucketMinX: 0,
    buckets: [],
  };
  indexLevel(level);
  // Needs the finished, indexed course: it asks the real auto-aim.
  chainPass(ctx, level, start.x, finishX);
  return level;
}

const levelCache = new Map<string, Level>();
/** Memoized `generateLevel` (levels are immutable once built). */
export function getLevel(day: string): Level {
  let lv = levelCache.get(day);
  if (!lv) {
    lv = generateLevel(day);
    if (levelCache.size > 32) levelCache.clear();
    levelCache.set(day, lv);
  }
  return lv;
}
