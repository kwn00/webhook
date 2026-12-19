/**
 * Deterministic fixed-step simulation of one run.
 *
 * Determinism rules (see constants.ts): IEEE-754 + - * / and Math.sqrt are
 * exactly reproducible on every engine; transcendental Math functions are not,
 * so they are never used here.
 */
import {
  ANCHOR_HIT_RADIUS,
  AUTO_REFIRE_TICKS,
  AIR_DRAG,
  DT,
  GRAVITY,
  GROUND_FRICTION_PER_TICK,
  GROUND_YANK,
  HOOK_RANGE,
  LEDGE_GRAB,
  LEDGE_REEL_SPEED,
  LEDGE_VAULT_DIST,
  MANTLE,
  MAX_REEL_GAIN_PER_TICK,
  MAX_RUN_TICKS,
  MAX_SPEED,
  MIN_ROPE,
  MISS_COOLDOWN,
  PLAYER_RADIUS,
  REEL_SPEED,
  RESPAWN_TICKS,
  RING_BOOST_ADD,
  RING_BOOST_MULT,
  RING_RADIUS,
  STREET_Y,
  TICK_RATE,
} from "./constants";
import { type Level, lowerBoundX, solidsInRange } from "./level";

export const INPUT_RELEASE = 0;
export const INPUT_PRESS = 1;
export const INPUT_PRESS_AUTO = 2;
/** Give up the current attempt and respawn at the last safe roof (counts as a fall). */
export const INPUT_RESPAWN = 3;
export type InputCode = typeof INPUT_RELEASE | typeof INPUT_PRESS | typeof INPUT_PRESS_AUTO | typeof INPUT_RESPAWN;

/** One recorded input. `dx/dy` is the aim offset (manual presses only). */
export interface InputEvent {
  tick: number;
  code: InputCode;
  dx: number;
  dy: number;
}

export type FxType =
  | "fire"
  | "attach"
  | "miss"
  | "release"
  | "ring"
  | "checkpoint"
  | "fall"
  | "respawn"
  | "finish"
  | "land"
  | "vault"
  | "bump";

/** Cosmetic events for renderer/audio. Not part of the deterministic state. */
export interface FxEvent {
  type: FxType;
  x: number;
  y: number;
  /** Secondary point (rope end for fire/miss/attach). */
  x2: number;
  y2: number;
  /** 0..1 strength (speed-based). */
  power: number;
  /** Index (checkpoint / ring number) where relevant. */
  index: number;
}

export const HOOK_NONE = 0;
export const HOOK_ANCHOR = 1;
export const HOOK_SOLID = 2;

export interface SimState {
  /** Number of completed steps. Inputs for step `tick` are applied before it runs. */
  tick: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  prevX: number;
  prevY: number;
  grounded: boolean;
  /** Standing on a floating rail/sign/billboard: no friction, you slide. */
  slick: boolean;

  held: boolean;
  autoAim: boolean;
  hooked: boolean;
  hookKind: number;
  hookX: number;
  hookY: number;
  ropeLen: number;
  /** Solid index when the hook caught a roof edge (ledge zip), else -1. */
  ledge: number;
  missCooldown: number;
  refireTimer: number;

  /** Index of the last checkpoint passed (-1 = none). */
  checkpoint: number;
  /** Tick (fractional precision lost) at which each checkpoint was first passed. */
  splits: number[];
  ringsUsed: Uint8Array;
  falls: number;
  respawnTimer: number;
  /** Respawn point: last roof stood on or last checkpoint, whichever came later. */
  safeX: number;
  safeY: number;

  finished: boolean;
  timedOut: boolean;
  /** Precise finish time in ms (sub-tick interpolated). */
  finishMs: number;

  /** Fx emitted during the last step(s); consumers clear it. Disabled when null. */
  fx: FxEvent[] | null;
}

export function createSim(level: Level, withFx = false): SimState {
  return {
    tick: 0,
    x: level.start.x,
    y: level.start.y,
    vx: 0,
    vy: 0,
    prevX: level.start.x,
    prevY: level.start.y,
    grounded: true,
    slick: false,
    held: false,
    autoAim: false,
    hooked: false,
    hookKind: HOOK_NONE,
    hookX: 0,
    hookY: 0,
    ropeLen: 0,
    ledge: -1,
    missCooldown: 0,
    refireTimer: 0,
    checkpoint: -1,
    splits: [],
    ringsUsed: new Uint8Array(level.rings.length),
    falls: 0,
    respawnTimer: 0,
    safeX: level.start.x,
    safeY: level.start.y,
    finished: false,
    timedOut: false,
    finishMs: 0,
    fx: withFx ? [] : null,
  };
}

function emit(s: SimState, type: FxType, x: number, y: number, x2 = 0, y2 = 0, power = 0, index = -1): void {
  if (s.fx) s.fx.push({ type, x, y, x2, y2, power, index });
}

// ------------------------------------------------------------------ raycast

const scratch: number[] = [];

export interface RayHit {
  t: number;
  x: number;
  y: number;
  kind: number;
  /** Solid index (HOOK_SOLID) or anchor index (HOOK_ANCHOR). */
  index: number;
  /** For solids: true when a vertical face (wall) was hit. */
  wall: boolean;
}

/**
 * Cast a ray from (px,py) along unit (ux,uy) up to `range`.
 * Returns the nearest hit on a solid or anchor, or null.
 */
export function raycast(level: Level, px: number, py: number, ux: number, uy: number, range: number, anchors = true): RayHit | null {
  let bestT = range;
  let bestX = 0;
  let bestY = 0;
  let bestKind = HOOK_NONE;
  let bestIndex = -1;
  let bestWall = false;

  const ex = px + ux * range;
  const x0 = px < ex ? px : ex;
  const x1 = px < ex ? ex : px;
  const list = solidsInRange(level, x0, x1, scratch);
  const solids = level.solids;
  for (let i = 0; i < list.length; i++) {
    const s = solids[list[i]];
    // slab test
    let tmin = 0;
    let tmax = bestT;
    let wall = false;
    if (ux === 0) {
      if (px < s.x || px > s.x + s.w) continue;
    } else {
      const inv = 1 / ux;
      let t1 = (s.x - px) * inv;
      let t2 = (s.x + s.w - px) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tmin) {
        tmin = t1;
        wall = true;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }
    if (uy === 0) {
      if (py < s.y || py > s.y + s.h) continue;
    } else {
      const inv = 1 / uy;
      let t1 = (s.y - py) * inv;
      let t2 = (s.y + s.h - py) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tmin) {
        tmin = t1;
        wall = false;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) continue;
    }
    // Origin inside the rect (tmin == 0 with entry behind us): ignore.
    if (tmin <= 0) continue;
    if (tmin < bestT) {
      bestT = tmin;
      bestX = px + ux * tmin;
      bestY = py + uy * tmin;
      bestKind = HOOK_SOLID;
      bestIndex = list[i];
      bestWall = wall;
    }
  }

  if (anchors) {
    const as = level.anchors;
    const lo = lowerBoundX(as, x0 - ANCHOR_HIT_RADIUS);
    const r2 = ANCHOR_HIT_RADIUS * ANCHOR_HIT_RADIUS;
    let aT = range + ANCHOR_HIT_RADIUS;
    let aIdx = -1;
    for (let i = lo; i < as.length; i++) {
      const a = as[i];
      if (a.x > x1 + ANCHOR_HIT_RADIUS) break;
      const ax = a.x - px;
      const ay = a.y - py;
      const t = ax * ux + ay * uy;
      if (t <= 0 || t >= aT) continue;
      const perp2 = ax * ax + ay * ay - t * t;
      if (perp2 > r2) continue;
      aT = t;
      aIdx = i;
    }
    // An anchor wins unless a solid blocks the ray before reaching it.
    if (aIdx >= 0 && (bestKind === HOOK_NONE || aT < bestT)) {
      bestT = aT;
      bestX = as[aIdx].x;
      bestY = as[aIdx].y;
      bestKind = HOOK_ANCHOR;
      bestIndex = aIdx;
      bestWall = false;
    }
  }

  if (bestKind === HOOK_NONE) return null;
  return { t: bestT, x: bestX, y: bestY, kind: bestKind, index: bestIndex, wall: bestWall };
}

// --------------------------------------------------------------- auto aim

/** Fixed probe directions for auto-aim on solids, forward + upward. */
const PROBES: [number, number][] = (
  [
    [10, -4],
    [9, -5],
    [8, -6],
    [7, -7],
    [6, -8],
    [5, -9],
    [3, -10],
    [1, -10],
  ] as [number, number][]
).map(([x, y]) => {
  const l = Math.sqrt(x * x + y * y);
  return [x / l, y / l];
});

const IDEAL_X = 0.55;
const IDEAL_Y = -0.835;
const DANGER_Y = STREET_Y - 260;

/**
 * Score a potential hook point. Prefers steep, moderately forward targets whose
 * swing arc (lowest point = hook.y + rope length) stays well above the street.
 */
function aimScore(ux: number, uy: number, dist: number, dx: number, hy: number): number {
  const align = ux * IDEAL_X + uy * IDEAL_Y; // -1..1
  let sc = align * 400 - Math.abs(dx - 260) * 0.5;
  const bottom = hy + dist;
  if (bottom > DANGER_Y) sc -= (bottom - DANGER_Y) * 2;
  return sc;
}

/** Deterministically choose an auto-aim target. Returns a unit direction. */
export function autoAimDirection(level: Level, px: number, py: number): [number, number] {
  let bestScore = -Infinity;
  let bx = IDEAL_X;
  let by = IDEAL_Y;

  const as = level.anchors;
  const lo = lowerBoundX(as, px - 80);
  for (let i = lo; i < as.length; i++) {
    const a = as[i];
    if (a.x > px + HOOK_RANGE) break;
    const dx = a.x - px;
    const dy = a.y - py;
    if (dy > -30) continue;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > HOOK_RANGE || dist < 60) continue;
    const ux = dx / dist;
    const uy = dy / dist;
    // Line of sight: a solid must not be in front of the anchor.
    const hit = raycast(level, px, py, ux, uy, dist - 4, false);
    if (hit) continue;
    const sc = aimScore(ux, uy, dist, dx, a.y) + 40;
    if (sc > bestScore) {
      bestScore = sc;
      bx = ux;
      by = uy;
    }
  }

  for (let i = 0; i < PROBES.length; i++) {
    const ux = PROBES[i][0];
    const uy = PROBES[i][1];
    const hit = raycast(level, px, py, ux, uy, HOOK_RANGE, false);
    if (!hit || hit.t < 110) continue;
    const sol = level.solids[hit.index];
    const grounded = sol.kind === "building" || sol.kind === "tower";
    // Deep wall hits on buildings just pull you into the wall: avoid them.
    if (grounded && hit.wall && hit.y > sol.y + LEDGE_GRAB) continue;
    const sc = aimScore(ux, uy, hit.t, hit.x - px, hit.y) + (grounded ? -30 : 10);
    if (sc > bestScore) {
      bestScore = sc;
      bx = ux;
      by = uy;
    }
  }
  return [bx, by];
}

// ------------------------------------------------------------------- hook

export interface HookPreview {
  x: number;
  y: number;
  kind: number;
  /** Solid index when this would be a ledge zip, else -1. */
  ledge: number;
}

/**
 * Where a hook fired from (px,py) along unit (ux,uy) would attach, including
 * ledge-corner snapping. Pure; used by the sim and by the aim reticle.
 */
export function previewHook(level: Level, px: number, py: number, ux: number, uy: number): HookPreview | null {
  const hit = raycast(level, px, py, ux, uy, HOOK_RANGE);
  if (!hit) return null;
  let hx = hit.x;
  let hy = hit.y;
  let ledge = -1;
  if (hit.kind === HOOK_SOLID) {
    const b = level.solids[hit.index];
    if ((b.kind === "building" || b.kind === "tower") && hy - b.y <= LEDGE_GRAB) {
      // Caught the roof edge: snap to the corner (wall hit) and zip up.
      ledge = hit.index;
      if (hit.wall) {
        hx = hx <= b.x + b.w * 0.5 ? b.x : b.x + b.w;
        hy = b.y;
      }
    }
  }
  return { x: hx, y: hy, kind: hit.kind, ledge };
}

function fire(level: Level, s: SimState, ux: number, uy: number): void {
  const hit = previewHook(level, s.x, s.y, ux, uy);
  if (!hit) {
    s.hooked = false;
    s.hookKind = HOOK_NONE;
    s.missCooldown = MISS_COOLDOWN;
    s.refireTimer = AUTO_REFIRE_TICKS;
    emit(s, "miss", s.x, s.y, s.x + ux * HOOK_RANGE, s.y + uy * HOOK_RANGE);
    return;
  }
  const hx = hit.x;
  const hy = hit.y;
  s.ledge = hit.ledge;
  const dx = hx - s.x;
  const dy = hy - s.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  s.hooked = true;
  s.hookKind = hit.kind;
  s.hookX = hx;
  s.hookY = hy;
  s.ropeLen = s.ledge >= 0 ? dist : dist > MIN_ROPE ? dist : MIN_ROPE;
  if (s.grounded && dist > 1) {
    s.vx += (dx / dist) * GROUND_YANK;
    s.vy += (dy / dist) * GROUND_YANK;
    s.grounded = false;
  }
  emit(s, "attach", s.x, s.y, hx, hy, hit.kind === HOOK_ANCHOR ? 1 : s.ledge >= 0 ? 0.8 : 0.6);
}

function release(s: SimState): void {
  if (s.hooked) {
    const sp = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
    emit(s, "release", s.x, s.y, s.hookX, s.hookY, sp / MAX_SPEED);
  }
  s.hooked = false;
  s.hookKind = HOOK_NONE;
  s.ledge = -1;
}

function applyInput(level: Level, s: SimState, ev: InputEvent): void {
  if (ev.code === INPUT_RELEASE) {
    s.held = false;
    release(s);
    return;
  }
  if (ev.code === INPUT_RESPAWN) {
    if (s.respawnTimer === 0) {
      release(s);
      s.held = false;
      s.falls++;
      s.respawnTimer = RESPAWN_TICKS;
      emit(s, "fall", s.x, s.y, 0, 0, 0);
    }
    return;
  }
  // press (manual or auto); a press while hooked re-fires.
  release(s);
  s.held = true;
  s.autoAim = ev.code === INPUT_PRESS_AUTO || (ev.dx === 0 && ev.dy === 0);
  if (s.respawnTimer > 0 || (s.autoAim && s.missCooldown > 0)) {
    s.refireTimer = 0;
    return;
  }
  let ux: number;
  let uy: number;
  if (s.autoAim) {
    [ux, uy] = autoAimDirection(level, s.x, s.y);
  } else {
    const l = Math.sqrt(ev.dx * ev.dx + ev.dy * ev.dy);
    ux = ev.dx / l;
    uy = ev.dy / l;
  }
  emit(s, "fire", s.x, s.y, s.x + ux * HOOK_RANGE, s.y + uy * HOOK_RANGE);
  fire(level, s, ux, uy);
}

// -------------------------------------------------------------- collision

function collide(level: Level, s: SimState): void {
  const R = PLAYER_RADIUS;
  const list = solidsInRange(level, s.x - R, s.x + R, scratch);
  const solids = level.solids;
  for (let i = 0; i < list.length; i++) {
    const b = solids[list[i]];
    const left = s.x - R;
    const right = s.x + R;
    const top = s.y - R;
    const bottom = s.y + R;
    if (right <= b.x || left >= b.x + b.w || bottom <= b.y || top >= b.y + b.h) continue;
    const pushUp = bottom - b.y;
    const pushDown = b.y + b.h - top;
    const pushLeft = right - b.x;
    const pushRight = b.x + b.w - left;
    let m = pushUp;
    let side = 0;
    if (pushDown < m) {
      m = pushDown;
      side = 1;
    }
    if (pushLeft < m) {
      m = pushLeft;
      side = 2;
    }
    if (pushRight < m) {
      m = pushRight;
      side = 3;
    }
    // Corner forgiveness: clipping a roof edge by a few units lands you on it.
    if (side >= 2 && pushUp <= MANTLE && s.vy > -200) side = 0;
    if (side === 0) {
      s.y = b.y - R;
      if (s.vy > 0) {
        if (s.vy > 500 && !s.grounded) emit(s, "land", s.x, s.y, 0, 0, s.vy / MAX_SPEED);
        s.vy = 0;
      }
      s.grounded = true;
      s.slick = b.kind !== "building" && b.kind !== "tower";
      if (b.w >= 80) {
        // Respawn spot: where we stand, but keep a runway before the roof edge.
        let sx = s.x;
        const maxX = b.x + b.w - (b.w > 300 ? 160 : b.w * 0.5);
        if (sx > maxX) sx = maxX;
        if (sx < b.x + 30) sx = b.x + 30;
        s.safeX = sx;
        s.safeY = b.y - R;
      }
    } else if (side === 1) {
      s.y = b.y + b.h + R;
      if (s.vy < 0) s.vy = 0;
    } else if (side === 2) {
      s.x = b.x - R;
      if (s.vx > 0) {
        if (s.vx > 300) emit(s, "bump", s.x, s.y, 0, 0, s.vx / MAX_SPEED);
        s.vx = -s.vx * 0.15;
      }
    } else {
      s.x = b.x + b.w + R;
      if (s.vx < 0) {
        if (s.vx < -300) emit(s, "bump", s.x, s.y, 0, 0, -s.vx / MAX_SPEED);
        s.vx = -s.vx * 0.15;
      }
    }
  }
}

// ------------------------------------------------------------------- step

/** Finish a ledge zip: hop onto the roof and let go. */
function vault(level: Level, s: SimState): void {
  const b = level.solids[s.ledge];
  const R = PLAYER_RADIUS;
  let x = s.hookX;
  if (x < b.x + R + 1) x = b.x + R + 1;
  if (x > b.x + b.w - R - 1) x = b.x + b.w - R - 1;
  s.x = x;
  s.y = b.y - R;
  const sp = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
  let vx = sp * 0.55;
  if (vx < 260) vx = 260;
  s.vx = vx;
  s.vy = 0;
  s.grounded = true;
  s.slick = false;
  s.hooked = false;
  s.hookKind = HOOK_NONE;
  s.ledge = -1;
  emit(s, "vault", s.x, s.y, 0, 0, sp / MAX_SPEED);
}

function respawn(_level: Level, s: SimState): void {
  s.x = s.safeX;
  s.y = s.safeY;
  s.prevX = s.x;
  s.prevY = s.y;
  s.vx = 0;
  s.vy = 0;
  s.grounded = true;
  s.slick = false;
  s.hooked = false;
  s.hookKind = HOOK_NONE;
  s.ledge = -1;
  s.missCooldown = 0;
  s.refireTimer = 0;
  emit(s, "respawn", s.x, s.y);
}

/**
 * Advance one tick. `inputs` must be exactly the events whose tick equals
 * `s.tick`, in recorded order.
 */
export function step(level: Level, s: SimState, inputs: readonly InputEvent[] | null): void {
  if (s.finished || s.timedOut) return;

  if (s.missCooldown > 0) s.missCooldown--;

  if (inputs) {
    for (let i = 0; i < inputs.length; i++) applyInput(level, s, inputs[i]);
  }

  s.prevX = s.x;
  s.prevY = s.y;

  if (s.respawnTimer > 0) {
    s.respawnTimer--;
    if (s.respawnTimer === 0) respawn(level, s);
    s.tick++;
    if (s.tick >= MAX_RUN_TICKS) s.timedOut = true;
    return;
  }

  // Auto-aim keeps trying while held.
  if (s.held && s.autoAim && !s.hooked && s.missCooldown === 0) {
    if (s.refireTimer > 0) s.refireTimer--;
    if (s.refireTimer === 0) {
      const [ux, uy] = autoAimDirection(level, s.x, s.y);
      emit(s, "fire", s.x, s.y, s.x + ux * HOOK_RANGE, s.y + uy * HOOK_RANGE);
      fire(level, s, ux, uy);
    }
  }

  // Forces
  s.vy += GRAVITY * DT;
  let sp = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
  if (sp > 0) {
    let k = 1 - AIR_DRAG * sp * DT;
    if (k < 0.5) k = 0.5;
    s.vx *= k;
    s.vy *= k;
  }
  if (s.grounded && !s.slick) s.vx *= GROUND_FRICTION_PER_TICK;

  // Reel in
  let oldLen = 0;
  if (s.hooked) {
    oldLen = s.ropeLen;
    if (s.ledge >= 0) {
      const nl = s.ropeLen - LEDGE_REEL_SPEED * DT;
      s.ropeLen = nl > 0 ? nl : 0;
    } else {
      const nl = s.ropeLen - REEL_SPEED * DT;
      s.ropeLen = nl > MIN_ROPE ? nl : MIN_ROPE;
    }
  }

  // Integrate with sub-steps so fast movement can't tunnel through thin solids.
  sp = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
  let n = Math.ceil((sp * DT) / (PLAYER_RADIUS * 0.8));
  if (n < 1) n = 1;
  if (n > 8) n = 8;
  const sx = (s.vx * DT) / n;
  const sy = (s.vy * DT) / n;
  s.grounded = false;
  for (let i = 0; i < n; i++) {
    s.x += sx;
    s.y += sy;
    collide(level, s);
  }

  // Rope constraint
  if (s.hooked) {
    const dx = s.x - s.hookX;
    const dy = s.y - s.hookY;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (s.ledge >= 0 && d <= LEDGE_VAULT_DIST) {
      vault(level, s);
    } else if (d > s.ropeLen && d > 0) {
      const nx = dx / d;
      const ny = dy / d;
      const vr = s.vx * nx + s.vy * ny;
      if (vr > 0) {
        s.vx -= vr * nx;
        s.vy -= vr * ny;
      }
      if (oldLen > s.ropeLen && s.ledge < 0) {
        // Angular momentum: shortening a taut rope spins you faster.
        let gain = oldLen / s.ropeLen;
        if (gain > MAX_REEL_GAIN_PER_TICK) gain = MAX_REEL_GAIN_PER_TICK;
        const vr2 = s.vx * nx + s.vy * ny;
        const tx = s.vx - vr2 * nx;
        const ty = s.vy - vr2 * ny;
        s.vx = vr2 * nx + tx * gain;
        s.vy = vr2 * ny + ty * gain;
      }
      s.x = s.hookX + nx * s.ropeLen;
      s.y = s.hookY + ny * s.ropeLen;
      collide(level, s);
    }
  }

  // Speed cap
  sp = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
  if (sp > MAX_SPEED) {
    const k = MAX_SPEED / sp;
    s.vx *= k;
    s.vy *= k;
    sp = MAX_SPEED;
  }

  // Rings
  const rings = level.rings;
  if (rings.length > 0) {
    const lo = lowerBoundX(rings, s.x - RING_RADIUS);
    const r2 = RING_RADIUS * RING_RADIUS;
    for (let i = lo; i < rings.length; i++) {
      const g = rings[i];
      if (g.x > s.x + RING_RADIUS) break;
      if (s.ringsUsed[i]) continue;
      const dx = s.x - g.x;
      const dy = s.y - g.y;
      if (dx * dx + dy * dy > r2) continue;
      s.ringsUsed[i] = 1;
      if (sp > 1) {
        let ns = sp * RING_BOOST_MULT + RING_BOOST_ADD;
        if (ns > MAX_SPEED) ns = MAX_SPEED;
        const k = ns / sp;
        s.vx *= k;
        s.vy *= k;
        sp = ns;
      }
      emit(s, "ring", g.x, g.y, 0, 0, sp / MAX_SPEED, i);
    }
  }

  // Checkpoints
  const cps = level.checkpoints;
  while (s.checkpoint + 1 < cps.length && s.x >= cps[s.checkpoint + 1].x) {
    s.checkpoint++;
    if (s.splits.length <= s.checkpoint) s.splits.push(s.tick + 1);
    s.safeX = cps[s.checkpoint].spawnX;
    s.safeY = cps[s.checkpoint].spawnY;
    emit(s, "checkpoint", cps[s.checkpoint].x, s.y, 0, 0, 1, s.checkpoint);
  }

  // Finish
  if (s.x >= level.finishX) {
    let frac = 1;
    const mv = s.x - s.prevX;
    if (mv > 0) {
      frac = (level.finishX - s.prevX) / mv;
      if (frac < 0) frac = 0;
      if (frac > 1) frac = 1;
    }
    s.finished = true;
    s.finishMs = Math.round(((s.tick + frac) * 1000) / TICK_RATE);
    s.hooked = false;
    s.hookKind = HOOK_NONE;
    s.ledge = -1;
    emit(s, "finish", level.finishX, s.y, 0, 0, sp / MAX_SPEED);
    s.tick++;
    return;
  }

  // Fall
  if (s.y > STREET_Y) {
    s.falls++;
    s.hooked = false;
    s.hookKind = HOOK_NONE;
    s.ledge = -1;
    s.respawnTimer = RESPAWN_TICKS;
    emit(s, "fall", s.x, STREET_Y, 0, 0, sp / MAX_SPEED);
  }

  s.tick++;
  if (s.tick >= MAX_RUN_TICKS) s.timedOut = true;
}

/** Current speed in units/s. */
export function speedOf(s: SimState): number {
  return Math.sqrt(s.vx * s.vx + s.vy * s.vy);
}
