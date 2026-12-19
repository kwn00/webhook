/**
 * Procedural neon city. `generateLevel(day)` is a pure function of the day key,
 * so every client and the server validator build the exact same course.
 */
import { BUILDING_BOTTOM, COURSE_LENGTH, PLAYER_RADIUS, STREET_Y } from "./constants";
import { type Anchor, type Level, type Palette, type Ring, type Solid, type SolidKind, type Weather, indexLevel } from "./level";
import { Rng, hashString } from "./rng";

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
  if (y > STREET_Y - 160) return;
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
      const sw = rng.range(110, 170);
      addSolid(ctx, "sign", bx + rng.range(0.1, 0.5) * w, top - rng.range(250, 300), sw, rng.range(46, 64));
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

/** A descending chain of drones with a ring lane: the fast line. */
function patSpeedLane(ctx: Ctx, d: number): void {
  const { rng } = ctx;
  const k = rng.int(3, 4);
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
  const w = rng.range(240, 400);
  addBuilding(ctx, start + gap, w, top);
  ctx.x = start + gap + w;
  ctx.roof = top;
}

type Pattern = (ctx: Ctx, d: number) => void;

const PATTERNS: Pattern[] = [patRooftops, patDroneGap, patBillboardAlley, patTowerClimb, patMonorail, patCrane, patSpeedLane];

function patternWeights(d: number): number[] {
  return [
    2.2 - d * 1.4, // rooftops
    1.0 + d * 0.8, // drone gap
    1.0 + d * 0.4, // billboard alley
    d < 0.12 ? 0 : 0.6 + d * 0.6, // tower climb
    d < 0.2 ? 0 : 0.7 + d * 0.3, // monorail
    d < 0.35 ? 0 : 0.5 + d * 0.5, // crane
    0.6, // speed lane
  ];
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
    if (!ok) {
      let ax = x + rng.range(240, 320);
      let ay = roof - rng.range(300, 400);
      for (let tries = 0; tries < 6; tries++) {
        const hit = pointBlocked(ctx.solids, ax, ay, 70);
        if (!hit) break;
        ay = hit.y - 150;
        if (ay < roof - 650) {
          ax += 120;
          ay = roof - rng.range(300, 400);
        }
      }
      addAnchor(ctx, ax, ay);
    }
  }
}

/** Drop floating structures that overlap an earlier one (looks broken, rare). */
function overlapPass(ctx: Ctx): void {
  const floating = (s: Solid) => s.kind !== "building" && s.kind !== "tower";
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
    if (!ok) addAnchor(ctx, s.x - 190, s.y - 190);
  }
}

/** Remove/relocate anything stuck inside geometry. */
function cleanupPass(ctx: Ctx): void {
  for (const a of ctx.anchors) {
    for (let tries = 0; tries < 4; tries++) {
      const hit = pointBlocked(ctx.solids, a.x, a.y, 40);
      if (!hit) break;
      a.y = r(hit.y - 130);
    }
  }
  ctx.rings = ctx.rings.filter((g) => !pointBlocked(ctx.solids, g.x, g.y, 40));
}

// ------------------------------------------------------------ entry point

export function seedForDay(day: string): number {
  return hashString(`webhook:${day}`);
}

export function generateLevel(day: string): Level {
  const seed = seedForDay(day);
  const root = new Rng(seed);
  const look = root.fork("look");
  const geo = root.fork("geo");

  const palette = look.pick(PALETTES);
  const weather = look.weighted<Weather>(["clear", "rain", "fog", "snow"], [0.35, 0.4, 0.15, 0.1]);
  const num = look.int(1, 99);
  const name = `${look.pick(NAME_A)} ${look.pick(NAME_B)} ${num < 10 ? "0" + num : num}`;

  const ctx: Ctx = { rng: geo, solids: [], anchors: [], rings: [], x: 0, roof: 1000 };

  // Start roof (also acts as the left wall of the world).
  const startTop = 1000;
  addBuilding(ctx, -700, 1100, startTop);
  ctx.x = 400;
  ctx.roof = startTop;
  addAnchor(ctx, geo.range(470, 540), startTop - geo.range(340, 400));
  const start = { x: 160, y: startTop - PLAYER_RADIUS };

  const cpTargets = [COURSE_LENGTH * 0.25, COURSE_LENGTH * 0.5, COURSE_LENGTH * 0.75];
  const checkpoints = [];
  let nextCp = 0;
  let calm = 1; // patterns since a standstill point (start / checkpoint)
  while (ctx.x < COURSE_LENGTH - 700) {
    if (nextCp < cpTargets.length && ctx.x >= cpTargets[nextCp] - 700) {
      const cp = placeCheckpointRoof(ctx);
      checkpoints.push({ x: cp.gateX, spawnX: cp.spawnX, spawnY: cp.spawnY });
      nextCp++;
      calm = 1;
      continue;
    }
    const d = clamp(ctx.x / COURSE_LENGTH, 0, 1);
    const weights = patternWeights(d);
    if (calm > 0) {
      // Right after a standstill: no climbs, let the player build speed.
      weights[3] = 0;
      weights[5] = 0;
      calm--;
    }
    const pat = geo.weighted(PATTERNS, weights);
    pat(ctx, d);
  }

  // Finish roof: a long landing deck with the gate on it.
  const fGap = geo.range(160, 240);
  const fTop = geo.range(940, 1000);
  addAnchor(ctx, ctx.x + fGap * 0.5, Math.min(fTop, ctx.roof) - geo.range(300, 380));
  const fx = ctx.x + fGap;
  addBuilding(ctx, fx, 1400, fTop);
  const finishX = r(fx + 260);
  ctx.x = fx + 1400;

  overlapPass(ctx);
  coveragePass(ctx, 300, finishX);
  towerPass(ctx);
  cleanupPass(ctx);

  ctx.solids.sort((a, b) => a.x - b.x || a.y - b.y);
  ctx.anchors.sort((a, b) => a.x - b.x || a.y - b.y);
  ctx.rings.sort((a, b) => a.x - b.x || a.y - b.y);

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
