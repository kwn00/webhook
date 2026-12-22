import { beforeEach, describe, expect, it, vi } from "vitest";

describe("server clock", () => {
  let clock: typeof import("@/client/clock");
  beforeEach(async () => {
    vi.resetModules();
    clock = await import("@/client/clock");
  });
  const T = Date.UTC(2026, 11, 22, 12, 0, 0);
  const header = (ms: number) => new Date(ms).toUTCString();

  it("trusts a device clock that is about right", () => {
    clock.noteServerDate(header(T), T + 1200, T + 1400);
    expect(clock.clockOffset()).toBe(0);
    clock.noteServerDate(header(T), T - 1800, T + 3000); // a slow request says little
    expect(clock.clockOffset()).toBe(0);
  });

  it("corrects one that is a day ahead, tells once, and does not jitter", () => {
    const told = vi.fn();
    clock.onClockChange(told);
    const day = 24 * 3600_000;
    clock.noteServerDate(header(T), T + day, T + day + 200);
    expect(clock.clockOffset()).toBeCloseTo(-day, -4);
    clock.noteServerDate(header(T + 60_000), T + day + 60_900, T + day + 61_000);
    expect(told).toHaveBeenCalledTimes(1);
    clock.noteServerDate(header(T + 120_000), T + 120_100, T + 120_300); // the player set the clock right
    expect(clock.clockOffset()).toBe(0);
    expect(told).toHaveBeenCalledTimes(2);
  });

  it("ignores missing and broken headers", () => {
    clock.noteServerDate(null, 0, 1);
    clock.noteServerDate("soon", 0, 1);
    expect(clock.clockOffset()).toBe(0);
  });
});
