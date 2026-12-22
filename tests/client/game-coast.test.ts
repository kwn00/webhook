import { describe, expect, it } from "vitest";
import { coastLevel, startCoast, stepCoast } from "@/client/coast";
import { playBot, planBot } from "@/game/bot";
import { MAX_SPEED } from "@/game/constants";
import { addDays } from "@/game/day";
import { generateLevel } from "@/game/generator";
import { InputFeeder } from "@/game/replay";
import { createSim, step } from "@/game/sim";

describe("coast after the finish", () => {
  it("comes to rest on the finish roof, however fast the finish was", () => {
    for (let i = 0, day = "2026-12-19"; i < 20; i++, day = addDays(day, 1)) {
      const level = generateLevel(day);
      const run = i < 6 ? planBot(level, { interval: 10 }) : playBot(level);
      const s = createSim(level, true);
      const feeder = new InputFeeder(run.events);
      while (!s.finished) step(level, s, feeder.at(s.tick));
      const before = { ...s };
      const after = coastLevel(level);
      // As the bot crossed the line, and as fast as the game allows.
      for (const vx of [s.vx, MAX_SPEED]) {
        const c = startCoast({ ...s, vx });
        const seen = new Set<string>();
        for (let t = 0; t < 15 * 120; t++) {
          stepCoast(after, c);
          for (const ev of c.fx!) seen.add(ev.type);
          c.fx!.length = 0;
        }
        expect([...seen], day).not.toContain("fall");
        expect([...seen], day).not.toContain("respawn");
        expect(c.falls, day).toBe(s.falls);
        expect(c.grounded, day).toBe(true);
      }
      expect(s).toEqual(before);
    }
  });

  it("ends without a crash if the hero should fall after all", () => {
    const level = generateLevel("2026-12-22");
    const past = { x: level.finishX + 5000, y: 1490, vy: 900, grounded: false, checkpoint: level.checkpoints.length - 1 };
    const c = startCoast({ ...createSim(level, true), ...past });
    for (let t = 0; t < 600; t++) {
      stepCoast(coastLevel(level), c);
      expect(c.fx).toEqual([]);
    }
  });
});
