import { describe, expect, it } from "vitest";
import { tapIsWasted } from "@/client/assist";
import { Coach, type CoachMemory, type CoachStep, coachStep } from "@/client/coach";
import { playBot } from "@/game/bot";
import { MISS_COOLDOWN } from "@/game/constants";
import { addDays } from "@/game/day";
import { generateLevel } from "@/game/generator";
import type { Level } from "@/game/level";
import { InputFeeder } from "@/game/replay";
import { Rng } from "@/game/rng";
import { INPUT_PRESS, INPUT_PRESS_AUTO, INPUT_RELEASE, INPUT_RESPAWN, type InputCode, type SimState, createSim, step } from "@/game/sim";

const base = {
  x: 0,
  vx: 0,
  vy: 0,
  held: false,
  autoAim: false,
  hooked: false,
  hookX: 0,
  hookY: 0,
  ropeLen: 300,
  ledge: -1,
  grounded: false,
  respawnTimer: 0,
  missCooldown: 0,
};
const fresh: CoachMemory = { still: 0, rope: 0, loose: 0, misses: 0, idle: 0 };
const say = (s: Partial<typeof base>, m: Partial<CoachMemory> = {}, mouse = false): CoachStep | null =>
  coachStep({ ...base, ...s }, { ...fresh, ...m }, mouse);

describe("first-run coach", () => {
  it("says what to do in each situation", () => {
    expect(say({ grounded: true })).toBe("press");
    expect(say({ vy: 300 })).toBe("press");
    expect(say({ vx: 600, vy: -300 })).toBeNull();
    expect(say({ hooked: true, hookX: 200, vx: 500, vy: 200 })).toBe("hold");
    expect(say({ x: 150, hooked: true, vx: 700, vy: -350 })).toBe("release");
    expect(say({ x: 150, hooked: true, vx: 700, vy: -350, ledge: 3 })).toBe("zip");
    expect(say({ respawnTimer: 20 })).toBe("fell");
  });

  it("gets a player going again who hangs, holds nothing, misses or is lost", () => {
    const hanging = { hooked: true, held: true };
    expect(say(hanging, { still: 59 })).toBe("hold");
    expect(say(hanging, { still: 60 })).toBe("letgo");
    expect(say({ ...hanging, ledge: 3 }, { rope: 300 })).toBe("letgo");
    expect(say({ held: true, grounded: true }, { loose: 10 })).toBeNull();
    expect(say({ held: true, grounded: true }, { loose: 25 })).toBe("again");
    // Held auto-aim fires again by itself.
    expect(say({ held: true, grounded: true, autoAim: true }, { loose: 100 })).toBe("hold");
    expect(say({ grounded: true }, { misses: 2 }, true)).toBe("aim");
    expect(say({ grounded: true }, { misses: 2 }, false)).toBe("press");
    expect(say({ grounded: true }, { idle: 960 })).toBe("stuck");
    expect(say({ hooked: true, held: true, vx: 480, vy: 300, ledge: 3 }, { idle: 960 })).toBe("zip");
    expect(say({ respawnTimer: 3 }, { idle: 960 })).toBe("fell");
  });

  it("counts what it needs from the run", () => {
    const coach = new Coach();
    const tick = (n: number, s: Partial<typeof base>, mouse = true): CoachStep | null => {
      for (let i = 0; i < n; i++) coach.tick({ ...base, ...s }, mouse);
      return coach.step;
    };
    expect(tick(1, { grounded: true })).toBe("press");
    // Two aimed shots into nothing, each seen as a miss once; a hook clears them.
    tick(1, { held: true, missCooldown: MISS_COOLDOWN });
    tick(40, { held: true, missCooldown: 3 });
    expect(tick(40, { grounded: true })).toBe("press");
    tick(1, { held: true, missCooldown: MISS_COOLDOWN });
    expect(tick(40, { grounded: true })).toBe("aim");
    expect(tick(40, { hooked: true, held: true, vx: 300 })).toBe("hold");
    expect(tick(40, { grounded: true })).toBe("press");
    // A new rope is a new chance.
    expect(tick(290, { hooked: true, held: true, vx: 300 })).toBe("hold");
    expect(tick(290, { hooked: true, held: true, vx: 300, hookX: 50 })).toBe("hold");
    expect(tick(30, { hooked: true, held: true, vx: 300, hookX: 50 })).toBe("letgo");
    // 8 s in one place, until a respawn.
    expect(tick(960, { grounded: true })).toBe("stuck");
    expect(tick(40, { respawnTimer: 5 })).toBe("fell");
    expect(tick(40, { grounded: true })).toBe("press");
    expect(tick(1000, { grounded: true })).toBe("stuck");
    coach.reset();
    expect(tick(1, { grounded: true })).toBe("press");
  });

  it("keeps a prompt up long enough to read, but never delays 'release'", () => {
    const coach = new Coach();
    const swing = { hooked: true, held: true, vx: 500 };
    coach.tick({ ...base, grounded: true }, false);
    coach.tick({ ...base, ...swing, hookX: 200, vy: 200 }, false);
    expect(coach.step).toBe("press");
    coach.tick({ ...base, ...swing, x: 200, vy: -300 }, false);
    expect(coach.step).toBe("release");
    // Letting go: a short moment with nothing to say does not blank the prompt, a longer one does.
    const flying = { ...base, vx: 500, vy: -300 };
    for (let i = 0; i < 50; i++) coach.tick(flying, false);
    expect(coach.step).toBe("release");
    for (let i = 0; i < 20; i++) coach.tick(flying, false);
    expect(coach.step).toBeNull();
  });

  it("walks a novice through the first stretch without flickering", () => {
    const level = generateLevel("2026-12-22");
    const run = playBot(level, { seed: 3 });
    const s = createSim(level, false);
    const feeder = new InputFeeder(run.events);
    const coach = new Coach();
    const seen: (CoachStep | null)[] = [];
    while (s.x < level.checkpoints[0].x && !s.finished) {
      step(level, s, feeder.at(s.tick));
      coach.tick(s, false);
      if (coach.step !== seen[seen.length - 1]) seen.push(coach.step);
    }
    expect(seen).toContain("press");
    expect(seen).toContain("hold");
    expect(seen).toContain("release");
    expect(seen.length / (s.tick / 120)).toBeLessThan(3.8); // changes per second
  });
});

/**
 * Someone who knows nothing about the game and does exactly what the prompt on screen says, 0.2 to 0.25 s after it
 * appeared. `taps`: aims somewhere ahead and up, with the touch assist; otherwise the auto-aim button.
 */
function followPrompts(level: Level, seed: number, taps: boolean): { s: SimState; longestRope: number } {
  const rng = new Rng(seed * 991);
  const s = createSim(level);
  const coach = new Coach();
  const shown: (CoachStep | null)[] = [];
  let lag = 24;
  let acted = -99;
  let rope = 0;
  let longestRope = 0;
  while (!s.finished && !s.timedOut) {
    shown.push(coach.step);
    const told = shown[Math.max(0, shown.length - 1 - lag)];
    let code: InputCode | null = null;
    let dx = 0;
    let dy = 0;
    if (!s.held && told === "press") {
      code = INPUT_PRESS_AUTO;
      if (taps) {
        dx = rng.int(60, 700);
        dy = -rng.int(0, 430);
        if (!tapIsWasted(level, s, dx, dy)) code = INPUT_PRESS;
      }
    } else if (s.tick - acted > lag) {
      if (s.held && (told === "release" || told === "letgo" || told === "again")) code = INPUT_RELEASE;
      else if (told === "stuck") code = INPUT_RESPAWN;
    }
    if (code !== null) {
      acted = s.tick;
      lag = rng.int(24, 30);
    }
    step(level, s, code === null ? null : [{ tick: s.tick, code, dx, dy }]);
    coach.tick(s, false);
    rope = s.hooked ? rope + 1 : 0;
    longestRope = Math.max(longestRope, rope);
  }
  return { s, longestRope };
}

describe("a player who does exactly what the prompts say", () => {
  it.each([
    ["with auto-aim", false],
    ["with assisted taps", true],
  ])("gets to the finish %s", (_name, taps) => {
    let runs = 0;
    let finished = 0;
    for (let i = 0, day = "2026-12-19"; i < 40; i++, day = addDays(day, 1)) {
      const level = generateLevel(day);
      for (let seed = 1; seed <= 3; seed++) {
        const { s, longestRope } = followPrompts(level, seed, taps);
        runs++;
        if (s.finished) finished++;
        expect(longestRope, `${day} seed ${seed}: hanging on one rope`).toBeLessThan(5 * 120);
      }
    }
    expect(finished / runs).toBeGreaterThanOrEqual(0.9);
  });
});
