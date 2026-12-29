import { describe, expect, it } from "vitest";
import { traceRun } from "@/client/run-trace";
import { getLevel } from "@/game/generator";
import { decodeInputs, simulateRun } from "@/game/replay";
import { REAL_RUNS } from "../share/runs";

describe("traceRun", () => {
  it.each(REAL_RUNS)("retells the run of $day", ({ day, inputs, timeMs }) => {
    const level = getLevel(day);
    const events = decodeInputs(inputs)!;
    const { result } = simulateRun(level, events);
    const run = traceRun(level, events)!;
    expect(run.finishMs).toBe(timeMs);
    expect(run.splits).toEqual(result.splits);
    expect(run.falls).toHaveLength(result.falls);
    expect(run.rings.reduce((a, b) => a + b, 0)).toBe(result.ringsUsed);
    expect(run.x).toHaveLength(result.ticks + 1);
    expect(run.x.at(-1)).toBeGreaterThanOrEqual(level.finishX);
  });

  it("breaks the line where the player was put back, and nowhere else", () => {
    const { day, inputs } = REAL_RUNS[0];
    const run = traceRun(getLevel(day), decodeInputs(inputs)!)!;
    const cuts = Array.from(run.cut.keys()).filter((i) => run.cut[i]);
    expect(run.falls).toHaveLength(1);
    expect(cuts).toHaveLength(1);
    expect(cuts[0]).toBeGreaterThan(run.falls[0].tick);
    const hop = (i: number): number => Math.hypot(run.x[i] - run.x[i - 1], run.y[i] - run.y[i - 1]);
    expect(hop(cuts[0])).toBeGreaterThan(100);
    for (let i = 1; i < run.x.length; i++) if (!run.cut[i]) expect(hop(i)).toBeLessThan(60);
  });

  it("has nothing to tell of a run that does not finish", () => {
    expect(traceRun(getLevel("2026-12-24"), [])).toBeNull();
  });
});
