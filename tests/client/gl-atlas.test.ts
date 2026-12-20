import { describe, expect, it } from "vitest";
import { SkylinePacker } from "@/client/render/gl/core/atlas";
import { Rng } from "@/game/rng";

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Place rectangles until one does not fit; returns what was placed. */
function fill(p: SkylinePacker, sizes: Iterable<[number, number]>): Rect[] {
  const out: Rect[] = [];
  for (const [w, h] of sizes) {
    if (!p.place(w, h)) break;
    out.push({ x: p.x, y: p.y, w, h });
  }
  return out;
}

function* randomSizes(seed: number, min: number, max: number): Generator<[number, number]> {
  const rng = new Rng(seed);
  for (;;) yield [rng.int(min, max), rng.int(min, max)];
}

/** Every rectangle keeps `pad` free px on all sides: inside the atlas, and at least 2 * pad from any other. */
function expectSeparated(rects: Rect[], width: number, height: number, pad: number): void {
  for (const r of rects) {
    expect(r.x).toBeGreaterThanOrEqual(pad);
    expect(r.y).toBeGreaterThanOrEqual(pad);
    expect(r.x + r.w).toBeLessThanOrEqual(width - pad);
    expect(r.y + r.h).toBeLessThanOrEqual(height - pad);
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
      const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
      if (Math.max(gapX, gapY) < pad * 2) throw new Error(`rects ${i} and ${j} are closer than ${pad * 2}px: ${JSON.stringify([a, b])}`);
    }
  }
}

describe("SkylinePacker", () => {
  it("never overlaps and respects the padding", () => {
    for (const pad of [0, 1, 2, 5]) {
      for (let seed = 1; seed <= 8; seed++) {
        const p = new SkylinePacker(512, 512, pad);
        const rects = fill(p, randomSizes(seed * 97 + pad, 3, 90));
        expect(rects.length).toBeGreaterThan(20);
        expectSeparated(rects, 512, 512, pad);
      }
    }
  });

  it("packs mixed sizes tightly", () => {
    const p = new SkylinePacker(1024, 1024, 0);
    const rects = fill(p, randomSizes(42, 8, 64));
    const used = rects.reduce((a, r) => a + r.w * r.h, 0);
    expect(used / (1024 * 1024)).toBeGreaterThan(0.8);
  });

  it("fills a row exactly, then starts the next", () => {
    const p = new SkylinePacker(100, 40, 0);
    const rects = fill(p, [
      [50, 20],
      [50, 20],
      [100, 20],
    ]);
    expect(rects).toEqual([
      { x: 0, y: 0, w: 50, h: 20 },
      { x: 50, y: 0, w: 50, h: 20 },
      { x: 0, y: 20, w: 100, h: 20 },
    ]);
    expect(p.place(1, 1)).toBe(false);
  });

  it("refuses what cannot fit and stays usable", () => {
    const p = new SkylinePacker(64, 64, 2);
    expect(p.place(61, 10)).toBe(false);
    expect(p.place(10, 61)).toBe(false);
    expect(p.place(60, 60)).toBe(true);
    expect([p.x, p.y]).toEqual([2, 2]);
    expect(p.place(1, 1)).toBe(false);
  });

  it("keeps placements when it grows, and uses the new room", () => {
    const p = new SkylinePacker(128, 64, 1);
    const before = fill(p, randomSizes(7, 10, 40));
    expect(p.place(40, 40)).toBe(false);
    p.grow(256);
    const after = fill(p, randomSizes(8, 10, 40));
    expect(after.length).toBeGreaterThan(5);
    expectSeparated([...before, ...after], 128, 256, 1);
    expect(after.some((r) => r.y >= 64)).toBe(true);
  });

  it("starts over after reset", () => {
    const p = new SkylinePacker(64, 64, 0);
    fill(p, randomSizes(3, 5, 30));
    p.reset();
    expect(p.place(64, 64)).toBe(true);
    expect([p.x, p.y]).toEqual([0, 0]);
  });
});
