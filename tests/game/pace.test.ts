import { describe, expect, it } from "vitest";
import { addDays } from "@/game/day";
import { generateLevel } from "@/game/generator";
import { MEDALS, computePaces, medalFor, nextPace } from "@/game/pace";
import { decodeInputs, simulateRun } from "@/game/replay";

describe("medal paces", () => {
  // The last ones are days on which a bot of the plain table is not clearly faster than the medal below it.
  const days = [...Array.from({ length: 12 }, (_, i) => addDays("2026-12-19", i)), "2027-01-05", "2027-01-10", "2027-01-27", "2028-01-07"];

  it.each(days)("%s has four, each clearly faster than the one before, and each ghost runs exactly its time", (day) => {
    const level = generateLevel(day);
    const paces = computePaces(level);
    expect(paces.map((p) => p.medal)).toEqual([...MEDALS]);
    for (let i = 1; i < paces.length; i++) expect(paces[i].timeMs).toBeLessThanOrEqual(paces[i - 1].timeMs * 0.93);
    expect(paces[0].timeMs).toBeGreaterThanOrEqual(paces[1].timeMs * 1.2);
    for (const p of paces) {
      const events = decodeInputs(p.inputs);
      expect(events).not.toBeNull();
      const { result } = simulateRun(level, events!);
      expect(result.finished).toBe(true);
      expect(result.finishMs).toBe(p.timeMs);
      expect(p.splits).toHaveLength(level.checkpoints.length);
      expect(p.timeMs).toBeGreaterThan(12_000);
      expect(p.timeMs).toBeLessThan(75_000);
    }
  });

  it("are the same every time", () => {
    expect(computePaces(generateLevel("2026-12-25"))).toEqual(computePaces(generateLevel("2026-12-25")));
  });

  it("award the best medal reached and point to the next one", () => {
    const paces = MEDALS.map((medal, i) => ({ medal, timeMs: 40_000 - i * 5_000, inputs: "", splits: [] }));
    expect(medalFor(null, paces)).toBeNull();
    expect(medalFor(40_001, paces)).toBeNull();
    expect(medalFor(40_000, paces)).toBe("bronze");
    expect(medalFor(31_000, paces)).toBe("silver");
    expect(medalFor(10_000, paces)).toBe("neon");
    expect(nextPace(null, paces)?.medal).toBe("bronze");
    expect(nextPace(40_000, paces)?.medal).toBe("silver");
    expect(nextPace(26_000, paces)?.medal).toBe("neon");
    expect(nextPace(25_000, paces)).toBeNull();
    expect(nextPace(30_000, [])).toBeNull();
  });
});
