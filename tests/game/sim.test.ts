import { beforeAll, describe, expect, it } from "vitest";
import { planBot } from "@/game/bot";
import {
  ANCHOR_HIT_RADIUS,
  AUTO_REFIRE_TICKS,
  DT,
  GROUND_YANK,
  HOOK_RANGE,
  LEDGE_GRAB,
  MAX_RUN_TICKS,
  MAX_SPEED,
  MIN_ROPE,
  MISS_COOLDOWN,
  PLAYER_RADIUS,
  REEL_SPEED,
  RESPAWN_TICKS,
  RING_BOOST_ADD,
  RING_BOOST_MULT,
  SLICK_SLIDE_SPEED,
  STREET_Y,
  TICK_RATE,
} from "@/game/constants";
import { generateLevel, getLevel } from "@/game/generator";
import { type Level, indexLevel } from "@/game/level";
import { InputFeeder, simulateRun } from "@/game/replay";
import { Rng } from "@/game/rng";
import {
  HOOK_ANCHOR,
  HOOK_NONE,
  HOOK_SOLID,
  INPUT_PRESS,
  INPUT_PRESS_AUTO,
  INPUT_RELEASE,
  INPUT_RESPAWN,
  type InputEvent,
  type SimState,
  autoAimDirection,
  createSim,
  previewHook,
  raycast,
  speedOf,
  step,
} from "@/game/sim";
import { ev, fuzzEvents, makeLevel, snapshot, stateKey } from "./helpers";

const TICK_MS = 1000 / TICK_RATE;
/** Resting height on the default makeLevel start roof (top y = 1000). */
const REST_Y = 1000 - PLAYER_RADIUS;
/**
 * Spawn points sit 1 unit above the roof, so the player drops onto it during
 * the first ticks; after this many ticks the idle state is a fixed point.
 */
const SETTLE_TICKS = 10;

/** Step a fresh sim through `events` until `untilTick` (or the run ends). */
function runTo(level: Level, events: readonly InputEvent[], untilTick: number, withFx = false): SimState {
  const s = createSim(level, withFx);
  const feeder = new InputFeeder(events);
  while (s.tick < untilTick && !s.finished && !s.timedOut) step(level, s, feeder.at(s.tick));
  return s;
}

function stepN(level: Level, s: SimState, n: number, inputs: readonly InputEvent[] | null = null): void {
  for (let i = 0; i < n; i++) step(level, s, i === 0 ? inputs : null);
}

/** Put the player in open air with the given velocity. */
function launch(s: SimState, x: number, y: number, vx: number, vy: number): void {
  s.x = s.prevX = x;
  s.y = s.prevY = y;
  s.vx = vx;
  s.vy = vy;
  s.grounded = false;
}

/** Step `n` ticks feeding `inputs[tick]`; returns the fx emitted as "tick:type". */
function fxLog(level: Level, s: SimState, n: number, inputs: Record<number, InputEvent[]> = {}): string[] {
  const log: string[] = [];
  for (let i = 0; i < n; i++) {
    const tick = s.tick;
    s.fx!.length = 0;
    step(level, s, inputs[tick] ?? null);
    for (const f of s.fx!) log.push(`${tick}:${f.type}`);
  }
  return log;
}

const BOT_DAYS = ["2026-12-19", "2026-12-21", "2027-01-01"];
const botRuns = new Map<string, InputEvent[]>();

beforeAll(() => {
  for (const day of BOT_DAYS) {
    const bot = planBot(getLevel(day));
    expect(bot.finished, `planBot should finish ${day}`).toBe(true);
    botRuns.set(day, bot.events);
  }
});

describe("determinism", () => {
  it("same level + inputs twice -> identical full state and trajectory", () => {
    for (const day of BOT_DAYS) {
      const events = botRuns.get(day)!;
      const a = simulateRun(getLevel(day), events, { trajectory: true });
      // A freshly generated level object must behave exactly like the cached one.
      const b = simulateRun(generateLevel(day), events, { trajectory: true });
      expect(snapshot(b.state)).toEqual(snapshot(a.state));
      expect(b.result).toEqual(a.result);
      expect(b.trajectory!.data).toEqual(a.trajectory!.data);
    }
  });

  it("interleaved sims on different levels do not leak state through shared buffers", () => {
    const [d1, d2] = BOT_DAYS;
    const l1 = getLevel(d1);
    const l2 = getLevel(d2);
    const s1 = createSim(l1);
    const s2 = createSim(l2);
    const f1 = new InputFeeder(botRuns.get(d1)!);
    const f2 = new InputFeeder(botRuns.get(d2)!);
    while (!s1.finished || !s2.finished) {
      if (!s1.finished) step(l1, s1, f1.at(s1.tick));
      if (!s2.finished) step(l2, s2, f2.at(s2.tick));
    }
    expect(snapshot(s1)).toEqual(snapshot(simulateRun(l1, botRuns.get(d1)!).state));
    expect(snapshot(s2)).toEqual(snapshot(simulateRun(l2, botRuns.get(d2)!).state));
  });

  it("cosmetic fx collection does not influence the simulation", () => {
    const day = BOT_DAYS[1];
    const level = getLevel(day);
    const events = botRuns.get(day)!;
    const s = createSim(level, true);
    const feeder = new InputFeeder(events);
    const seen = new Set<string>();
    while (!s.finished) {
      step(level, s, feeder.at(s.tick));
      for (const f of s.fx!) seen.add(f.type);
      s.fx!.length = 0;
    }
    expect(snapshot(s)).toEqual(snapshot(simulateRun(level, events).state));
    expect(seen).toContain("attach");
    expect(seen).toContain("finish");
  });
});

describe("timer semantics", () => {
  it("with no input the player settles on the start roof and stays there", () => {
    const level = getLevel("2026-12-19");
    const roof = level.solids.find((b) => b.kind === "building" && b.x < level.start.x && level.start.x < b.x + b.w)!;
    const s = runTo(level, [], 10 * TICK_RATE);
    expect(s.tick).toBe(1200);
    expect(s.x).toBe(level.start.x);
    expect(s.y).toBe(roof.y - PLAYER_RADIUS);
    expect(s.vx).toBe(0);
    expect(s.vy).toBe(0);
    expect(s.grounded).toBe(true);
    expect(s.finished || s.timedOut).toBe(false);
    expect(s.falls).toBe(0);
    expect(s.checkpoint).toBe(-1);
  });

  // Spawn points (level.start, checkpoint spawnY, the roof safe spot) rest exactly on
  // the roof, so a press on the first ticks after any (re)spawn gets GROUND_YANK.
  it("a spawned or respawned player is already resting on the roof", () => {
    const level = getLevel("2026-12-19");
    const s = createSim(level);
    const restY = s.y;
    for (let i = 0; i < SETTLE_TICKS; i++) {
      step(level, s, null);
      expect([s.grounded, s.y]).toEqual([true, restY]);
    }
    stepN(level, s, RESPAWN_TICKS, [ev(s.tick, INPUT_RESPAWN)]);
    expect(s.y).toBe(s.safeY);
    for (let i = 0; i < SETTLE_TICKS; i++) {
      step(level, s, null);
      expect([s.grounded, s.y]).toEqual([true, s.safeY]);
    }
  });

  it("idling is a fixed point once settled", () => {
    const level = getLevel("2026-12-19");
    const settled = snapshot(runTo(level, [], SETTLE_TICKS));
    const later = snapshot(runTo(level, [], 600));
    expect({ ...later, tick: settled.tick }).toEqual(settled);
  });

  it("delaying the first press by 120 ticks delays the finish by exactly 1000 ms", () => {
    const course = makeLevel({
      solids: [{ x: -500, y: 1000, w: 3000, h: 1200, kind: "building" }],
      anchors: [{ x: 450, y: 650 }],
      finishX: 600,
    });
    const run = (k: number) =>
      simulateRun(course, [ev(k, INPUT_PRESS, 290, -338), ev(k + 80, INPUT_RELEASE)], { trajectory: true });
    const a = run(SETTLE_TICKS);
    const b = run(SETTLE_TICKS + 120);
    expect(a.result.finished).toBe(true);
    expect(b.result.finished).toBe(true);
    expect(b.result.ticks - a.result.ticks).toBe(120);
    expect(b.result.finishMs - a.result.finishMs).toBe(1000);
    expect(b.trajectory!.data.subarray((SETTLE_TICKS + 120) * 4)).toEqual(a.trajectory!.data.subarray(SETTLE_TICKS * 4));
  });
});

describe("falls and respawns", () => {
  it("falling below STREET_Y counts a fall and respawns at the safe spot after RESPAWN_TICKS", () => {
    const level = makeLevel();
    const s = createSim(level, true);
    launch(s, 600, 1300, 0, 0);
    let guard = 0;
    while (s.falls === 0 && guard++ < 1000) step(level, s, null);
    expect(s.falls).toBe(1);
    expect(s.y).toBeGreaterThan(STREET_Y);
    expect(s.respawnTimer).toBe(RESPAWN_TICKS);
    expect(s.fx!.some((f) => f.type === "fall")).toBe(true);

    const fallTick = s.tick;
    const fallX = s.x;
    const fallY = s.y;
    stepN(level, s, RESPAWN_TICKS - 1);
    expect([s.x, s.y, s.respawnTimer]).toEqual([fallX, fallY, 1]);
    step(level, s, null);
    expect(s.tick).toBe(fallTick + RESPAWN_TICKS);
    expect([s.x, s.y, s.vx, s.vy]).toEqual([level.start.x, level.start.y, 0, 0]);
    expect(s.grounded).toBe(true);
    expect(s.respawnTimer).toBe(0);
    expect(s.fx!.some((f) => f.type === "respawn")).toBe(true);
    // Respawning does not stop the clock and does not count twice.
    stepN(level, s, 10);
    expect(s.falls).toBe(1);
    expect(s.tick).toBe(fallTick + RESPAWN_TICKS + 10);
  });

  it("respawn input (code 3) counts a fall, freezes the player and returns to the safe spot", () => {
    const day = BOT_DAYS[1];
    const level = getLevel(day);
    const events = botRuns.get(day)!.filter((e) => e.tick < 400);
    const s = runTo(level, events, 400, true);
    const { x, y, safeX, safeY, falls } = s;
    expect(s.respawnTimer).toBe(0);

    step(level, s, [ev(400, INPUT_RESPAWN)]);
    expect(s.falls).toBe(falls + 1);
    expect(s.held).toBe(false);
    expect(s.hooked).toBe(false);
    expect(s.fx!.some((f) => f.type === "fall")).toBe(true);

    // A second respawn request and presses during the countdown are ignored.
    step(level, s, [ev(401, INPUT_RESPAWN), ev(401, INPUT_PRESS, 100, -300)]);
    expect(s.falls).toBe(falls + 1);
    expect(s.hooked).toBe(false);
    step(level, s, [ev(402, INPUT_RELEASE)]);

    while (s.tick < 400 + RESPAWN_TICKS - 1) step(level, s, null);
    expect([s.x, s.y]).toEqual([x, y]);
    step(level, s, null);
    expect(s.tick).toBe(400 + RESPAWN_TICKS);
    expect([s.x, s.y, s.vx, s.vy]).toEqual([safeX, safeY, 0, 0]);
    expect(s.grounded).toBe(true);
  });

  it("standing on a roof at least 80 wide moves the respawn point there, keeping a runway, never back; floating tops never do", () => {
    const top = 900;
    const level = makeLevel({
      solids: [
        { x: -500, y: 1000, w: 800, h: 1200, kind: "building" },
        { x: 600, y: top, w: 300, h: 1300, kind: "building" },
        { x: 1100, y: top, w: 400, h: 1300, kind: "building" },
        { x: 1700, y: top, w: 79, h: 40, kind: "sign" },
        { x: 2000, y: top, w: 80, h: 40, kind: "sign" },
      ],
    });
    const s = createSim(level);
    const landAt = (x: number) => {
      launch(s, x, top - PLAYER_RADIUS - 5, 0, 0);
      stepN(level, s, 30);
      expect(s.y).toBe(top - PLAYER_RADIUS);
      const hover = top - PLAYER_RADIUS - s.safeY;
      expect(hover >= 0 && hover <= 1).toBe(true);
      return s.safeX;
    };
    expect(landAt(880)).toBe(600 + 300 / 2); // narrow roof: the runway is half its width
    expect(landAt(1105)).toBe(1100 + 30);
    expect(landAt(1450)).toBe(1100 + 400 - 160); // wide roof: 160 units of runway
    expect(landAt(1105)).toBe(1100 + 400 - 160);
    expect(landAt(700)).toBe(1100 + 400 - 160); // back on an earlier roof
    expect(landAt(1740)).toBe(1100 + 400 - 160); // 79 wide: too narrow to respawn on
    expect(landAt(2070)).toBe(1100 + 400 - 160); // a sign is never a respawn spot
  });

  it("flying over a roof moves the respawn point there without touching it, but not to a spot something stands on", () => {
    const top = 1000;
    const level = makeLevel({
      solids: [
        { x: -500, y: top, w: 800, h: 1200, kind: "building" },
        { x: 600, y: top, w: 400, h: 1200, kind: "building" },
        { x: 1200, y: top, w: 200, h: 1200, kind: "building" },
        { x: 1600, y: top, w: 400, h: 1200, kind: "building" },
        { x: 1800, y: top - 60, w: 80, h: 1260, kind: "tower" }, // on the runway spot (1840) of the roof before it
      ],
    });
    const s = createSim(level);
    launch(s, 400, 300, 2000, -300);
    const seen: number[] = [];
    while (s.x < 2100) {
      step(level, s, null);
      expect(s.grounded).toBe(false);
      expect(s.safeX).toBeLessThanOrEqual(s.x);
      if (s.safeX !== seen[seen.length - 1]) seen.push(s.safeX);
    }
    // Roof by roof, as each spot is passed; the tower's own spot comes instead of the blocked one.
    expect(seen).toEqual([level.start.x, 1000 - 160, 1300, 1840]);
    expect(s.safeY).toBe(top - 60 - PLAYER_RADIUS);

    const { safeX, safeY } = s;
    launch(s, 1300, 300, -500, 0); // swinging back does not undo it
    stepN(level, s, 60);
    expect([s.safeX, s.safeY]).toEqual([safeX, safeY]);
  });

  it("respawn returns to the last checkpoint once one has been passed", () => {
    const day = BOT_DAYS[0];
    const level = getLevel(day);
    const events = botRuns.get(day)!;
    const passTick = simulateRun(level, events).result.splits[0];
    const s = runTo(level, events, passTick);
    expect(s.checkpoint).toBe(0);
    expect([s.safeX, s.safeY]).toEqual([level.checkpoints[0].spawnX, level.checkpoints[0].spawnY]);
    stepN(level, s, RESPAWN_TICKS, [ev(s.tick, INPUT_RESPAWN)]);
    expect([s.x, s.y]).toEqual([level.checkpoints[0].spawnX, level.checkpoints[0].spawnY]);
  });
});

describe("finish", () => {
  it("interpolates the finish time inside the finishing tick", () => {
    for (const day of BOT_DAYS) {
      const level = getLevel(day);
      const { result, state } = simulateRun(level, botRuns.get(day)!);
      const tick = result.ticks - 1; // the step during which the gate was crossed
      expect(result.finished).toBe(true);
      expect(result.finishMs).toBeGreaterThanOrEqual(Math.floor(tick * TICK_MS));
      expect(result.finishMs).toBeLessThanOrEqual(Math.ceil((tick + 1) * TICK_MS));
      expect(state.prevX).toBeLessThan(level.finishX);
      expect(state.x).toBeGreaterThanOrEqual(level.finishX);
      const frac = (level.finishX - state.prevX) / (state.x - state.prevX);
      expect(result.finishMs).toBe(Math.round((tick + frac) * TICK_MS));
    }
  });

  it("resolves sub-tick differences on a hand-made gate", () => {
    const times = [600, 605, 610, 615].map((finishX) => {
      const level = makeLevel({ solids: [{ x: -500, y: 1000, w: 3000, h: 1200, kind: "building" }], finishX });
      const s = createSim(level);
      s.x = s.prevX = 590;
      s.y = REST_Y;
      s.vx = 2400;
      stepN(level, s, 2);
      expect(s.finished).toBe(true);
      return s.finishMs;
    });
    // ~20 units per tick: gates 5 units apart land in the same tick but get distinct times.
    expect(new Set(times).size).toBe(times.length);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(times[times.length - 1] - times[0]).toBeLessThan(TICK_MS);
  });

  it("step is a no-op after the finish", () => {
    const day = BOT_DAYS[0];
    const { state } = simulateRun(getLevel(day), botRuns.get(day)!);
    const before = snapshot(state);
    step(getLevel(day), state, [ev(state.tick, INPUT_PRESS_AUTO)]);
    expect(snapshot(state)).toEqual(before);
  });
});

describe("speed cap", () => {
  it("never exceeds MAX_SPEED at the end of any tick of a real run", () => {
    for (const day of BOT_DAYS) {
      const level = getLevel(day);
      const s = createSim(level);
      const feeder = new InputFeeder(botRuns.get(day)!);
      let top = 0;
      while (!s.finished) {
        step(level, s, feeder.at(s.tick));
        top = Math.max(top, speedOf(s));
      }
      expect(top).toBeLessThanOrEqual(MAX_SPEED * (1 + 1e-12));
    }
  });

  it("clamps an absurd velocity and boosts from rings", () => {
    const level = makeLevel({ rings: [{ x: 1000, y: 500 }] });
    const s = createSim(level);
    launch(s, 400, 500, 50_000, -30_000);
    step(level, s, null);
    expect(speedOf(s)).toBeCloseTo(MAX_SPEED, 6);

    const r = createSim(level);
    launch(r, 995, 500, MAX_SPEED, 0);
    step(level, r, null);
    expect(r.ringsUsed[0]).toBe(1);
    expect(speedOf(r)).toBeLessThanOrEqual(MAX_SPEED * (1 + 1e-12));
  });
});

describe("rings", () => {
  it("multiply speed by RING_BOOST_MULT, add RING_BOOST_ADD, keep direction, once per run", () => {
    const ringLevel = makeLevel({ rings: [{ x: 1000, y: 500 }] });
    const plainLevel = makeLevel();
    const a = createSim(ringLevel, true);
    const b = createSim(plainLevel);
    launch(a, 990, 500, 600, -200);
    launch(b, 990, 500, 600, -200);
    step(ringLevel, a, null);
    step(plainLevel, b, null);
    expect([a.x, a.y]).toEqual([b.x, b.y]);
    expect(speedOf(a)).toBeCloseTo(speedOf(b) * RING_BOOST_MULT + RING_BOOST_ADD, 9);
    expect(a.vx / a.vy).toBeCloseTo(b.vx / b.vy, 12);
    expect(a.ringsUsed[0]).toBe(1);
    expect(a.fx!.filter((f) => f.type === "ring")).toHaveLength(1);

    launch(a, 990, 500, 600, -200);
    launch(b, 990, 500, 600, -200);
    step(ringLevel, a, null);
    step(plainLevel, b, null);
    expect([a.vx, a.vy]).toEqual([b.vx, b.vy]);
  });
});

describe("checkpoints", () => {
  it("record each split once and move the respawn point to the checkpoint", () => {
    const level = makeLevel({
      solids: [{ x: -500, y: 1000, w: 3000, h: 1200, kind: "building" }],
      checkpoints: [
        { x: 500, spawnX: 560, spawnY: 988 },
        { x: 900, spawnX: 960, spawnY: 988 },
      ],
    });
    const s = createSim(level, true);
    s.x = s.prevX = 495;
    s.y = REST_Y;
    s.vx = 1200;
    step(level, s, null);
    expect(s.checkpoint).toBe(0);
    expect(s.splits).toEqual([1]);
    expect([s.safeX, s.safeY]).toEqual([560, 988]);
    expect(s.fx!.filter((f) => f.type === "checkpoint")).toHaveLength(1);

    // Going back behind the gate and crossing again changes nothing.
    s.x = s.prevX = 450;
    s.vx = 1200;
    stepN(level, s, 10);
    expect(s.splits).toEqual([1]);
    expect(s.checkpoint).toBe(0);
  });

  it("a gate counts when the player stands exactly on its x", () => {
    const level = makeLevel({
      solids: [{ x: -500, y: 1000, w: 3000, h: 1200, kind: "building" }],
      checkpoints: [{ x: 500, spawnX: 560, spawnY: 988 }],
      finishX: 700,
    });
    const cp = createSim(level);
    cp.x = cp.prevX = 500;
    cp.y = REST_Y;
    step(level, cp, null);
    expect([cp.x, cp.checkpoint, cp.splits]).toEqual([500, 0, [1]]);

    const fin = createSim(level);
    fin.x = fin.prevX = 700;
    fin.y = REST_Y;
    step(level, fin, null);
    expect(fin.finished).toBe(true);
    expect(fin.finishMs).toBe(Math.round(TICK_MS)); // no movement: the whole tick counts
  });

  it("real runs pass all three gates in order before finishing", () => {
    for (const day of BOT_DAYS) {
      const { result } = simulateRun(getLevel(day), botRuns.get(day)!);
      expect(result.splits).toHaveLength(3);
      expect(result.splits[0]).toBeGreaterThan(0);
      expect(result.splits[1]).toBeGreaterThan(result.splits[0]);
      expect(result.splits[2]).toBeGreaterThan(result.splits[1]);
      expect(result.splits[2]).toBeLessThanOrEqual(result.ticks);
    }
  });
});

describe("raycast", () => {
  // Two boxes on a row plus one anchor far to the right.
  const level = makeLevel({
    solids: [
      { x: 100, y: 0, w: 100, h: 100, kind: "building" },
      { x: 300, y: 0, w: 100, h: 100, kind: "billboard" },
    ],
    anchors: [{ x: 700, y: 50 }],
  });

  it("hits the near wall of the first box", () => {
    expect(raycast(level, 0, 50, 1, 0, 1000)).toEqual({ t: 100, x: 100, y: 50, kind: HOOK_SOLID, index: 0, wall: true });
  });

  it("respects the range", () => {
    expect(raycast(level, 0, 50, 1, 0, 99)).toBeNull();
    expect(raycast(level, 0, 50, 1, 0, 100.5)?.index).toBe(0);
  });

  it("hits bottom and top faces as non-wall hits", () => {
    expect(raycast(level, 150, 300, 0, -1, 1000)).toEqual({ t: 200, x: 150, y: 100, kind: HOOK_SOLID, index: 0, wall: false });
    expect(raycast(level, 350, -100, 0, 1, 1000)).toEqual({ t: 100, x: 350, y: 0, kind: HOOK_SOLID, index: 1, wall: false });
    const d = Math.SQRT1_2;
    const diag = raycast(level, 50, -100, d, d, 1000)!;
    expect(diag.index).toBe(0);
    expect(diag.wall).toBe(false);
    expect(diag.x).toBeCloseTo(150, 9);
    expect(diag.y).toBeCloseTo(0, 9);
  });

  it("ignores the box the ray starts in", () => {
    expect(raycast(level, 150, 50, 1, 0, 1000)).toMatchObject({ t: 150, x: 300, index: 1, wall: true });
  });

  it("picks the nearest solid in either direction", () => {
    expect(raycast(level, 1000, 50, -1, 0, 1000, false)).toMatchObject({ t: 600, x: 400, index: 1, wall: true });
    expect(raycast(level, 250, 50, -1, 0, 1000)).toMatchObject({ t: 50, x: 200, index: 0 });
  });

  it("snaps anchor hits to the anchor center within ANCHOR_HIT_RADIUS", () => {
    const open = makeLevel({ solids: [], anchors: [{ x: 500, y: 0 }] });
    expect(raycast(open, 0, 0, 1, 0, HOOK_RANGE)).toEqual({ t: 500, x: 500, y: 0, kind: HOOK_ANCHOR, index: 0, wall: false });
    expect(raycast(open, 0, ANCHOR_HIT_RADIUS - 1, 1, 0, HOOK_RANGE)).toMatchObject({ kind: HOOK_ANCHOR, x: 500, y: 0 });
    expect(raycast(open, 0, ANCHOR_HIT_RADIUS + 1, 1, 0, HOOK_RANGE)).toBeNull();
    expect(raycast(open, 0, 0, 1, 0, HOOK_RANGE, false)).toBeNull();
    expect(raycast(open, 1000, 0, 1, 0, HOOK_RANGE)).toBeNull(); // behind the ray
  });

  it("anchors win only when nothing blocks the ray before them", () => {
    expect(raycast(level, 450, 50, 1, 0, HOOK_RANGE)).toMatchObject({ kind: HOOK_ANCHOR, index: 0 });
    // Box 1 sits between the origin and the anchor.
    expect(raycast(level, 250, 50, 1, 0, HOOK_RANGE)).toMatchObject({ kind: HOOK_SOLID, index: 1 });
    const front = makeLevel({ solids: [{ x: 300, y: 0, w: 100, h: 100, kind: "building" }], anchors: [{ x: 200, y: 50 }] });
    expect(raycast(front, 0, 50, 1, 0, HOOK_RANGE)).toMatchObject({ kind: HOOK_ANCHOR, x: 200 });
  });

  it("does not depend on the spatial index bucket size", () => {
    const day = "2027-01-01";
    const coarse = generateLevel(day);
    const fine = generateLevel(day);
    indexLevel(fine, 17);
    const rng = new Rng(4242);
    let hits = 0;
    for (let i = 0; i < 3000; i++) {
      const px = rng.range(-200, coarse.finishX + 600);
      const py = rng.range(200, 1500);
      const a = rng.range(0, 2 * Math.PI);
      const ux = Math.cos(a);
      const uy = Math.sin(a);
      const h1 = raycast(coarse, px, py, ux, uy, HOOK_RANGE);
      expect(raycast(fine, px, py, ux, uy, HOOK_RANGE)).toEqual(h1);
      if (h1) hits++;
    }
    expect(hits).toBeGreaterThan(1000);
  });
});

describe("collision", () => {
  it("lands on a roof and rests on its top face", () => {
    const level = makeLevel();
    const s = createSim(level, true);
    launch(s, 0, 700, 0, 600);
    stepN(level, s, 120);
    expect(s.y).toBe(REST_Y);
    expect(s.vy).toBe(0);
    expect(s.grounded).toBe(true);
    expect(s.fx!.some((f) => f.type === "land")).toBe(true);
  });

  it("does not tunnel through a thin wall at max speed", () => {
    const level = makeLevel({ solids: [{ x: 600, y: 0, w: 4, h: 2000, kind: "sign" }] });
    const s = createSim(level, true);
    launch(s, 450, 500, MAX_SPEED, 0);
    for (let i = 0; i < 30; i++) {
      step(level, s, null);
      expect(s.x).toBeLessThanOrEqual(600 - PLAYER_RADIUS);
    }
    expect(s.fx!.some((f) => f.type === "bump")).toBe(true);
  });
});

describe("tops of floating structures", () => {
  /** A billboard high over the street, right of the start roof. */
  const board = { x: 1000, y: 500, w: 400, h: 60, kind: "billboard" } as const;
  const onBoard = (vx: number): { level: Level; s: SimState } => {
    const level = makeLevel({ solids: [{ x: -500, y: 1000, w: 800, h: 1200, kind: "building" }, board] });
    const s = createSim(level, true);
    launch(s, 1100, board.y - PLAYER_RADIUS, vx, 0);
    return { level, s };
  };

  it("slide a resting player gently off the right end", () => {
    const { level, s } = onBoard(0);
    let top = 0;
    let ticks = 0;
    while (s.x - PLAYER_RADIUS < board.x + board.w) {
      step(level, s, null);
      top = Math.max(top, s.vx);
      expect(ticks++).toBeLessThan(3 * TICK_RATE);
    }
    expect(top).toBeGreaterThan(SLICK_SLIDE_SPEED * 0.9);
    expect(top).toBeLessThanOrEqual(SLICK_SLIDE_SPEED);
    while (s.falls === 0) step(level, s, null);
    expect(s.x).toBeLessThan(board.x + board.w + 300);
  });

  it("turn a player drifting backwards around", () => {
    const { level, s } = onBoard(-150);
    stepN(level, s, TICK_RATE);
    expect(s.grounded && s.slick).toBe(true);
    expect(s.vx).toBeGreaterThan(0);
  });

  it("do not speed up or slow down a fast landing", () => {
    const { level, s } = onBoard(900);
    const air = createSim(makeLevel());
    launch(air, 1100, 0, 900, 0);
    stepN(level, s, 30);
    expect(s.grounded && s.slick).toBe(true);
    // Only air drag, as in flight (which here also slows a falling player's vx a little more).
    stepN(makeLevel(), air, 30);
    expect(s.vx).toBeGreaterThan(air.vx - 1);
    expect(s.vx).toBeLessThan(900);
  });

  it("never strand a one-button player: held or tapped, auto-aim gets on from every spot of real courses", () => {
    let spots = 0;
    for (const day of BOT_DAYS) {
      const level = getLevel(day);
      for (const b of level.solids) {
        if (b.kind === "building" || b.kind === "tower" || b.x + b.w > level.finishX - 400) continue;
        for (const f of [0.02, 0.35, 0.7]) {
          const x = b.x + b.w * f;
          const y = b.y - PLAYER_RADIUS;
          const [ux, uy] = autoAimDirection(level, x, y);
          if (previewHook(level, x, y, ux, uy)) continue;
          spots++;
          for (const hold of [20, 96, Infinity]) {
            const s = createSim(level);
            launch(s, x, y, 0, 0);
            s.safeX = x - 1;
            while (!s.hooked && s.tick < 12 * TICK_RATE) {
              const phase = s.tick % (hold + 30);
              step(level, s, s.tick === 0 || phase === 0 ? [ev(s.tick, INPUT_PRESS_AUTO)] : phase === hold ? [ev(s.tick, INPUT_RELEASE)] : null);
            }
            expect(s.hooked, `${day} ${b.kind} x=${Math.round(x)} hold ${hold}`).toBe(true);
            expect(s.falls, `${day} ${b.kind} x=${Math.round(x)} hold ${hold}`).toBeLessThanOrEqual(1);
          }
        }
      }
    }
    expect(spots).toBeGreaterThan(50);
  });
});

describe("grapple", () => {
  it("hooking from a standstill yanks the player toward the anchor", () => {
    const level = makeLevel({ anchors: [{ x: 400, y: 600 }] });
    const s = runTo(level, [], SETTLE_TICKS);
    expect(s.grounded).toBe(true);
    step(level, s, [ev(s.tick, INPUT_PRESS, 240, -389)]);
    expect(s.hooked).toBe(true);
    expect(s.hookKind).toBe(HOOK_ANCHOR);
    expect([s.hookX, s.hookY]).toEqual([400, 600]);
    expect(s.grounded).toBe(false);
    const dirX = 240 / Math.hypot(240, 389);
    expect(s.vx / speedOf(s)).toBeCloseTo(dirX, 1);
    expect(speedOf(s)).toBeGreaterThan(GROUND_YANK * 0.9);
  });

  it("keeps the player on the rope and reels in down to MIN_ROPE", () => {
    const level = makeLevel({ anchors: [{ x: 1500, y: 500 }] });
    const s = createSim(level);
    launch(s, 1500, 800, 900, 0);
    step(level, s, [ev(0, INPUT_PRESS, 0, -300)]);
    expect(s.hooked).toBe(true);
    let prevLen = s.ropeLen;
    for (let i = 0; i < 360; i++) {
      step(level, s, null);
      const d = Math.hypot(s.x - s.hookX, s.y - s.hookY);
      expect(d).toBeLessThanOrEqual(s.ropeLen + 1e-6);
      expect(s.ropeLen).toBeLessThanOrEqual(prevLen);
      expect(prevLen - s.ropeLen).toBeLessThanOrEqual(REEL_SPEED / TICK_RATE + 1e-9);
      expect(s.ropeLen).toBeGreaterThanOrEqual(MIN_ROPE);
      prevLen = s.ropeLen;
    }
    expect(s.ropeLen).toBe(MIN_ROPE);
    step(level, s, [ev(s.tick, INPUT_RELEASE)]);
    expect(s.hooked).toBe(false);
    expect(s.held).toBe(false);
  });

  it("a rope pulling from above a thin structure holds the player under it and stops reeling in", () => {
    const rail = { x: 100, y: 700, w: 1200, h: 22, kind: "crane" } as const;
    const level = makeLevel({ solids: [{ x: -500, y: 1000, w: 500, h: 1200, kind: "building" }, rail] });
    const s = createSim(level);
    launch(s, 700, 780, 0, 0);
    s.held = s.hooked = true;
    s.hookKind = HOOK_ANCHOR;
    s.hookX = 700;
    s.hookY = 400;
    s.ropeLen = 380;
    for (let i = 0; i < 4 * TICK_RATE; i++) {
      step(level, s, null);
      expect(s.y).toBeGreaterThanOrEqual(rail.y + rail.h + PLAYER_RADIUS);
    }
    const reach = Math.sqrt((s.x - s.hookX) ** 2 + (s.y - s.hookY) ** 2);
    expect(reach).toBeGreaterThan(rail.y + rail.h - s.hookY);
    expect(reach - s.ropeLen).toBeLessThanOrEqual(1 + REEL_SPEED * DT);
  });

  describe("ledge zip", () => {
    const roof = { x: -500, y: 1000, w: 800, h: 1200, kind: "building" as const };
    const ledge = { x: 500, y: 900, w: 300, h: 1300, kind: "building" as const };

    it("a wall hit near the top snaps to the corner and vaults onto the roof", () => {
      const level = makeLevel({ solids: [roof, ledge] });
      const s = createSim(level, true);
      step(level, s, [ev(0, INPUT_PRESS, 340, -80)]);
      expect(s.hooked).toBe(true);
      expect(s.ledge).toBe(1);
      expect([s.hookX, s.hookY]).toEqual([ledge.x, ledge.y]);
      let vaultTick = -1;
      for (let i = 0; i < 240 && vaultTick < 0; i++) {
        step(level, s, null);
        if (s.fx!.some((f) => f.type === "vault")) vaultTick = s.tick;
      }
      expect(vaultTick).toBeGreaterThan(0);
      expect(s.hooked).toBe(false);
      expect(s.ledge).toBe(-1);
      expect(s.vx).toBeGreaterThanOrEqual(260);
      stepN(level, s, 30);
      expect(s.grounded).toBe(true);
      expect(s.y).toBe(ledge.y - PLAYER_RADIUS);
      expect(s.x).toBeGreaterThan(ledge.x);
      expect(s.x).toBeLessThan(ledge.x + ledge.w);
    });

    it("a wall hit deeper than LEDGE_GRAB is an ordinary hook", () => {
      const tall = { ...ledge, y: 500, h: 1700 };
      const level = makeLevel({ solids: [roof, tall] });
      const s = createSim(level);
      // Aim at the wall LEDGE_GRAB + 40 below the roof top (still above the player).
      const wallY = tall.y + LEDGE_GRAB + 40;
      step(level, s, [ev(0, INPUT_PRESS, tall.x - 160, wallY - 988)]);
      expect(s.hooked).toBe(true);
      expect(s.hookKind).toBe(HOOK_SOLID);
      expect(s.ledge).toBe(-1);
      expect(s.hookX).toBe(tall.x);
      expect(s.hookY).toBeCloseTo(wallY, 9);
    });

    it("previewHook predicts exactly where fire() attaches", () => {
      const level = getLevel("2026-12-25");
      const rng = new Rng(8);
      const seen = { miss: 0, anchor: 0, ledge: 0, solid: 0 };
      for (let i = 0; i < 600; i++) {
        const px = rng.range(200, level.finishX);
        const py = rng.range(400, 1200);
        const dx = rng.int(-200, 600);
        const dy = rng.int(-600, 200);
        if (dx === 0 && dy === 0) continue;
        const l = Math.sqrt(dx * dx + dy * dy);
        const preview = previewHook(level, px, py, dx / l, dy / l);
        const s = createSim(level, true);
        launch(s, px, py, 0, 0);
        step(level, s, [ev(0, INPUT_PRESS, dx, dy)]);
        // The attach fx records the hook point before physics can vault or drop it.
        const attach = s.fx!.find((f) => f.type === "attach");
        if (!preview) {
          seen.miss++;
          expect(attach).toBeUndefined();
          expect(s.fx!.some((f) => f.type === "miss")).toBe(true);
          continue;
        }
        const kind = preview.kind === HOOK_ANCHOR ? "anchor" : preview.ledge >= 0 ? "ledge" : "solid";
        seen[kind]++;
        expect(attach).toBeDefined();
        expect([attach!.x2, attach!.y2]).toEqual([preview.x, preview.y]);
        expect(attach!.power).toBe({ anchor: 1, ledge: 0.8, solid: 0.6 }[kind]);
      }
      for (const n of Object.values(seen)) expect(n).toBeGreaterThan(5);
    });
  });
});

describe("auto-aim", () => {
  const roof = { x: -500, y: 1000, w: 800, h: 1200, kind: "building" as const };
  const tower = { x: 450, y: 760, w: 200, h: 1440, kind: "building" as const };
  const dirTo = (x: number, y: number, px = 160, py = 988): [number, number] => {
    const l = Math.hypot(x - px, y - py);
    return [(x - px) / l, (y - py) / l];
  };

  it("prefers a reachable anchor over hookable geometry", () => {
    const withAnchor = makeLevel({ solids: [roof, tower], anchors: [{ x: 380, y: 560 }] });
    const without = makeLevel({ solids: [roof, tower] });
    const [ux, uy] = autoAimDirection(withAnchor, 160, 988);
    const [ex, ey] = dirTo(380, 560);
    expect(ux).toBeCloseTo(ex, 12);
    expect(uy).toBeCloseTo(ey, 12);
    expect(autoAimDirection(without, 160, 988)[0]).not.toBeCloseTo(ex, 3);

    const s = createSim(withAnchor);
    step(withAnchor, s, [ev(0, INPUT_PRESS_AUTO)]);
    expect(s.hookKind).toBe(HOOK_ANCHOR);
    expect([s.hookX, s.hookY]).toEqual([380, 560]);
  });

  it("chooses the reachable anchor over a better-placed one out of range", () => {
    const far = { x: 160 + 450, y: 988 - 500 }; // 673 away: out of HOOK_RANGE
    const near = { x: 320, y: 640 };
    const level = makeLevel({ anchors: [far, near] });
    const [ux, uy] = autoAimDirection(level, 160, 988);
    const [ex, ey] = dirTo(near.x, near.y);
    expect(ux).toBeCloseTo(ex, 12);
    expect(uy).toBeCloseTo(ey, 12);
  });

  it("skips anchors that are occluded, below, too close or behind", () => {
    const anchor = { x: 400, y: 600 };
    const [ax, ay] = dirTo(anchor.x, anchor.y);
    const clear = makeLevel({ anchors: [anchor] });
    expect(autoAimDirection(clear, 160, 988)).toEqual([ax, ay]);

    const occluder = { x: 260, y: 740, w: 80, h: 50, kind: "sign" as const };
    const blocked = makeLevel({ solids: [roof, occluder], anchors: [anchor] });
    expect(autoAimDirection(blocked, 160, 988)[0]).not.toBeCloseTo(ax, 3);

    for (const bad of [
      { x: 400, y: 970 }, // not above the player
      { x: 170, y: 940 }, // closer than 60
      { x: 40, y: 700 }, // more than 80 behind
    ]) {
      const [ux, uy] = autoAimDirection(makeLevel({ anchors: [bad] }), 160, 988);
      expect([ux, uy]).toEqual([0.55, -0.835]); // default up-forward direction
    }
  });

  it("re-fires MISS_COOLDOWN + AUTO_REFIRE_TICKS - 1 ticks after each miss while held, never after release", () => {
    // AUTO_REFIRE_TICKS only counts down once the miss cooldown has run out.
    const period = MISS_COOLDOWN + AUTO_REFIRE_TICKS - 1;
    const level = makeLevel();
    const s = createSim(level, true);
    const log = fxLog(level, s, 100, { 0: [ev(0, INPUT_PRESS_AUTO)] });
    expect(log.filter((e) => e.endsWith(":fire"))).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((k) => `${k * period}:fire`));
    expect(log.filter((e) => e.endsWith(":miss"))).toHaveLength(8);
    expect(fxLog(level, s, 100, { 100: [ev(100, INPUT_RELEASE)] })).toEqual([]);
  });

  it("an auto-aim press during a miss cooldown fires the moment the cooldown ends", () => {
    const level = makeLevel();
    const s = createSim(level, true);
    const log = fxLog(level, s, 30, { 0: [ev(0, INPUT_PRESS, 0, -100)], 2: [ev(2, INPUT_PRESS_AUTO)] });
    expect(log.filter((e) => e.endsWith(":fire"))).toEqual(["0:fire", `${MISS_COOLDOWN}:fire`, `${2 * MISS_COOLDOWN + AUTO_REFIRE_TICKS - 1}:fire`]);
  });

  it("manual presses ignore the auto-aim miss cooldown", () => {
    const level = makeLevel({ anchors: [{ x: 400, y: 600 }] });
    const s = createSim(level);
    // Miss on purpose (straight up, nothing there), then aim at the anchor next tick.
    step(level, s, [ev(0, INPUT_PRESS, 0, -100)]);
    expect(s.hooked).toBe(false);
    expect(s.missCooldown).toBeGreaterThan(0);
    step(level, s, [ev(1, INPUT_PRESS, 240, -388)]);
    expect(s.hooked).toBe(true);
    expect(s.hookKind).toBe(HOOK_ANCHOR);
  });
});

describe("input edge cases", () => {
  const anchorA = { x: 400, y: 600 };
  const anchorB = { x: 100, y: 600 };
  /** Offsets from the settled start position (160, 989) to the anchors. */
  const AIM_A = [240, -389] as const;
  const AIM_B = [-60, -389] as const;
  const settled = (level: Level): SimState => {
    const s = runTo(level, [], SETTLE_TICKS, true);
    s.fx!.length = 0;
    return s;
  };

  it("same-tick events apply in recorded order", () => {
    const level = makeLevel({ anchors: [anchorA] });
    const tap = settled(level);
    step(level, tap, [ev(tap.tick, INPUT_PRESS, ...AIM_A), ev(tap.tick, INPUT_RELEASE)]);
    expect(tap.fx!.map((f) => f.type)).toEqual(["fire", "attach", "release"]);
    expect([tap.held, tap.hooked, tap.grounded]).toEqual([false, false, false]);
    // The press's ground yank survives the release in the same tick.
    expect(speedOf(tap)).toBeGreaterThan(GROUND_YANK * 0.9);

    const hold = settled(level);
    step(level, hold, [ev(hold.tick, INPUT_RELEASE), ev(hold.tick, INPUT_PRESS, ...AIM_A)]);
    expect([hold.held, hold.hooked, hold.hookX, hold.hookY]).toEqual([true, true, anchorA.x, anchorA.y]);
  });

  it("only the first press of a tick gets the ground yank", () => {
    const level = makeLevel({ anchors: [anchorA, anchorB] });
    const once = settled(level);
    step(level, once, [ev(once.tick, INPUT_PRESS, ...AIM_A)]);
    const twice = settled(level);
    step(level, twice, [ev(twice.tick, INPUT_PRESS, ...AIM_A), ev(twice.tick, INPUT_PRESS, ...AIM_B)]);
    expect([twice.hookX, twice.hookY]).toEqual([anchorB.x, anchorB.y]);
    expect(stateKey(twice)).toBe(stateKey(once));
  });

  it("a press while hooked lets go and re-fires from the current position", () => {
    const a = { x: 1500, y: 500 };
    const b = { x: 1800, y: 500 };
    const level = makeLevel({ anchors: [a, b] });
    const s = createSim(level, true);
    launch(s, 1500, 800, 900, 0);
    step(level, s, [ev(0, INPUT_PRESS, 0, -300)]);
    stepN(level, s, 20);
    expect([s.hooked, s.hookX]).toEqual([true, a.x]);

    const { x, y } = s;
    s.fx!.length = 0;
    step(level, s, [ev(s.tick, INPUT_PRESS, Math.round(b.x - x), Math.round(b.y - y))]);
    expect(s.fx!.map((f) => f.type)).toEqual(["release", "fire", "attach"]);
    expect([s.held, s.hooked, s.hookKind, s.hookX, s.hookY]).toEqual([true, true, HOOK_ANCHOR, b.x, b.y]);
    const dist = Math.sqrt((b.x - x) * (b.x - x) + (b.y - y) * (b.y - y));
    expect(dist).toBeGreaterThan(MIN_ROPE);
    expect(s.ropeLen).toBeCloseTo(dist - REEL_SPEED * DT, 9);

    // Re-firing into empty air drops the rope and starts the miss cooldown, still held.
    s.fx!.length = 0;
    step(level, s, [ev(s.tick, INPUT_PRESS, 0, 300)]);
    expect(s.fx!.map((f) => f.type)).toEqual(["release", "fire", "miss"]);
    expect([s.held, s.hooked, s.hookKind, s.missCooldown]).toEqual([true, false, HOOK_NONE, MISS_COOLDOWN]);
  });

  describe("respawn freeze", () => {
    /** Drop the player into the street far from the start roof: the fall registers on tick 1. */
    const fallingSim = (level: Level): SimState => {
      const s = createSim(level, true);
      launch(s, 3000, 1490, 0, 600);
      return s;
    };
    const RESPAWN_TICK = 1 + RESPAWN_TICKS;

    it.each([
      ["manual", ev(5, INPUT_PRESS, 0, -300)],
      ["auto-aim", ev(5, INPUT_PRESS_AUTO)],
      ["last-moment manual", ev(RESPAWN_TICK, INPUT_PRESS, -200, 50)],
    ])("a %s press during the freeze throws an auto-aimed rope right after the respawn", (_name, press) => {
      // An anchor straight above the frozen player that a live press would catch.
      const level = makeLevel({ anchors: [anchorA, { x: 3000, y: 1200 }] });
      const s = fallingSim(level);
      expect(fxLog(level, s, RESPAWN_TICK + 1, { [press.tick]: [press] })).toEqual(["1:fall", `${RESPAWN_TICK}:respawn`]);
      expect(fxLog(level, s, 1)).toEqual([`${RESPAWN_TICK + 1}:fire`, `${RESPAWN_TICK + 1}:attach`]);
      expect([s.hookX, s.hookY]).toEqual([anchorA.x, anchorA.y]);
      expect(speedOf(s)).toBeGreaterThan(GROUND_YANK * 0.9);
    });

    it("a press let go before the freeze ends fires nothing", () => {
      const level = makeLevel({ anchors: [anchorA] });
      const s = fallingSim(level);
      const log = fxLog(level, s, 80, { 5: [ev(5, INPUT_PRESS, 100, -300)], 20: [ev(20, INPUT_RELEASE)] });
      expect(log).toEqual(["1:fall", `${RESPAWN_TICK}:respawn`]);
    });

    it("a manual press held from before the fall stays a spent shot", () => {
      const level = makeLevel({ anchors: [anchorA] });
      const s = fallingSim(level);
      const log = fxLog(level, s, 80, { 0: [ev(0, INPUT_PRESS, 300, 0)] });
      expect(log).toEqual(["0:fire", "0:miss", "1:fall", `${RESPAWN_TICK}:respawn`]);
      expect([s.held, s.autoAim, s.hooked]).toEqual([true, false, false]);
    });

    it("auto-aim held through a fall re-fires on the first tick after the respawn, even after a miss", () => {
      const level = makeLevel({ anchors: [anchorA] });
      const s = fallingSim(level);
      const log = fxLog(level, s, RESPAWN_TICK + 2, { 0: [ev(0, INPUT_PRESS_AUTO)] });
      expect(log).toEqual(["0:fire", "0:miss", "1:fall", `${RESPAWN_TICK}:respawn`, `${RESPAWN_TICK + 1}:fire`, `${RESPAWN_TICK + 1}:attach`]);
    });

    it("a respawn request during the freeze is ignored", () => {
      const level = makeLevel();
      const s = fallingSim(level);
      const log = fxLog(level, s, 80, { 10: [ev(10, INPUT_RESPAWN)], 30: [ev(30, INPUT_RESPAWN)] });
      expect(log).toEqual(["1:fall", `${RESPAWN_TICK}:respawn`]);
      expect(s.falls).toBe(1);
    });

    it("a respawn request lets go of the button, so held auto-aim does not re-fire", () => {
      const level = makeLevel({ anchors: [anchorA] });
      const s = settled(level);
      step(level, s, [ev(s.tick, INPUT_PRESS_AUTO)]);
      expect(s.hooked).toBe(true);
      stepN(level, s, 10);
      const { safeX, safeY } = s;
      const log = fxLog(level, s, RESPAWN_TICKS + 60, { [s.tick]: [ev(s.tick, INPUT_RESPAWN)] });
      expect(log.map((e) => e.split(":")[1])).toEqual(["release", "fall", "respawn"]);
      expect([s.held, s.hooked, s.falls]).toEqual([false, false, 1]);
      expect([s.x, s.vx, s.vy]).toEqual([safeX, 0, 0]);
      expect(s.y - safeY).toBeLessThanOrEqual(1);
    });
  });

  it("a release while not holding changes nothing", () => {
    const level = makeLevel({ anchors: [anchorA] });
    const resting = settled(level);
    const airborne = createSim(level, true);
    launch(airborne, 900, 700, 400, -300);
    const frozen = settled(level);
    step(level, frozen, [ev(frozen.tick, INPUT_RESPAWN)]);
    const missed = createSim(level, true);
    launch(missed, 900, 700, 400, -300);
    step(level, missed, [ev(0, INPUT_PRESS, 0, 300)]);
    step(level, missed, [ev(1, INPUT_RELEASE)]);
    for (const s of [resting, airborne, frozen, missed]) {
      expect(s.held).toBe(false);
      s.fx!.length = 0;
      const idle = structuredClone(s);
      step(level, s, [ev(s.tick, INPUT_RELEASE)]);
      step(level, idle, null);
      expect(s.fx).toEqual(idle.fx);
      expect(snapshot(s)).toEqual(snapshot(idle));
    }
  });

  it("a manual press with a zero offset (including -0) is an auto-aim press", () => {
    const level = makeLevel({
      solids: [
        { x: -500, y: 1000, w: 800, h: 1200, kind: "building" },
        { x: 700, y: 520, w: 160, h: 60, kind: "billboard" },
      ],
      anchors: [anchorA],
    });
    const resting = settled(level);
    const airborne = createSim(level, true);
    launch(airborne, 520, 800, 500, -200);
    const cooling = createSim(level, true);
    launch(cooling, 520, 800, 500, -200);
    step(level, cooling, [ev(0, INPUT_PRESS, 0, 300)]);
    expect(cooling.missCooldown).toBeGreaterThan(0);
    for (const s0 of [resting, airborne, cooling]) {
      const runs = [ev(s0.tick, INPUT_PRESS_AUTO), ev(s0.tick, INPUT_PRESS, 0, 0), ev(s0.tick, INPUT_PRESS, -0, -0)].map((e) => {
        const s = structuredClone(s0);
        stepN(level, s, 30, [e]);
        expect(s.autoAim).toBe(true);
        return snapshot(s);
      });
      expect(runs[1]).toEqual(runs[0]);
      expect(runs[2]).toEqual(runs[0]);
    }
    // Hooked at least once, so the comparison above exercised real shots.
    const hooked = structuredClone(resting);
    step(level, hooked, [ev(hooked.tick, INPUT_PRESS, 0, 0)]);
    expect(hooked.hooked).toBe(true);
  });

  it("a -0 aim component (Math.round of a small negative) aims exactly like +0", () => {
    const level = makeLevel({ solids: [{ x: -500, y: 1000, w: 800, h: 1200, kind: "building" }, { x: 600, y: 0, w: 100, h: 2200, kind: "tower" }] });
    const [pos, neg] = [0, -0].map((zero) => {
      const s = settled(level);
      stepN(level, s, 60, [ev(s.tick, INPUT_PRESS, 300, zero)]);
      expect(s.hookKind).toBe(HOOK_SOLID);
      return snapshot(s);
    });
    expect(neg).toEqual(pos);
  });
});

describe("run limits", () => {
  it("a run frozen in a respawn when the clock runs out still times out", () => {
    const { result, state } = simulateRun(makeLevel(), [ev(MAX_RUN_TICKS - 10, INPUT_RESPAWN)]);
    expect(state.respawnTimer).toBeGreaterThan(0);
    expect(state.timedOut).toBe(true);
    expect(result).toMatchObject({ finished: false, timedOut: true, ticks: MAX_RUN_TICKS, falls: 1 });
    const before = snapshot(state);
    step(makeLevel(), state, [ev(state.tick, INPUT_PRESS_AUTO)]);
    expect(snapshot(state)).toEqual(before);
  });

  it("crossing the finish on the last allowed tick is a finish within the server's time cap", () => {
    const level = makeLevel({ solids: [{ x: -500, y: 1000, w: 3000, h: 1200, kind: "building" }], finishX: 600 });
    const s = createSim(level);
    s.tick = MAX_RUN_TICKS - 1;
    s.x = s.prevX = 590;
    s.y = REST_Y;
    s.vx = 2400;
    step(level, s, null);
    expect([s.finished, s.timedOut, s.tick]).toEqual([true, false, MAX_RUN_TICKS]);
    expect(s.finishMs).toBeGreaterThan((MAX_RUN_TICKS - 1) * TICK_MS);
    expect(s.finishMs).toBeLessThanOrEqual(MAX_RUN_TICKS * TICK_MS);
  });
});

describe("rings and checkpoints across respawns", () => {
  it("a ring stays used after a fall and respawn", () => {
    const ringLevel = makeLevel({ rings: [{ x: 1000, y: 500 }] });
    const plainLevel = makeLevel();
    const s = createSim(ringLevel);
    launch(s, 990, 500, 600, -200);
    step(ringLevel, s, null);
    expect(s.ringsUsed[0]).toBe(1);
    launch(s, 3000, 1490, 0, 600);
    stepN(ringLevel, s, 2 + RESPAWN_TICKS);
    expect([s.falls, s.x, s.respawnTimer]).toEqual([1, ringLevel.start.x, 0]);

    const p = createSim(plainLevel);
    launch(s, 990, 500, 600, -200);
    launch(p, 990, 500, 600, -200);
    step(ringLevel, s, null);
    step(plainLevel, p, null);
    expect(stateKey(s)).toBe(stateKey(p));
  });

  it("rings touched in the same tick each boost once", () => {
    const level = makeLevel({ rings: [{ x: 1000, y: 500 }, { x: 1030, y: 520 }] });
    const plain = makeLevel();
    const s = createSim(level, true);
    const p = createSim(plain);
    launch(s, 1000, 500, 600, 0);
    launch(p, 1000, 500, 600, 0);
    step(level, s, null);
    step(plain, p, null);
    expect(s.fx!.filter((f) => f.type === "ring").map((f) => f.index)).toEqual([0, 1]);
    const once = speedOf(p) * RING_BOOST_MULT + RING_BOOST_ADD;
    expect(speedOf(s)).toBeCloseTo(once * RING_BOOST_MULT + RING_BOOST_ADD, 9);
  });

  it("gates crossed in one tick share a split, and a respawn returns to the later one", () => {
    const level = makeLevel({
      solids: [{ x: -500, y: 1000, w: 3000, h: 1200, kind: "building" }],
      checkpoints: [
        { x: 500, spawnX: 560, spawnY: 988 },
        { x: 510, spawnX: 570, spawnY: 988 },
        { x: 2000, spawnX: 2060, spawnY: 988 },
      ],
    });
    const s = createSim(level, true);
    s.x = s.prevX = 495;
    s.y = REST_Y;
    s.vx = 2400;
    const log = fxLog(level, s, 1);
    expect(log).toEqual(["0:checkpoint", "0:checkpoint"]);
    expect([s.checkpoint, s.splits]).toEqual([1, [1, 1]]);
    stepN(level, s, RESPAWN_TICKS, [ev(s.tick, INPUT_RESPAWN)]);
    expect([s.x, s.y, s.checkpoint, s.splits]).toEqual([570, 988, 1, [1, 1]]);
  });
});

describe("invariants under random input", () => {
  it("hold on every tick of fuzzed runs on real courses, and a cloned state replays identically", () => {
    const R = PLAYER_RADIUS;
    BOT_DAYS.forEach((day, d) => {
      const level = getLevel(day);
      const bot = botRuns.get(day)!;
      for (const [b, from] of [300, 900, 1500].entries()) {
        const events = fuzzEvents(bot, from, 900, 7000 + d * 10 + b);
        const s = createSim(level);
        const feeder = new InputFeeder(events);
        let fork: { at: SimState; final: SimState } | null = null;
        while (!s.finished && !s.timedOut && s.tick < from + 1000) {
          const { tick, falls, checkpoint } = s;
          if (tick === from + 450) fork = { at: structuredClone(s), final: s };
          step(level, s, feeder.at(tick));
          const where = `${day} fuzz@${from} tick ${tick}`;
          if (![s.x, s.y, s.vx, s.vy].every(Number.isFinite)) throw new Error(`${where}: non-finite state`);
          expect(s.tick, where).toBe(tick + 1);
          expect(speedOf(s), where).toBeLessThanOrEqual(MAX_SPEED * (1 + 1e-12));
          expect(s.falls - falls, where).toBeGreaterThanOrEqual(0);
          expect(s.checkpoint, where).toBeGreaterThanOrEqual(checkpoint);
          expect(s.splits.length, where).toBe(s.checkpoint + 1);
          expect(s.respawnTimer >= 0 && s.respawnTimer <= RESPAWN_TICKS, where).toBe(true);
          if (!s.finished) expect(s.hooked, where).toBe(s.hookKind !== HOOK_NONE);
          if (s.hooked) {
            expect(s.held && s.respawnTimer === 0, where).toBe(true);
            if (s.ledge < 0) expect(s.ropeLen, where).toBeGreaterThanOrEqual(MIN_ROPE);
          } else {
            expect(s.ledge, where).toBe(-1);
          }
          for (const sol of level.solids) {
            const pen = Math.min(s.x + R - sol.x, sol.x + sol.w - (s.x - R), s.y + R - sol.y, sol.y + sol.h - (s.y - R));
            if (pen > 1e-9) throw new Error(`${where}: player overlaps ${sol.kind} at (${sol.x}, ${sol.y}) by ${pen}`);
          }
        }
        expect(fork, `${day} fuzz@${from} reached the fork point`).not.toBeNull();
        const replica = fork!.at;
        const rest = new InputFeeder(events);
        while (!replica.finished && !replica.timedOut && replica.tick < s.tick) step(level, replica, rest.at(replica.tick));
        expect(snapshot(replica)).toEqual(snapshot(fork!.final));
      }
    });
  });
});
