import { describe, expect, it } from "vitest";
import { Rng, hashString } from "@/game/rng";

const U32 = 4294967296;

function draws(rng: Rng, n: number): number[] {
  return Array.from({ length: n }, () => rng.nextU32());
}

/** Pearson chi-square statistic of counts against a uniform expectation. */
function chiSquare(counts: number[], total: number): number {
  const expected = total / counts.length;
  return counts.reduce((acc, c) => acc + ((c - expected) * (c - expected)) / expected, 0);
}

describe("hashString", () => {
  it("is pinned to known xmur3 outputs (courses depend on these exact seeds)", () => {
    expect(hashString("")).toBe(167010153);
    expect(hashString("a")).toBe(519299066);
    expect(hashString("webhook:2026-12-19")).toBe(3752904674);
    expect(hashString("네온")).toBe(1378464178);
  });

  it("returns unsigned 32-bit integers", () => {
    for (const s of ["", "x", "webhook:2027-01-01", "a".repeat(1000), "\u0000\uffff"]) {
      const h = hashString(s);
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(U32);
    }
  });

  it("is sensitive to every character, order and length", () => {
    const inputs = ["webhook:2026-12-19", "webhook:2026-12-18", "webhook:2026-21-19", "webhook:2026-12-19 ", "ab", "ba", "a", "aa"];
    const hashes = new Set(inputs.map(hashString));
    expect(hashes.size).toBe(inputs.length);
  });

  it("has no collisions across 20k consecutive day-like keys", () => {
    const seen = new Set<number>();
    for (let i = 0; i < 20_000; i++) seen.add(hashString(`webhook:${i}`));
    expect(seen.size).toBe(20_000);
  });
});

describe("Rng", () => {
  it("is pinned to known sfc32 outputs", () => {
    expect(draws(new Rng(12345), 5)).toEqual([3863689114, 4103635912, 1461005785, 3636925386, 1217802466]);
    expect(draws(new Rng(0), 3)).toEqual([3964317691, 2295682031, 2113742504]);
  });

  it("replays the same stream for the same seed", () => {
    expect(draws(new Rng(987654321), 1000)).toEqual(draws(new Rng(987654321), 1000));
  });

  it("treats the seed as uint32", () => {
    expect(draws(new Rng(-1), 10)).toEqual(draws(new Rng(0xffffffff), 10));
    expect(draws(new Rng(U32 + 7), 10)).toEqual(draws(new Rng(7), 10));
  });

  it("diverges immediately for adjacent seeds", () => {
    for (let seed = 0; seed < 50; seed++) {
      expect(new Rng(seed).nextU32()).not.toBe(new Rng(seed + 1).nextU32());
    }
  });

  it("nextU32 and next stay in range", () => {
    const r = new Rng(42);
    for (let i = 0; i < 10_000; i++) {
      const u = r.nextU32();
      expect(Number.isInteger(u) && u >= 0 && u < U32).toBe(true);
      const f = r.next();
      expect(f >= 0 && f < 1).toBe(true);
    }
  });

  it("next() is uniform: mean, variance and 32-bucket chi-square", () => {
    const r = new Rng(hashString("distribution"));
    const n = 200_000;
    const buckets = new Array<number>(32).fill(0);
    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const v = r.next();
      sum += v;
      sumSq += v * v;
      buckets[Math.floor(v * 32)]++;
    }
    const mean = sum / n;
    expect(Math.abs(mean - 0.5)).toBeLessThan(0.005);
    expect(Math.abs(sumSq / n - mean * mean - 1 / 12)).toBeLessThan(0.003);
    // 31 degrees of freedom: p = 0.001 critical value is ~61.1.
    expect(chiSquare(buckets, n)).toBeLessThan(61.1);
  });

  it("has no obvious serial correlation", () => {
    const r = new Rng(31337);
    const n = 100_000;
    let prev = r.next();
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const v = r.next();
      acc += (prev - 0.5) * (v - 0.5);
      prev = v;
    }
    // Lag-1 autocorrelation (variance of U(0,1) is 1/12).
    expect(Math.abs(acc / n / (1 / 12))).toBeLessThan(0.02);
  });

  it("int(min, max) is inclusive on both ends and never leaves the range", () => {
    const r = new Rng(7);
    const counts = new Map<number, number>();
    for (let i = 0; i < 60_000; i++) {
      const v = r.int(1, 6);
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    expect([...counts.keys()].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(chiSquare([...counts.values()], 60_000)).toBeLessThan(20.5); // 5 dof, p = 0.001
    for (let i = 0; i < 2000; i++) {
      const v = r.int(-3, 3);
      expect(Number.isInteger(v) && v >= -3 && v <= 3).toBe(true);
    }
    for (let i = 0; i < 100; i++) expect(r.int(5, 5)).toBe(5);
  });

  it("range(min, max) stays in [min, max)", () => {
    const r = new Rng(99);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < 20_000; i++) {
      const v = r.range(-40, 40);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    expect(lo).toBeGreaterThanOrEqual(-40);
    expect(hi).toBeLessThan(40);
    expect(lo).toBeLessThan(-39);
    expect(hi).toBeGreaterThan(39);
  });

  it("chance() respects the extremes and the probability", () => {
    const r = new Rng(5);
    let hits = 0;
    for (let i = 0; i < 1000; i++) {
      expect(r.chance(0)).toBe(false);
      expect(r.chance(1)).toBe(true);
    }
    for (let i = 0; i < 50_000; i++) if (r.chance(0.3)) hits++;
    expect(Math.abs(hits / 50_000 - 0.3)).toBeLessThan(0.01);
  });

  it("pick() reaches every element", () => {
    const r = new Rng(11);
    const items = ["a", "b", "c", "d", "e"] as const;
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) seen.add(r.pick(items));
    expect(seen.size).toBe(items.length);
  });

  it("weighted() follows the weights and never picks zero-weight items", () => {
    const r = new Rng(13);
    const items = ["zero", "one", "three", "alsoZero"];
    const weights = [0, 1, 3, 0];
    const counts: Record<string, number> = { zero: 0, one: 0, three: 0, alsoZero: 0 };
    const n = 40_000;
    for (let i = 0; i < n; i++) counts[r.weighted(items, weights)]++;
    expect(counts.zero).toBe(0);
    expect(counts.alsoZero).toBe(0);
    expect(Math.abs(counts.three / n - 0.75)).toBeLessThan(0.01);
  });

  describe("fork", () => {
    it("is deterministic for the same parent state and label", () => {
      expect(draws(new Rng(1).fork("geo"), 100)).toEqual(draws(new Rng(1).fork("geo"), 100));
    });

    it("gives different streams for different labels", () => {
      const a = draws(new Rng(1).fork("look"), 100);
      const b = draws(new Rng(1).fork("geo"), 100);
      expect(a).not.toEqual(b);
      expect(a.filter((v, i) => v === b[i]).length).toBe(0);
    });

    it("advances the parent by exactly one draw", () => {
      const parent = new Rng(77);
      const reference = new Rng(77);
      parent.fork("child");
      reference.nextU32();
      expect(draws(parent, 20)).toEqual(draws(reference, 20));
    });

    it("children are independent of each other and of the parent", () => {
      const p1 = new Rng(2024);
      const look1 = p1.fork("look");
      const geo1 = p1.fork("geo");
      // Consuming one child heavily must not change its sibling or the parent.
      const p2 = new Rng(2024);
      const look2 = p2.fork("look");
      const geo2 = p2.fork("geo");
      draws(look2, 10_000);
      expect(draws(geo2, 50)).toEqual(draws(geo1, 50));
      expect(draws(p2, 50)).toEqual(draws(p1, 50));
      expect(draws(look1, 10)).not.toEqual(draws(geo1, 10));
    });

    it("sibling streams are uncorrelated", () => {
      const p = new Rng(hashString("fork-correlation"));
      const a = p.fork("a");
      const b = p.fork("b");
      const n = 50_000;
      let acc = 0;
      for (let i = 0; i < n; i++) acc += (a.next() - 0.5) * (b.next() - 0.5);
      expect(Math.abs(acc / n / (1 / 12))).toBeLessThan(0.03);
    });
  });
});
