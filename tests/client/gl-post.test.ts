import { describe, expect, it } from "vitest";
import { MAX_SHOCKWAVES, Shockwaves } from "@/client/render/gl/post";

function activeCount(w: Shockwaves): number {
  let n = 0;
  for (let i = 0; i < MAX_SHOCKWAVES; i++) if (w.active(i)) n++;
  return n;
}

describe("gl Shockwaves", () => {
  it("fills free slots first", () => {
    const w = new Shockwaves();
    const slots = new Set<number>();
    for (let i = 0; i < MAX_SHOCKWAVES; i++) slots.add(w.spawn(i * 10, 0, 100, 10, 1, 20));
    expect(slots.size).toBe(MAX_SHOCKWAVES);
    expect(activeCount(w)).toBe(MAX_SHOCKWAVES);
  });

  it("recycles the wave closest to its end when full", () => {
    const w = new Shockwaves();
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      w.spawn(i, 0, 100, 10, 1, 20);
      w.update(0.05);
    }
    // Slot 0 is the oldest (0.4 s of 1 s); a short wave that is nearly over beats it.
    const short = w.spawn(500, 0, 100, 10, 0.1, 20);
    expect(short).toBe(0);
    w.update(0.09);
    const next = w.spawn(600, 0, 100, 10, 1, 20);
    expect(next).toBe(short);
    expect(w.x[next]).toBe(600);
    expect(activeCount(w)).toBe(MAX_SHOCKWAVES);
  });

  it("reuses a finished slot rather than cutting a live wave short", () => {
    const w = new Shockwaves();
    for (let i = 0; i < MAX_SHOCKWAVES; i++) w.spawn(i, 0, 100, 10, i === 3 ? 0.1 : 5, 20);
    w.update(0.2);
    expect(w.active(3)).toBe(false);
    expect(activeCount(w)).toBe(MAX_SHOCKWAVES - 1);
    expect(w.spawn(999, 0, 100, 10, 5, 20)).toBe(3);
    expect(activeCount(w)).toBe(MAX_SHOCKWAVES);
  });

  it("expands outward while its strength decays to zero", () => {
    const w = new Shockwaves();
    const i = w.spawn(0, 0, 200, 16, 1, 50);
    let lastR = w.radiusAt(i);
    let lastS = w.strengthAt(i);
    expect(lastR).toBeCloseTo(30, 6);
    expect(lastS).toBeCloseTo(16, 6);
    for (let k = 0; k < 9; k++) {
      w.update(0.1);
      expect(w.active(i)).toBe(true);
      expect(w.radiusAt(i)).toBeGreaterThan(lastR);
      expect(w.strengthAt(i)).toBeLessThan(lastS);
      lastR = w.radiusAt(i);
      lastS = w.strengthAt(i);
    }
    expect(lastR).toBeLessThanOrEqual(200);
    expect(lastR).toBeGreaterThan(190);
    expect(lastS).toBeLessThan(0.5);
    w.update(0.2);
    expect(w.active(i)).toBe(false);
  });

  it("clears", () => {
    const w = new Shockwaves();
    for (let i = 0; i < 5; i++) w.spawn(i, 0, 100, 10, 1, 20);
    w.clear();
    expect(activeCount(w)).toBe(0);
  });

  it("tolerates a zero duration", () => {
    const w = new Shockwaves();
    const i = w.spawn(0, 0, 100, 10, 0, 20);
    expect(Number.isFinite(w.radiusAt(i))).toBe(true);
    w.update(0.016);
    expect(w.active(i)).toBe(false);
  });
});
