import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Rival } from "@/client/rivals";
import { SIM_VERSION } from "@/game/constants";
import { addDays } from "@/game/day";
import { Rng } from "@/game/rng";
import { REAL_RUNS } from "../share/runs";

type Module = typeof import("@/client/rivals");
const DAY = "2026-12-24";
const KEY = `webhook:rivals:${DAY}`;

class FakeStorage {
  readonly data = new Map<string, string>();
  quota = Infinity;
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
async function visit(): Promise<Module> {
  vi.resetModules();
  vi.stubGlobal("window", { localStorage: disk });
  return import("@/client/rivals");
}
beforeEach(() => {
  disk = new FakeStorage();
});
afterEach(() => vi.unstubAllGlobals());

const rival = (tag: number, timeMs: number, at: number, name: string | null = `R${tag}`): Rival => ({ tag, name, timeMs, record: `R${tag}x${timeMs}`, at });

describe("merging", () => {
  it("keeps the fastest run under the latest name", async () => {
    const { mergeRivals } = await visit();
    expect(mergeRivals([rival(1, 40_000, 1, "민수")], [rival(1, 38_000, 2, "민수짱")])).toEqual([{ ...rival(1, 38_000, 2), name: "민수짱" }]);
    expect(mergeRivals([rival(1, 38_000, 1, "민수")], [rival(1, 40_000, 2, "민수짱")])).toEqual([{ ...rival(1, 38_000, 2), name: "민수짱" }]);
    // A link without a name does not take one away.
    expect(mergeRivals([rival(1, 38_000, 1, "민수")], [rival(1, 30_000, 2, null)])[0]).toMatchObject({ timeMs: 30_000, name: "민수" });
  });

  it("gives the same runs in whatever order the links are opened", async () => {
    const { mergeRivals } = await visit();
    const rng = new Rng(11);
    for (let round = 0; round < 300; round++) {
      const links = Array.from({ length: 12 }, () => rival(rng.int(1, 5), 30_000 + rng.int(0, 6), 0));
      const open = (order: Rival[]) => order.reduce<Rival[]>((list, r, i) => mergeRivals(list, [{ ...r, at: i }]), []).map((r) => r.record);
      const shuffled = links.map((r) => [rng.next(), r] as const).sort((a, b) => a[0] - b[0]).map(([, r]) => r);
      expect(open(shuffled)).toEqual(open(links));
    }
  });

  it("does not lump strangers together", async () => {
    const { mergeRivals } = await visit();
    const list = mergeRivals([], [rival(0, 40_000, 1, null), rival(0, 41_000, 2, null), rival(0, 40_000, 3, null)]);
    expect(list.map((r) => r.timeMs)).toEqual([40_000, 41_000]);
  });

  it("drops the slowest beyond thirty", async () => {
    const { RIVALS_PER_DAY, mergeRivals } = await visit();
    const list = mergeRivals([], Array.from({ length: 50 }, (_, i) => rival(i + 1, 90_000 - i * 1000, i)));
    expect(list).toHaveLength(RIVALS_PER_DAY);
    expect(list[0].tag).toBe(50);
  });
});

describe("on this device", () => {
  it("are kept per day, added to and removed from what is stored now", async () => {
    const tabA = await visit();
    const tabB = await visit();
    tabA.addRival(DAY, rival(1, 40_000, 1));
    expect(tabB.addRival(DAY, rival(2, 38_000, 2)).map((r) => r.tag)).toEqual([2, 1]);
    expect(tabA.removeRival(DAY, "rival:1").map((r) => r.tag)).toEqual([2]);
    expect(tabB.loadRivals(DAY).map((r) => r.tag)).toEqual([2]);
    expect(tabB.loadRivals(addDays(DAY, 1))).toEqual([]);
    tabB.removeRival(DAY, "rival:2");
    expect(disk.data.has(KEY)).toBe(false);
  });

  it("survive garbage, and do not outlive their city", async () => {
    const m = await visit();
    for (const raw of ["{oops", "null", '{"v":3}', `{"v":${SIM_VERSION},"runs":[null,{"tag":1},{"tag":"1","name":2,"timeMs":-1}]}`]) {
      disk.data.set(KEY, raw);
      expect(m.loadRivals(DAY)).toEqual([]);
    }
    disk.data.set(KEY, JSON.stringify({ v: SIM_VERSION + 1, runs: [rival(1, 40_000, 1)] }));
    expect(m.loadRivals(DAY)).toEqual([]);
  });

  it("are forgotten after sixty days", async () => {
    const m = await visit();
    for (let i = 0; i < 70; i++) m.addRival(addDays(DAY, i), rival(1, 40_000, i));
    expect(disk.data.size).toBe(60);
    expect(disk.data.has(KEY)).toBe(false);
    // An old city that is opened now stays all the same.
    m.addRival(DAY, rival(1, 40_000, 99));
    expect(m.loadRivals(DAY)).toHaveLength(1);
  });

  it("make room for the player's own bests, and never take it from them", async () => {
    const m = await visit();
    const storage = await import("@/client/storage");
    const best = { timeMs: 30_000, inputs: "0,2,30,0", splits: [1, 2, 3], version: SIM_VERSION };
    storage.saveLocalBest(DAY, best);
    for (let i = 0; i < 5; i++) m.addRival(addDays(DAY, i), rival(1, 40_000, i));
    disk.quota = [...disk.data].reduce((n, [k, v]) => n + k.length + v.length, 10);
    storage.saveLocalBest(addDays(DAY, 9), best);
    expect(storage.getLocalBest(DAY)).toEqual(best);
    expect((await visit()).loadRivals(DAY)).toEqual([]);
    const again = await visit();
    disk.quota = 0;
    for (const k of [...disk.data.keys()]) if (k.startsWith("webhook:rivals:")) disk.data.delete(k);
    again.addRival(DAY, rival(2, 41_000, 1)); // does not fit: remembered for this page only
    expect(again.loadRivals(DAY)).toHaveLength(1);
    expect([...disk.data.keys()].filter((k) => k.startsWith("webhook:pb:"))).toHaveLength(2);
  });

  it("make room for the record book and the name", async () => {
    const m = await visit();
    const { loadHistory, saveHistory } = await import("@/client/history");
    const { getIdentity, setPlayerName } = await import("@/client/identity");
    getIdentity();
    for (let i = 0; i < 5; i++) m.addRival(addDays(DAY, i), rival(1, 40_000, i));
    disk.quota = [...disk.data].reduce((n, [k, v]) => n + k.length + v.length, 5);
    saveHistory({ [DAY]: { ms: 30_000, medal: "gold", live: true } });
    expect(loadHistory()[DAY]?.ms).toBe(30_000);
    expect(m.loadRivals(DAY)).toEqual([]);
    expect(m.loadRivals(addDays(DAY, 4))).toHaveLength(1);
    disk.quota = [...disk.data].reduce((n, [k, v]) => n + k.length + v.length, 0);
    setPlayerName("네온고양이");
    expect(JSON.parse(disk.data.get("webhook:identity")!).name).toBe("네온고양이");
  });

  it("unpack to the run that was sent", async () => {
    const m = await visit();
    const { inputs, record } = REAL_RUNS[1];
    expect(m.rivalInputs(DAY, { record })).toBe(inputs);
    expect(m.rivalInputs(DAY, { record: "Rnonsense" })).toBeNull();
  });
});

it("names that do not tell friends apart get a tag", async () => {
  const { lookalikes, shortTag } = await visit();
  const list = [rival(1, 1000, 1, "민수"), rival(2, 1000, 1, "민 수"), rival(3, 1000, 1, "지영"), rival(4, 1000, 1, null), rival(0xabc, 1000, 1, null)];
  expect([...lookalikes(list, "나")]).toEqual(["rival:1", "rival:2", "rival:4", `rival:${0xabc}`]);
  expect([...lookalikes([rival(1, 1000, 1, "You"), rival(2, 1000, 1, "Kim")], "You")]).toEqual(["rival:1"]);
  expect(shortTag(list[4])).toBe("0abc");
});
