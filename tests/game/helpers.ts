/**
 * Shared test helpers. Browser-safe (no Node imports): scripts/browser-determinism.ts
 * bundles this module so Node and Chromium run byte-for-byte the same checks.
 */
import { planBot } from "@/game/bot";
import * as constants from "@/game/constants";
import { AIM_CLAMP, MAX_RUN_TICKS } from "@/game/constants";
import { addDays } from "@/game/day";
import { PALETTES, generateLevel, getLevel } from "@/game/generator";
import { type Anchor, type Checkpoint, type Level, type Ring, type Solid, indexLevel } from "@/game/level";
import { InputFeeder, decodeInputs, encodeInputs, simulateRun } from "@/game/replay";
import {
  INPUT_PRESS,
  INPUT_PRESS_AUTO,
  INPUT_RELEASE,
  INPUT_RESPAWN,
  type InputCode,
  type InputEvent,
  type SimState,
  createSim,
  step,
} from "@/game/sim";

/** Courses pinned in tests/golden.json. Changing this list requires `npm run test:golden`. */
export const GOLDEN_DAYS = ["2026-12-19", "2026-12-25", "2027-01-01", "2027-03-15", "2027-07-04", "2028-02-29"] as const;

export const ev = (tick: number, code: InputCode, dx = 0, dy = 0): InputEvent => ({ tick, code, dx, dy });

/**
 * Streaming cyrb53 over 32-bit words, rendered as 14 hex chars. Deliberately
 * independent of src/game/rng.ts so a broken game hash cannot mask a changed result.
 */
export class Hash {
  private h1 = 0xdeadbeef;
  private h2 = 0x41c6ce57;
  private readonly view = new DataView(new ArrayBuffer(8));

  word(w: number): this {
    this.h1 = Math.imul(this.h1 ^ w, 2654435761);
    this.h2 = Math.imul(this.h2 ^ w, 1597334677);
    return this;
  }

  /** Exact IEEE-754 bits of a double (little-endian words, so engine endianness is irrelevant). */
  num(v: number): this {
    this.view.setFloat64(0, v, true);
    return this.word(this.view.getUint32(0, true)).word(this.view.getUint32(4, true));
  }

  text(str: string): this {
    for (let i = 0; i < str.length; i++) this.word(str.charCodeAt(i));
    return this;
  }

  hex(): string {
    let h1 = this.h1;
    let h2 = this.h2;
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
    return n.toString(16).padStart(14, "0");
  }
}

export function digest(str: string): string {
  return new Hash().text(str).hex();
}

/** Exact physical state: JS number -> string is shortest round-trip, so equal strings <=> equal doubles. */
export function stateKey(s: Pick<SimState, "x" | "y" | "vx" | "vy">): string {
  return `${s.x}|${s.y}|${s.vx}|${s.vy}`;
}

/**
 * Digests of a course. `geometry` is everything the simulation reads (including
 * the spatial index: collide() resolves overlaps in bucket order), serialized
 * positionally so reordering object keys in the generator does not register.
 * `look` is purely cosmetic (name, palette, weather, solid styles).
 */
export function courseDigests(level: Level): { geometry: string; look: string } {
  const geometry = JSON.stringify([
    [level.start.x, level.start.y],
    level.finishX,
    level.checkpoints.map((c) => [c.x, c.spawnX, c.spawnY]),
    level.solids.map((s) => [s.x, s.y, s.w, s.h, s.kind]),
    level.anchors.map((a) => [a.x, a.y]),
    level.rings.map((g) => [g.x, g.y]),
    [level.bucketSize, level.bucketMinX, level.buckets],
  ]);
  const look = JSON.stringify([level.day, level.seed, level.name, level.weather, level.palette, level.solids.map((s) => s.style)]);
  return { geometry: digest(geometry), look: digest(look) };
}

/** Deterministic part of a sim state: cosmetic fx dropped, arrays copied. */
export function snapshot(s: SimState): Omit<SimState, "fx" | "ringsUsed"> & { fx: null; ringsUsed: number[] } {
  return { ...s, fx: null, splits: s.splits.slice(), ringsUsed: Array.from(s.ringsUsed) };
}

/**
 * Exact digest of everything a player can observe, every tick: position,
 * velocity, rope anchor, falls and checkpoint (doubles hashed bit for bit).
 * Unlike the float32 ghost trajectory or the final state, this catches a
 * difference that is later erased, e.g. by a respawn resetting the position.
 */
export function traceDigest(level: Level, events: readonly InputEvent[], maxTicks: number = MAX_RUN_TICKS): string {
  const s = createSim(level, false);
  const feeder = new InputFeeder(events);
  const h = new Hash();
  while (!s.finished && !s.timedOut && s.tick < maxTicks) {
    step(level, s, feeder.at(s.tick));
    h.num(s.x).num(s.y).num(s.vx).num(s.vy).word(s.falls).word(s.checkpoint + 1);
    if (s.hooked) h.word(1).num(s.hookX).num(s.hookY);
    else h.word(0);
  }
  return h.num(s.finishMs).hex();
}

export interface ReplayFingerprint {
  finished: boolean;
  finishMs: number;
  ticks: number;
  falls: number;
  splits: number[];
  rings: number;
  /** stateKey of the final state. */
  state: string;
  /** Digest of every ghost trajectory sample (float32 bits of x, y and the hooked flag). */
  trajectory: string;
  /** traceDigest of the run. */
  trace: string;
}

/** Replay inputs headlessly and summarize the run exactly. */
export function replayFingerprint(level: Level, events: readonly InputEvent[], maxTicks?: number): ReplayFingerprint {
  const { result, trajectory, state } = simulateRun(level, events, { trajectory: true, maxTicks });
  if (!trajectory) throw new Error("simulateRun returned no trajectory");
  const data = trajectory.data;
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  const parts: number[] = [];
  for (let i = 0; i < data.length; i += 4) {
    f32[0] = data[i];
    parts.push(u32[0]);
    f32[0] = data[i + 1];
    parts.push(u32[0]);
    // NaN payloads are engine-specific; only record whether the sample was hooked.
    parts.push(Number.isNaN(data[i + 2]) ? 0 : 1);
  }
  return {
    finished: result.finished,
    finishMs: result.finishMs,
    ticks: result.ticks,
    falls: result.falls,
    splits: result.splits,
    rings: result.ringsUsed,
    state: stateKey(state),
    trajectory: digest(parts.join(",")),
    trace: traceDigest(level, events, maxTicks),
  };
}

export interface BotFingerprint {
  day: string;
  course: { geometry: string; look: string };
  /** Wire-format inputs produced by planBot. */
  inputs: string;
  bot: { finished: boolean; finishMs: number; ticks: number; falls: number };
  /** The bot's inputs replayed through decodeInputs + simulateRun. */
  replay: ReplayFingerprint;
}

/** Run planBot on a day and replay its encoded inputs. */
export function botFingerprint(day: string): BotFingerprint {
  const level = getLevel(day);
  const bot = planBot(level);
  const inputs = encodeInputs(bot.events);
  const decoded = decodeInputs(inputs);
  if (!decoded) throw new Error(`planBot produced undecodable inputs for ${day}`);
  return {
    day,
    course: courseDigests(level),
    inputs,
    bot: { finished: bot.finished, finishMs: bot.finishMs, ticks: bot.ticks, falls: bot.falls },
    replay: replayFingerprint(level, decoded),
  };
}

/** mulberry32: integer-only PRNG for generating test inputs, independent of src/game/rng.ts. */
export function testRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * `prefix` events before tick `from`, followed by `length` ticks of random
 * button mashing: same-tick bursts, presses while hooked, releases while not
 * held, zero-offset and extreme manual aims, auto-aim presses and respawn
 * requests (which also land inside the respawn freeze).
 */
export function fuzzEvents(prefix: readonly InputEvent[], from: number, length: number, seed: number): InputEvent[] {
  const rand = testRng(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const out = prefix.filter((e) => e.tick < from).map((e) => ({ ...e }));
  for (let tick = from; ; ) {
    tick += rand() < 0.15 ? 0 : int(1, 30);
    if (tick >= from + length) return out;
    const r = rand();
    if (r < 0.35) out.push(ev(tick, INPUT_PRESS, int(-420, 980), int(-980, 420)));
    else if (r < 0.4) out.push(ev(tick, INPUT_PRESS, 0, 0));
    else if (r < 0.43) out.push(ev(tick, INPUT_PRESS, rand() < 0.5 ? -AIM_CLAMP : AIM_CLAMP, int(-AIM_CLAMP, AIM_CLAMP)));
    else if (r < 0.55) out.push(ev(tick, INPUT_PRESS_AUTO));
    else if (r < 0.94) out.push(ev(tick, INPUT_RELEASE));
    else out.push(ev(tick, INPUT_RESPAWN));
  }
}

/** How often a run hits the input and physics paths that ordinary play rarely reaches. */
export interface PathCoverage {
  sameTickEvents: number;
  pressWhileHooked: number;
  pressDuringRespawn: number;
  respawnDuringRespawn: number;
  releaseWhileNotHeld: number;
  zeroAimPress: number;
  falls: number;
  respawnInputs: number;
  vaults: number;
  rings: number;
  checkpoints: number;
  bumps: number;
  autoRefires: number;
}

export function pathCoverage(level: Level, events: readonly InputEvent[], maxTicks: number = MAX_RUN_TICKS): PathCoverage {
  const c: PathCoverage = {
    sameTickEvents: 0,
    pressWhileHooked: 0,
    pressDuringRespawn: 0,
    respawnDuringRespawn: 0,
    releaseWhileNotHeld: 0,
    zeroAimPress: 0,
    falls: 0,
    respawnInputs: 0,
    vaults: 0,
    rings: 0,
    checkpoints: 0,
    bumps: 0,
    autoRefires: 0,
  };
  const s = createSim(level, true);
  const feeder = new InputFeeder(events);
  while (!s.finished && !s.timedOut && s.tick < maxTicks) {
    const batch = feeder.at(s.tick);
    if (batch) {
      c.sameTickEvents += batch.length - 1;
      for (const e of batch) {
        const press = e.code === INPUT_PRESS || e.code === INPUT_PRESS_AUTO;
        if (press && s.hooked) c.pressWhileHooked++;
        if (press && s.respawnTimer > 0) c.pressDuringRespawn++;
        if (e.code === INPUT_RESPAWN && s.respawnTimer > 0) c.respawnDuringRespawn++;
        if (e.code === INPUT_RELEASE && !s.held) c.releaseWhileNotHeld++;
        if (e.code === INPUT_PRESS && e.dx === 0 && e.dy === 0) c.zeroAimPress++;
        if (e.code === INPUT_RESPAWN) c.respawnInputs++;
      }
    }
    step(level, s, batch);
    for (const f of s.fx!) {
      // A shot on a tick without input can only come from auto-aim re-firing.
      if (f.type === "fire" && !batch) c.autoRefires++;
      else if (f.type === "fall") c.falls++;
      else if (f.type === "vault") c.vaults++;
      else if (f.type === "ring") c.rings++;
      else if (f.type === "checkpoint") c.checkpoints++;
      else if (f.type === "bump") c.bumps++;
    }
    s.fx!.length = 0;
  }
  return c;
}

/** SIM_VERSION itself, and ANCHOR_RADIUS, which is visual only (the hit radius is ANCHOR_HIT_RADIUS). */
const UNPINNED_CONSTANTS = new Set(["SIM_VERSION", "ANCHOR_RADIUS"]);

/**
 * The tuning values in src/game/constants.ts. They feed physics, generation or
 * the wire format, so any change needs a bump, even one that no pinned run
 * happens to exercise.
 */
export function physicsConstants(): Record<string, number> {
  return Object.fromEntries(Object.entries(constants).filter(([name, v]) => typeof v === "number" && !UNPINNED_CONSTANTS.has(name)));
}

/** One pinned course in tests/golden.json. */
export interface GoldenCourse {
  day: string;
  /** courseDigests(...).geometry: a change needs a SIM_VERSION bump. */
  geometry: string;
  /** courseDigests(...).look: cosmetic, regenerate without a bump. */
  look: string;
}

/** One pinned run in tests/golden.json: stored inputs plus everything their replay must reproduce. */
export interface GoldenRun {
  day: string;
  /** "bot" (a planBot run) or "fuzz@<tick>" (the bot's inputs before <tick>, then fuzzEvents). */
  label: string;
  /** simulateRun maxTicks for the replay. */
  maxTicks: number;
  /** Wire-format inputs that are replayed by the test. */
  inputs: string;
  finished: boolean;
  finishMs: number;
  ticks: number;
  falls: number;
  splits: number[];
  rings: number;
  /** digest(stateKey) of the final state. */
  stateHash: string;
  trajectory: string;
  trace: string;
}

/** Fields of a GoldenRun that only change when physics or generation changes. */
export const GOLDEN_RUN_FIELDS = ["finished", "finishMs", "ticks", "falls", "splits", "rings", "stateHash", "trajectory", "trace"] as const;

export interface GoldenFile {
  note: string;
  simVersion: number;
  constants: Record<string, number>;
  /** One digest over the geometry of many cities in a row: links to any of them have to keep replaying. */
  cities: { from: string; days: number; geometry: string };
  courses: GoldenCourse[];
  runs: GoldenRun[];
}

/** (Not `getLevel`: this many would push everything else out of its cache.) */
export function citiesDigest(from: string, days: number): string {
  const all: string[] = [];
  for (let i = 0; i < days; i++) all.push(courseDigests(generateLevel(addDays(from, i))).geometry);
  return digest(all.join());
}

export function goldenCourse(day: string): GoldenCourse {
  return { day, ...courseDigests(getLevel(day)) };
}

/** Replay `inputs` on `day` and record everything the golden test pins. */
export function goldenRecord(day: string, label: string, inputs: string, maxTicks: number): GoldenRun {
  const events = decodeInputs(inputs);
  if (!events) throw new Error(`golden inputs for ${day} ${label} do not decode`);
  const fp = replayFingerprint(getLevel(day), events, maxTicks);
  return {
    day,
    label,
    maxTicks,
    inputs,
    finished: fp.finished,
    finishMs: fp.finishMs,
    ticks: fp.ticks,
    falls: fp.falls,
    splits: fp.splits,
    rings: fp.rings,
    stateHash: digest(fp.state),
    trajectory: fp.trajectory,
    trace: fp.trace,
  };
}

export interface CrossRuntimeInput {
  /** Days to run planBot on. */
  days: string[];
  courseDays: string[];
  runs: Pick<GoldenRun, "day" | "label" | "inputs" | "maxTicks">[];
}

export interface CrossRuntimeResults {
  bots: BotFingerprint[];
  courses: GoldenCourse[];
  runs: GoldenRun[];
}

/** Everything scripts/browser-determinism.ts computes in both Node and Chromium. */
export function crossRuntimeResults({ days, courseDays, runs }: CrossRuntimeInput): CrossRuntimeResults {
  return {
    bots: days.map(botFingerprint),
    courses: courseDays.map(goldenCourse),
    runs: runs.map((r) => goldenRecord(r.day, r.label, r.inputs, r.maxTicks)),
  };
}

export interface LevelSpec {
  solids?: Array<Omit<Solid, "style"> & { style?: number }>;
  anchors?: Anchor[];
  rings?: Ring[];
  checkpoints?: Checkpoint[];
  start?: { x: number; y: number };
  finishX?: number;
  bucketSize?: number;
}

/**
 * Hand-made level for focused physics tests. Defaults: a start roof spanning
 * x -500..300 with its top at y=1000, player standing at x=160, no finish.
 */
export function makeLevel(spec: LevelSpec = {}): Level {
  const solids = spec.solids ?? [{ x: -500, y: 1000, w: 800, h: 1200, kind: "building" }];
  const level: Level = {
    day: "test",
    seed: 0,
    name: "TEST LEVEL 00",
    palette: PALETTES[0],
    weather: "clear",
    start: spec.start ?? { x: 160, y: 988 },
    finishX: spec.finishX ?? 1e9,
    solids: solids.map((s) => ({ ...s, style: s.style ?? 0 })),
    anchors: (spec.anchors ?? []).slice().sort((a, b) => a.x - b.x),
    rings: (spec.rings ?? []).slice().sort((a, b) => a.x - b.x),
    checkpoints: spec.checkpoints ?? [],
    bucketSize: 0,
    bucketMinX: 0,
    buckets: [],
  };
  indexLevel(level, spec.bucketSize);
  return level;
}
