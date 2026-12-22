import { describe, expect, it } from "vitest";
import { type CoachStep, coachStep } from "@/client/coach";
import { playBot } from "@/game/bot";
import { generateLevel } from "@/game/generator";
import { InputFeeder } from "@/game/replay";
import { createSim, step } from "@/game/sim";

const base = { x: 0, vx: 0, vy: 0, hooked: false, hookX: 0, ropeLen: 300, ledge: -1, grounded: false, respawnTimer: 0 };

describe("first-run coach", () => {
  it("says what to do in each situation", () => {
    expect(coachStep({ ...base, grounded: true })).toBe("press");
    expect(coachStep({ ...base, vy: 300 })).toBe("press");
    expect(coachStep({ ...base, vx: 600, vy: -300 })).toBeNull();
    expect(coachStep({ ...base, hooked: true, hookX: 200, vx: 500, vy: 200 })).toBe("hold");
    expect(coachStep({ ...base, x: 150, hooked: true, vx: 700, vy: -350 })).toBe("release");
    expect(coachStep({ ...base, x: 150, hooked: true, vx: 700, vy: -350, ledge: 3 })).toBe("zip");
    expect(coachStep({ ...base, respawnTimer: 20 })).toBe("fell");
  });

  it("walks a novice through the first stretch without flickering", () => {
    const level = generateLevel("2026-12-22");
    const run = playBot(level, { seed: 3 });
    const s = createSim(level, false);
    const feeder = new InputFeeder(run.events);
    const seen: (CoachStep | null)[] = [];
    let changes = 0;
    while (s.x < level.checkpoints[0].x && !s.finished) {
      step(level, s, feeder.at(s.tick));
      const c = coachStep(s);
      if (c !== seen[seen.length - 1]) changes++;
      seen.push(c);
    }
    expect(new Set(seen)).toContain("press");
    expect(new Set(seen)).toContain("hold");
    expect(new Set(seen)).toContain("release");
    expect(changes / (seen.length / 120)).toBeLessThan(6); // changes per second
  });
});
