/**
 * Proves the daily courses are beatable: the planner bot (src/game/bot.ts)
 * must finish every one of 120 consecutive days, and its recorded inputs must
 * survive the wire format and replay to the identical result (which is exactly
 * what the server does when validating a submitted run).
 */
import { afterAll, describe, expect, it } from "vitest";
import { planBot } from "@/game/bot";
import { MAX_EVENTS, MAX_RUN_TICKS } from "@/game/constants";
import { addDays } from "@/game/day";
import { getLevel } from "@/game/generator";
import { MAX_INPUT_STRING, decodeInputs, encodeInputs, formatTime, simulateRun } from "@/game/replay";

const FROM = "2026-12-19";
const COUNT = 120;
const DAYS = Array.from({ length: COUNT }, (_, i) => addDays(FROM, i));

const times = new Map<string, number>();
const failures: string[] = [];

describe("every daily course is completable", () => {
  it.each(DAYS)("%s", (day) => {
    const level = getLevel(day);
    const bot = planBot(level);
    if (!bot.finished) failures.push(`${day} (stuck at x=${Math.round(bot.lastX)} of ${level.finishX}, falls=${bot.falls})`);
    expect(bot.finished, `planBot did not finish ${day}`).toBe(true);
    expect(bot.ticks).toBeLessThan(MAX_RUN_TICKS);
    times.set(day, bot.finishMs);

    const wire = encodeInputs(bot.events);
    expect(bot.events.length).toBeLessThanOrEqual(MAX_EVENTS);
    expect(wire.length).toBeLessThanOrEqual(MAX_INPUT_STRING);
    const decoded = decodeInputs(wire);
    // The bot can emit -0 aim offsets (Math.round(-0.3)); the wire format canonicalizes them to 0.
    expect(decoded).toEqual(bot.events.map((e) => ({ ...e, dx: e.dx + 0, dy: e.dy + 0 })));

    const { result } = simulateRun(level, decoded!);
    expect(result.finished).toBe(true);
    expect(result.finishMs).toBe(bot.finishMs);
    expect(result.ticks).toBe(bot.ticks);
    expect(result.falls).toBe(bot.falls);
    expect(result.splits).toHaveLength(3);
  });

  afterAll(() => {
    const sorted = [...times.values()].sort((a, b) => a - b);
    const lines = [`planBot sweep ${FROM} +${COUNT} days: finished ${sorted.length}/${COUNT}`];
    if (sorted.length > 0) {
      const median = sorted.length % 2 ? sorted[(sorted.length - 1) >> 1] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      const fastest = [...times.entries()].reduce((a, b) => (b[1] < a[1] ? b : a));
      const slowest = [...times.entries()].reduce((a, b) => (b[1] > a[1] ? b : a));
      lines.push(
        `  min ${formatTime(sorted[0])} (${fastest[0]})  median ${formatTime(median)}  max ${formatTime(sorted[sorted.length - 1])} (${slowest[0]})`,
      );
    }
    lines.push(failures.length ? `  FAILED: ${failures.join(", ")}` : "  failing days: none");
    // Written directly: some reporters (e.g. vitest's agent/minimal one) swallow console output.
    process.stdout.write(`\n${lines.join("\n")}\n`);
  });
});
