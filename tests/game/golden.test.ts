/**
 * Golden replays: pins six daily courses, a planBot run on each and three fuzz
 * runs per course (bot prefix + random inputs) that reach falls, respawns,
 * presses during the respawn freeze and other paths the bot never plays.
 *
 * Ghosts are stored and sent around (challenge links) as input logs and re-simulated, so ANY change
 * to physics (sim.ts, constants.ts) or course geometry (generator.ts, rng.ts,
 * level.ts) that alters these numbers breaks every stored run. Such a change
 * MUST bump SIM_VERSION in src/game/constants.ts and regenerate the fixtures
 * with `npm run test:golden` (which refuses to overwrite them while
 * SIM_VERSION is unchanged).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SIM_VERSION } from "@/game/constants";
import { FIRST_DAY } from "@/game/day";
import { getLevel } from "@/game/generator";
import { decodeInputs } from "@/game/replay";
import {
  GOLDEN_DAYS,
  GOLDEN_RUN_FIELDS,
  type GoldenFile,
  type PathCoverage,
  citiesDigest,
  goldenCourse,
  goldenRecord,
  pathCoverage,
  physicsConstants,
} from "./helpers";

const golden = JSON.parse(readFileSync(new URL("../golden.json", import.meta.url), "utf8")) as GoldenFile;
const BUMP = "physics/generator changed: bump SIM_VERSION in src/game/constants.ts and run `npm run test:golden`";
const fuzzRuns = golden.runs.filter((r) => r.label.startsWith("fuzz@"));

describe("golden replays", () => {
  it("were recorded for the current SIM_VERSION", () => {
    expect(golden.simVersion, `tests/golden.json is for SIM_VERSION ${golden.simVersion}; run \`npm run test:golden\``).toBe(SIM_VERSION);
  });

  it("pin every tuning constant", () => {
    expect(physicsConstants(), `a value in src/game/constants.ts changed; ${BUMP}`).toEqual(golden.constants);
  });

  it("cover every pinned day with a finished bot run and fuzz runs", () => {
    expect(golden.courses.map((c) => c.day)).toEqual([...GOLDEN_DAYS]);
    for (const day of GOLDEN_DAYS) {
      const runs = golden.runs.filter((r) => r.day === day);
      expect(runs.find((r) => r.label === "bot")?.finished, `${day} bot run`).toBe(true);
      expect(runs.filter((r) => r.label.startsWith("fuzz@")).length, `${day} fuzz runs`).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(golden.courses.map((c) => [c.day, c] as const))("course %s is unchanged", (day, stored) => {
    const now = goldenCourse(day);
    expect(now.geometry, `course geometry for ${day} changed; ${BUMP}`).toBe(stored.geometry);
    expect(now.look, `cosmetic look of ${day} changed (no SIM_VERSION bump needed): run \`npm run test:golden\``).toBe(stored.look);
  });

  it("every city people may have links to is unchanged", () => {
    const { from, days, geometry } = golden.cities;
    expect([from, days]).toEqual([FIRST_DAY, 400]);
    expect(citiesDigest(from, days), `the geometry of a city from ${from} on changed; ${BUMP}`).toBe(geometry);
  });

  it.each(golden.runs.map((r) => [r.day, r.label, r] as const))("%s %s replays bit-exactly", (day, label, stored) => {
    const now = goldenRecord(day, label, stored.inputs, stored.maxTicks);
    for (const field of GOLDEN_RUN_FIELDS) {
      expect(now[field], `${day} ${label}: ${field}; ${BUMP}`).toEqual(stored[field]);
    }
  });

  it("fuzz runs reach the paths ordinary play rarely does", () => {
    const coverage = fuzzRuns.map((run) => {
      const c = pathCoverage(getLevel(run.day), decodeInputs(run.inputs)!, run.maxTicks);
      expect(c.falls, `${run.day} ${run.label} falls`).toBeGreaterThan(0);
      return c;
    });
    for (const key of Object.keys(coverage[0]) as (keyof PathCoverage)[]) {
      expect(coverage.reduce((sum, c) => sum + c[key], 0), `${key} across fuzz runs (stale fixtures after a physics change?)`).toBeGreaterThanOrEqual(10);
    }
  });
});
