import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays } from "@/game/day";
import { SIM_VERSION } from "@/game/constants";
import type { LocalBest } from "@/client/storage";

type Module = typeof import("@/client/storage");

/** localStorage with a size limit; `blocked` makes every write fail the way a disabled storage does. */
class FakeStorage {
  readonly data = new Map<string, string>();
  quota = Infinity;
  blocked = false;
  get length(): number {
    return this.data.size;
  }
  key(i: number): string | null {
    return [...this.data.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    if (this.blocked) throw new DOMException("blocked", "SecurityError");
    let size = k.length + v.length;
    for (const [key, value] of this.data) if (key !== k) size += key.length + value.length;
    if (size > this.quota) throw new DOMException("full", "QuotaExceededError");
    this.data.set(k, v);
  }
  removeItem(k: string): void {
    this.data.delete(k);
  }
}

let disk: FakeStorage;

/** A fresh page load: module state is gone, the storage is what it was. */
async function visit(localStorage: unknown = disk): Promise<Module> {
  vi.resetModules();
  vi.stubGlobal("window", { localStorage });
  return import("@/client/storage");
}

const best = (timeMs: number, version = SIM_VERSION): LocalBest => ({ timeMs, inputs: "0,2,30,0", splits: [100, 200, 300], version });
const DAY = "2026-12-22";
const MS_PER_DAY = 86_400_000;

beforeEach(() => {
  disk = new FakeStorage();
  vi.useFakeTimers({ now: Date.parse("2026-12-22T03:00:00Z") });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("local bests", () => {
  it("come back as they were saved", async () => {
    (await visit()).saveLocalBest(DAY, best(16190));
    const s = await visit();
    expect(s.getLocalBest(DAY)).toEqual(best(16190));
    expect(s.getLocalBest(addDays(DAY, 1))).toBeNull();
  });

  it("are never replaced by a slower run from another tab", async () => {
    const tabA = await visit();
    const tabB = await visit();
    tabB.saveLocalBest(DAY, best(35_000));
    expect(tabA.saveLocalBest(DAY, best(38_000))).toEqual(best(35_000));
    expect((await visit()).getLocalBest(DAY)).toEqual(best(35_000));
    // An equal time leaves the earlier run, a faster one replaces it.
    expect(tabA.saveLocalBest(DAY, { ...best(35_000), inputs: "0,2,31,0" }).inputs).toBe("0,2,30,0");
    expect(tabA.saveLocalBest(DAY, best(34_999))).toEqual(best(34_999));
    expect(tabB.getLocalBest(DAY)?.timeMs).toBe(34_999);
  });

  it("are the faster of what this page could not store and what another tab stored", async () => {
    const tabA = await visit();
    const tabB = await visit();
    disk.blocked = true;
    tabA.saveLocalBest(DAY, best(38_000));
    expect(tabA.getLocalBest(DAY)?.timeMs).toBe(38_000);
    disk.blocked = false;
    tabB.saveLocalBest(DAY, best(40_000));
    expect(tabA.getLocalBest(DAY)?.timeMs).toBe(38_000);
    tabB.saveLocalBest(DAY, best(35_000));
    expect(tabA.getLocalBest(DAY)?.timeMs).toBe(35_000);
  });

  it("from another physics version do not count", async () => {
    const s = await visit();
    s.saveLocalBest(DAY, best(16190, SIM_VERSION - 1));
    expect(s.getLocalBest(DAY)).toBeNull();
    s.saveLocalBest(DAY, best(36162));
    expect(s.getLocalBest(DAY)?.timeMs).toBe(36162);
  });

  it("of an updated game are not overwritten by a tab from before the update", async () => {
    const updated = JSON.stringify(best(35_000, SIM_VERSION + 1));
    disk.data.set(`webhook:pb:${DAY}`, updated);
    const s = await visit();
    expect(s.saveLocalBest(DAY, best(42_000))).toEqual(best(42_000));
    expect(s.getLocalBest(DAY)?.timeMs).toBe(42_000);
    expect(disk.data.get(`webhook:pb:${DAY}`)).toBe(updated);
  });

  it("survive garbage in the storage", async () => {
    disk.data.set(`webhook:pb:${DAY}`, "{oops");
    disk.data.set(`webhook:pb:${addDays(DAY, -1)}`, '{"timeMs":"fast"}');
    disk.data.set(`webhook:pb:${addDays(DAY, -2)}`, "null");
    const s = await visit();
    for (const back of [0, -1, -2]) expect(s.getLocalBest(addDays(DAY, back))).toBeNull();
    s.saveLocalBest(DAY, best(20000));
    expect(s.getLocalBest(DAY)?.timeMs).toBe(20000);
  });

  it("are pruned by when they were saved, never the one just written", async () => {
    const s = await visit();
    const days = Array.from({ length: 400 }, (_, i) => addDays("2027-01-01", i));
    for (const day of days) {
      vi.advanceTimersByTime(1000);
      s.saveLocalBest(day, best(20000));
    }
    const kept = (): number => [...disk.data.keys()].filter((k) => k.startsWith("webhook:pb:")).length;
    expect(kept()).toBe(365);
    expect(s.getLocalBest(days[0])).toBeNull();
    // Archive practice on two of the oldest days: both stay, day after day.
    for (const old of ["2026-12-19", "2026-12-20"]) {
      vi.advanceTimersByTime(1000);
      s.saveLocalBest(old, best(30000));
    }
    vi.advanceTimersByTime(1000);
    s.saveLocalBest(addDays("2027-01-01", 400), best(20000));
    expect(s.getLocalBest("2026-12-19")?.timeMs).toBe(30000);
    expect(s.getLocalBest("2026-12-20")?.timeMs).toBe(30000);
    expect(s.getLocalBest(days[399])?.timeMs).toBe(20000);
    expect(kept()).toBe(365);
  });

  it("make room for each other when the storage is full, the useless and the oldest first", async () => {
    const s = await visit();
    disk.data.set("webhook:pb:2026-12-21", JSON.stringify(best(9000, SIM_VERSION - 1)));
    // From before the time of saving was stored.
    disk.data.set("webhook:pb:2026-12-18", JSON.stringify(best(9000)));
    vi.advanceTimersByTime(1000);
    s.saveLocalBest("2026-12-19", best(1000));
    // Room for half an entry: every new one takes the place of an old one.
    disk.quota = [...disk.data].reduce((n, [k, v]) => n + k.length + v.length, 60);
    const order = ["2026-12-21", "2026-12-18", "2026-12-19"];
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(1000);
      s.saveLocalBest(`2026-12-0${i + 1}`, best(1000));
      expect(order.map((d) => disk.data.has(`webhook:pb:${d}`))).toEqual([0, 1, 2].map((k) => k > i));
      expect(s.getLocalBest(`2026-12-0${i + 1}`)).not.toBeNull();
    }
  });
});

describe("whether records are kept", () => {
  it("is told apart from a storage that is merely full", async () => {
    const s = await visit();
    expect(s.canKeep()).toBe(true);
    expect(disk.data.size).toBe(0);
    s.saveLocalBest(DAY, best(20000));
    disk.quota = 0;
    expect(s.canKeep()).toBe(true);
    disk.quota = Infinity;
    disk.blocked = true;
    expect(s.canKeep()).toBe(false);
  });
});

describe("without a working storage", () => {
  const throwing = {
    get localStorage(): Storage {
      throw new DOMException("denied", "SecurityError");
    },
  };

  it("everything lives as long as the page", async () => {
    vi.resetModules();
    vi.stubGlobal("window", throwing);
    const s: Module = await import("@/client/storage");
    s.saveLocalBest(DAY, best(16190));
    expect(s.getLocalBest(DAY)?.timeMs).toBe(16190);
    s.saveSettings({ ...s.loadSettings(), volume: 0.2 });
    expect(s.loadSettings().volume).toBe(0.2);
    s.saveFlag("coached", "1");
    expect(s.loadFlag("coached")).toBe("1");
    s.saveDetail("flat");
    expect(s.loadDetail()).toBe("flat");
    s.clearDetail();
    expect(s.loadDetail()).toBeNull();
  });

  it("a value that could not be written wins over the older one still stored", async () => {
    const s = await visit();
    s.saveLocalBest(DAY, best(20000));
    disk.blocked = true;
    s.saveLocalBest(DAY, best(15000));
    expect(s.getLocalBest(DAY)?.timeMs).toBe(15000);
    disk.blocked = false;
    s.saveLocalBest(DAY, best(14000));
    expect(s.getLocalBest(DAY)?.timeMs).toBe(14000);
    expect((await visit()).getLocalBest(DAY)?.timeMs).toBe(14000);
  });

  it("the server keeps nothing for anyone", async () => {
    vi.resetModules();
    const s: Module = await import("@/client/storage");
    s.saveFlag("coached", "1");
    s.saveLocalBest(DAY, best(1000));
    expect(s.loadFlag("coached")).toBeNull();
    expect(s.getLocalBest(DAY)).toBeNull();
    expect(s.loadDetail()).toBeNull();
    s.clearDetail();
  });
});

describe("settings", () => {
  const system = (reduced: boolean): void =>
    void vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("prefers-reduced-motion: reduce") && reduced }));

  it("start without screen shake for people who asked for less motion, until they choose", async () => {
    const s = await visit();
    expect(s.loadSettings().screenShake).toBe(true);
    system(false);
    expect(s.loadSettings().screenShake).toBe(true);
    system(true);
    expect(s.loadSettings().screenShake).toBe(false);
    s.saveSettings({ ...s.loadSettings(), screenShake: true });
    expect(s.loadSettings().screenShake).toBe(true);
  });
});

describe("detail this device ended up with", () => {
  it("is remembered for two weeks, the 2D cities for three days", async () => {
    let s = await visit();
    expect(s.loadDetail()).toBeNull();
    for (const d of ["low", "flat", "canvas"] as const) {
      s.saveDetail(d);
      s = await visit();
      expect(s.loadDetail()).toBe(d);
    }
    for (const [d, days] of [["canvas", 3], ["flat", 3], ["low", 14]] as const) {
      s.saveDetail(d);
      vi.advanceTimersByTime(days * MS_PER_DAY - 1);
      expect(s.loadDetail()).toBe(d);
      vi.advanceTimersByTime(1);
      expect(s.loadDetail()).toBeNull();
    }
  });

  it("is forgotten when cleared, when the renderer changed and when it makes no sense", async () => {
    const s = await visit();
    s.saveDetail("low");
    s.clearDetail();
    expect(disk.data.size).toBe(0);
    expect(s.loadDetail()).toBeNull();
    s.saveDetail("low");
    const [key, raw] = [...disk.data][0];
    const stored = JSON.parse(raw) as Record<string, unknown>;
    for (const over of [{ cost: "older" }, { detail: "ultra" }, { savedAt: Date.now() + 1000 }, { savedAt: null }]) {
      disk.data.set(key, JSON.stringify({ ...stored, ...over }));
      expect(s.loadDetail()).toBeNull();
    }
  });
});

it("flags are plain strings under the common prefix", async () => {
  const s = await visit();
  expect(s.loadFlag("seen")).toBeNull();
  s.saveFlag("seen", DAY);
  expect((await visit()).loadFlag("seen")).toBe(DAY);
  expect(disk.data.get("webhook:seen")).toBe(DAY);
});
