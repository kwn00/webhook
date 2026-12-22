import { describe, expect, it } from "vitest";
import { planBot, playBot } from "@/game/bot";
import { FIRST_DAY, addDays } from "@/game/day";
import { getLevel } from "@/game/generator";
import { encodeInputs, simulateRun } from "@/game/replay";
import { Rng } from "@/game/rng";
import { type InputEvent, INPUT_PRESS, INPUT_RELEASE, INPUT_RESPAWN } from "@/game/sim";
import { copiedFrom, medalRuns } from "@/server/copies";

const DAYS = Array.from({ length: 6 }, (_, i) => addDays(FIRST_DAY, i * 9));
const leader = new Map(DAYS.map((day) => [day, planBot(getLevel(day)).events]));
const later = (events: readonly InputEvent[], ticks: number) => events.map((e) => ({ ...e, tick: e.tick + ticks }));
const isCopy = (day: string, inputs: string, rivals: string[]) =>
  copiedFrom(day, inputs, rivals.map((r) => ({ inputs: r }))) !== null;

describe("medalRuns", () => {
  it("are recognised when somebody sends one in as their own", () => {
    for (const day of DAYS.slice(0, 3)) {
      const runs = medalRuns(day);
      expect(runs.map((r) => r.playerId)).toEqual(["pace:bronze", "pace:silver", "pace:gold", "pace:neon"]);
      for (const r of runs) expect(copiedFrom(day, r.inputs, runs)?.playerId).toBe(r.playerId);
      // A player with the bronze bot's habits, but their own timing, is not a copy.
      expect(copiedFrom(day, encodeInputs(playBot(getLevel(day), { seed: 4711 }).events), runs)).toBeNull();
    }
  });
});

describe("copiedFrom", () => {
  it("never takes independent runs of different skill for copies of each other", () => {
    let pairs = 0;
    for (const day of DAYS) {
      const level = getLevel(day);
      const runs = [
        planBot(level),
        planBot(level, { horizon: 110, interval: 7 }),
        planBot(level, { horizon: 190, interval: 4 }),
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => playBot(level, { seed: n * 7919 })),
      ]
        .filter((b) => b.finished)
        .map((b) => encodeInputs(b.events));
      runs.forEach((run, i) => {
        const others = runs.filter((_, k) => k !== i);
        expect(isCopy(day, run, others), `${day} run ${i}`).toBe(false);
        pairs += others.length;
      });
    }
    expect(pairs).toBeGreaterThan(500);
  });

  it("finds a copy, whatever is put in front of it", () => {
    for (const day of DAYS) {
      const events = leader.get(day)!;
      const rivals = [encodeInputs(playBot(getLevel(day)).events), encodeInputs(events)];
      const release = events.findIndex((e) => e.code === INPUT_RELEASE);
      const copies: Record<string, InputEvent[]> = {
        "the same log": events,
        "one more release that does nothing": [...events.slice(0, release + 1), events[release], ...events.slice(release + 1)],
        "started one tick later": later(events, 1),
        "started two seconds later": later(events, 240),
        "after a respawn": [{ tick: 0, code: INPUT_RESPAWN, dx: 0, dy: 0 }, ...later(events, 60)],
      };
      for (const [what, copy] of Object.entries(copies)) {
        expect(simulateRun(getLevel(day), copy).result.finished, `${day} ${what}`).toBe(true);
        expect(isCopy(day, encodeInputs(copy), rivals), `${day} ${what}`).toBe(true);
      }
    }
  });

  it("finds nearly all copies with a few inputs nudged", () => {
    let nudged = 0;
    let found = 0;
    for (const day of DAYS) {
      const events = leader.get(day)!;
      const rng = new Rng(7);
      for (let i = 0; i < 40; i++) {
        const copy = events.map((e) => ({ ...e }));
        for (let n = rng.int(1, 3); n > 0; n--) {
          const k = rng.int(1, copy.length - 2);
          const e = copy[k];
          e.tick = Math.max(copy[k - 1].tick, Math.min(copy[k + 1].tick, e.tick + rng.int(-5, 5)));
          if (e.code === INPUT_PRESS) {
            e.dx += rng.int(-40, 40);
            e.dy += rng.int(-40, 40);
          }
        }
        // Most nudges make a planner's run fall: such a copy is worth nothing.
        if (!simulateRun(getLevel(day), copy).result.finished) continue;
        nudged++;
        if (isCopy(day, encodeInputs(copy), [encodeInputs(events)])) found++;
      }
    }
    expect(nudged).toBeGreaterThan(30);
    expect(found / nudged).toBeGreaterThan(0.9);
  });

  it("lets honest players share a log that is too short to be anybody's own", () => {
    const short = "0,2,200,0,30,2,200,0,30,2";
    expect(isCopy(FIRST_DAY, short, [short])).toBe(false);
    // Nor does a short rival log say anything about a longer run.
    expect(isCopy(FIRST_DAY, encodeInputs(leader.get(FIRST_DAY)!), [short])).toBe(false);
  });

  it("ignores stored logs it cannot read", () => {
    expect(isCopy(FIRST_DAY, encodeInputs(leader.get(FIRST_DAY)!), ["", "garbage"])).toBe(false);
  });
});
