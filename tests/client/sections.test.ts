import { describe, expect, it } from "vitest";
import { traceRun } from "@/client/run-trace";
import { sectionLine, sectionMedals, sectionTimes } from "@/client/sections";
import { addDays } from "@/game/day";
import { getLevel } from "@/game/generator";
import { MEDALS, type Medal, type Pace, computePaces, medalFor } from "@/game/pace";
import { decodeInputs } from "@/game/replay";
import { REAL_RUNS } from "../share/runs";

const rank = (m: Medal | null): number => (m ? MEDALS.indexOf(m) : -1);

describe("sections of a run", () => {
  it("add up to the whole run", () => {
    expect(sectionTimes([1200, 2400, 4800], 50_000)).toEqual([10_000, 10_000, 20_000, 10_000]);
  });

  it("split a medal's time by the usual share of each section", () => {
    const pace = (medal: Medal, timeMs: number, splits: number[]): Pace => ({ medal, timeMs, splits, inputs: "" });
    // Both spend a quarter of their time in each section, apart from silver's slow second one.
    const paces = [pace("bronze", 40_000, [1200, 2400, 3600]), pace("silver", 20_000, [600, 1200, 1800])];
    expect(sectionMedals([1200, 1800, 3012], 33_000, paces)).toEqual(["bronze", "silver", null, "bronze"]);
  });

  it.each([
    ["2026-12-23", "⬛💥⬛⬛⬛"],
    ["2026-12-24", "⬛🥉🥉⬛"],
  ])("are one sign each (%s)", (day, line) => {
    const level = getLevel(day);
    const run = traceRun(level, decodeInputs(REAL_RUNS.find((r) => r.day === day)!.inputs)!)!;
    expect(sectionLine(sectionMedals(run.splits, run.finishMs, computePaces(level)), run)).toBe(line);
  });

  it("put a fall into the section it happened in, once", () => {
    const falls = [100, 150, 700].map((tick) => ({ x: 0, y: 0, tick }));
    expect(sectionLine([null, "gold", "neon"], { splits: [200, 600], falls })).toBe("⬛💥🥇💎💥");
  });

  it("never contradict the medal of the whole run", () => {
    for (let i = 0; i < 12; i++) {
      const level = getLevel(addDays("2026-12-19", i * 5));
      const paces = computePaces(level);
      for (const p of paces) {
        const ranks = sectionMedals(p.splits, p.timeMs, paces).map(rank);
        const whole = rank(medalFor(p.timeMs, paces));
        expect(Math.max(...ranks)).toBeGreaterThanOrEqual(whole);
        expect(Math.min(...ranks)).toBeLessThanOrEqual(whole);
      }
    }
  });
});
