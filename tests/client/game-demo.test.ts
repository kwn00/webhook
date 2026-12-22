import { describe, expect, it } from "vitest";
import { coastLevel } from "@/client/coast";
import { Demo } from "@/client/demo";
import { playBot } from "@/game/bot";
import { generateLevel } from "@/game/generator";
import { simulateRun } from "@/game/replay";

describe("demo run", () => {
  const level = generateLevel("2026-12-22");
  const run = playBot(level);
  const { result } = simulateRun(level, run.events);
  const make = (opts = {}) => new Demo(level, coastLevel(level), run.events, opts);
  const clear = (s: { fx: unknown[] | null }): void => {
    s.fx!.length = 0;
  };

  it("plays the run to its exact time, rests on the finish roof, then ends", () => {
    const demo = make();
    expect(demo.advance(1 / 60, clear)).toBe("cut");
    expect(demo.view.x).toBe(level.start.x);
    let t = 0;
    let last = 0;
    while (demo.finishMs === null) {
      expect(demo.advance(1 / 60, clear)).toBe("play");
      expect(demo.timeMs).toBeGreaterThanOrEqual(last);
      last = demo.timeMs;
      t += 1000 / 60;
    }
    expect(demo.finishMs).toBe(result.finishMs);
    expect(demo.timeMs).toBe(result.finishMs);
    expect(Math.abs(t - result.finishMs)).toBeLessThan(40);
    let rest = 0;
    while (demo.advance(1 / 60, clear) === "play") rest += 1000 / 60;
    expect(rest).toBeGreaterThan(1400);
    expect(rest).toBeLessThan(1600);
    expect(demo.view.x).toBeGreaterThan(level.finishX);
  });

  it("starts over when it loops, with the effects of every tick", () => {
    const demo = make({ loop: true });
    const seen: string[] = [];
    let cuts = 0;
    for (let t = 0; t < (result.finishMs / 1000 + 1.6) * 2 && cuts < 2; t += 0.1) {
      const now = demo.advance(0.1, (s) => {
        for (const ev of s.fx!) seen.push(ev.type);
        s.fx!.length = 0;
      });
      if (now === "cut") cuts++;
      expect(now).not.toBe("end");
    }
    expect(cuts).toBe(2);
    expect(demo.finishMs).toBeNull();
    expect(demo.timeMs).toBe(0);
    expect(demo.view.x).toBe(level.start.x);
    expect(seen).toContain("finish");
    expect(seen.filter((x) => x === "checkpoint")).toHaveLength(level.checkpoints.length);
  });

  it("ends as well when the inputs lead nowhere", () => {
    const demo = new Demo(level, coastLevel(level), run.events.slice(0, 2));
    let now = "";
    for (let i = 0; i < 3 * 60 * 11 && now !== "end"; i++) now = demo.advance(0.1, clear);
    expect(now).toBe("end");
  });
});
