import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type History, loadHistory, medalCounts, mergeHistory, saveHistory, streakOf, withRun } from "@/client/history";
import { SIM_VERSION } from "@/game/constants";
import { addDays } from "@/game/day";

class MemoryStorage {
  readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

const live = (ms = 30_000) => ({ ms, medal: null, live: true });

describe("record book", () => {
  let storage: MemoryStorage;
  beforeEach(() => {
    storage = new MemoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("starts from the local bests of older versions", () => {
    storage.setItem("webhook:pb:2026-12-20", JSON.stringify({ timeMs: 31_000, inputs: "0,2", splits: [], version: SIM_VERSION }));
    storage.setItem("webhook:pb:2026-12-19", JSON.stringify({ timeMs: 30_000, inputs: "0,2", splits: [], version: SIM_VERSION - 1 }));
    storage.setItem("webhook:pb:junk", "{}");
    storage.setItem("webhook:settings", "{}");
    expect(loadHistory()).toEqual({ "2026-12-20": { ms: 31_000, medal: null, live: true } });
  });

  it("survives a round trip and ignores damaged entries", () => {
    const h: History = { "2026-12-20": { ms: 31_000, medal: "silver", live: true }, "2026-12-21": { ms: 40_000, medal: null, live: false } };
    saveHistory(h);
    expect(loadHistory()).toEqual(h);
    storage.setItem("webhook:history", JSON.stringify({ ...h, nope: live(), "2026-12-22": { ms: "x" }, "2026-12-23": { ms: 5, medal: "tin" } }));
    expect(loadHistory()).toEqual({ ...h, "2026-12-23": { ms: 5, medal: null, live: false } });
    storage.setItem("webhook:history", "{oops");
    expect(loadHistory()).toEqual({});
  });

  it("keeps the best time, the best medal and the live flag", () => {
    let h = withRun({}, "2026-12-20", { ms: 40_000, medal: "bronze", live: true });
    h = withRun(h, "2026-12-20", { ms: 30_000, medal: "silver", live: false });
    expect(h["2026-12-20"]).toEqual({ ms: 30_000, medal: "silver", live: true });
    expect(withRun(h, "2026-12-20", { ms: 35_000, medal: "bronze", live: false })).toBe(h);
    expect(medalCounts(h)).toEqual({ bronze: 0, silver: 1, gold: 0, neon: 0 });
  });

  it("never loses what another tab wrote", () => {
    const old: History = { "2026-12-21": live() };
    saveHistory(old);
    // Another tab finishes today's city; this one still holds the old book and only knows the PB.
    saveHistory({ ...old, "2026-12-22": { ms: 30_000, medal: "silver", live: true } });
    saveHistory(withRun(old, "2026-12-22", { ms: 38_000, medal: "bronze", live: false }));
    expect(loadHistory()["2026-12-22"]).toEqual({ ms: 30_000, medal: "silver", live: true });
    expect(mergeHistory(old, {})).toBe(old);
  });

  it("counts a streak up to today, keeps it alive while today is open, and ignores archive practice", () => {
    const today = "2027-01-03";
    const h: History = {};
    expect(streakOf(h, today)).toEqual({ days: 0, today: false });
    for (let i = 1; i <= 3; i++) h[addDays(today, -i)] = live();
    expect(streakOf(h, today)).toEqual({ days: 3, today: false });
    h[today] = live();
    expect(streakOf(h, today)).toEqual({ days: 4, today: true });
    h[addDays(today, -2)] = { ...live(), live: false };
    expect(streakOf(h, today)).toEqual({ days: 2, today: true });
  });
});
