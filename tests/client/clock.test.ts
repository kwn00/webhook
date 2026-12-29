import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("server clock", () => {
  let clock: typeof import("@/client/clock");
  beforeEach(async () => {
    vi.resetModules();
    clock = await import("@/client/clock");
  });
  afterEach(() => vi.unstubAllGlobals());
  const T = Date.UTC(2026, 11, 22, 12, 0, 0);
  const day = 24 * 3600_000;

  it("trusts a device clock that is about right", () => {
    clock.noteServerTime(T, T + 1200, T + 1400);
    expect(clock.clockOffset()).toBe(0);
    clock.noteServerTime(T, T - 1800, T + 4000); // a slow request says little
    expect(clock.clockOffset()).toBe(0);
  });

  it("corrects one that is a day ahead, tells once, and does not jitter", () => {
    const told = vi.fn();
    clock.onClockChange(told);
    clock.noteServerTime(T, T + day, T + day + 200);
    expect(clock.clockOffset()).toBeCloseTo(-day, -4);
    clock.noteServerTime(T + 60_000, T + day + 60_900, T + day + 61_000);
    expect(told).toHaveBeenCalledTimes(1);
    clock.noteServerTime(T + 120_000, T + 120_100, T + 120_300); // the player set the clock right
    expect(clock.clockOffset()).toBe(0);
    expect(told).toHaveBeenCalledTimes(2);
  });

  it("ignores nonsense", () => {
    clock.noteServerTime(NaN, 0, 1);
    clock.noteServerTime(T, 5, 1);
    expect(clock.clockOffset()).toBe(0);
  });

  it("asks the server once, and again after a failure", async () => {
    const answers: (() => Response)[] = [
      () => {
        throw new TypeError("offline");
      },
      () => Response.json({ ok: false }, { status: 500 }),
      () => new Response("<html>Sign in to the Wi-Fi</html>"),
      () => Response.json({ now: Date.now() - day }),
    ];
    const fetchMock = vi.fn(async () => answers.shift()!());
    vi.stubGlobal("fetch", fetchMock);
    for (let i = 0; i < 3; i++) {
      await clock.syncClock();
      expect(clock.clockOffset()).toBe(0);
    }
    await clock.syncClock();
    expect(clock.clockOffset()).toBeCloseTo(-day, -4);
    await clock.syncClock();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock).toHaveBeenLastCalledWith("/api/time", expect.objectContaining({ cache: "no-store" }));
  });
});
