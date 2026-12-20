import { describe, expect, it } from "vitest";
import { LightList, MAX_LIGHTS } from "@/client/render/gl/lights";
import { rgb } from "@/client/render/gl/theme";

const STRIDE = 8;

function list(): LightList {
  const l = new LightList();
  l.begin(0, 0, 1000, 500);
  return l;
}

describe("gl LightList", () => {
  it("stores lights as centre, half size, premultiplied colour, radius", () => {
    const l = list();
    expect(l.add(100, 200, 50, 1, 0.5, 0.25, 2)).toBe(true);
    expect(l.addBox(300, 400, 40, 10, 60, 0.2, 0.4, 0.6, 0.5)).toBe(true);
    expect(l.count).toBe(2);
    expect(Array.from(l.data.subarray(0, STRIDE))).toEqual([100, 200, 0, 0, 2, 1, 0.5, 50]);
    const box = Array.from(l.data.subarray(STRIDE, STRIDE * 2));
    expect(box.slice(0, 4)).toEqual([300, 400, 40, 10]);
    expect(box[4]).toBeCloseTo(0.1, 6);
    expect(box[5]).toBeCloseTo(0.2, 6);
    expect(box[6]).toBeCloseTo(0.3, 6);
    expect(box[7]).toBe(60);
  });

  it("takes theme colours", () => {
    const l = list();
    const c = rgb(0xff8000);
    expect(l.point(10, 10, 20, c, 1.5)).toBe(true);
    expect(l.box(10, 10, 5, 5, 20, c, 1)).toBe(true);
    expect(l.data[4]).toBeCloseTo(1.5, 6);
    expect(l.data[5]).toBeCloseTo((0x80 / 255) * 1.5, 6);
    expect(l.data[6]).toBe(0);
    expect(l.data[STRIDE + 4]).toBeCloseTo(1, 6);
  });

  it("culls lights that cannot reach the view", () => {
    const l = list();
    expect(l.add(-60, 250, 50, 1, 1, 1, 1)).toBe(false);
    expect(l.add(-40, 250, 50, 1, 1, 1, 1)).toBe(true);
    expect(l.add(500, 560, 50, 1, 1, 1, 1)).toBe(false);
    expect(l.add(1040, 250, 50, 1, 1, 1, 1)).toBe(true);
    // A box reaches as far as its half size plus its radius.
    expect(l.addBox(-200, 250, 160, 0, 50, 1, 1, 1, 1)).toBe(true);
    expect(l.addBox(-200, 250, 140, 0, 50, 1, 1, 1, 1)).toBe(false);
    expect(l.count).toBe(3);
    expect(l.dropped).toBe(0);
  });

  it("ignores lights with no radius or intensity", () => {
    const l = list();
    expect(l.add(100, 100, 0, 1, 1, 1, 1)).toBe(false);
    expect(l.add(100, 100, -5, 1, 1, 1, 1)).toBe(false);
    expect(l.add(100, 100, 50, 1, 1, 1, 0)).toBe(false);
    expect(l.add(100, 100, NaN, 1, 1, 1, 1)).toBe(false);
    expect(l.count).toBe(0);
  });

  it("never writes past its capacity and counts what it drops", () => {
    const l = list();
    for (let i = 0; i < MAX_LIGHTS + 40; i++) l.add(500, 250, 10, 1, 1, 1, 1);
    expect(l.count).toBe(MAX_LIGHTS);
    expect(l.dropped).toBe(40);
    expect(l.data.length).toBe(MAX_LIGHTS * STRIDE);
  });

  it("honours a lower limit and clamps it to the capacity", () => {
    const l = list();
    l.setLimit(3);
    for (let i = 0; i < 10; i++) l.add(500, 250, 10, 1, 1, 1, 1);
    expect(l.count).toBe(3);
    expect(l.dropped).toBe(7);
    l.setLimit(1e9);
    l.begin(0, 0, 1000, 500);
    for (let i = 0; i < MAX_LIGHTS + 1; i++) l.add(500, 250, 10, 1, 1, 1, 1);
    expect(l.count).toBe(MAX_LIGHTS);
    l.setLimit(0);
    l.begin(0, 0, 1000, 500);
    expect(l.add(500, 250, 10, 1, 1, 1, 1)).toBe(false);
  });

  it("starts every frame empty", () => {
    const l = list();
    l.add(500, 250, 10, 1, 1, 1, 1);
    l.global(0.2, 0.1, 0);
    l.global(0.1, 0.1, 0.3);
    expect(l.globalR).toBeCloseTo(0.3, 9);
    expect(l.globalG).toBeCloseTo(0.2, 9);
    expect(l.globalB).toBeCloseTo(0.3, 9);
    l.begin(0, 0, 10, 10);
    expect(l.count).toBe(0);
    expect(l.dropped).toBe(0);
    expect([l.globalR, l.globalG, l.globalB]).toEqual([0, 0, 0]);
    // The new rectangle is in force.
    expect(l.add(500, 250, 10, 1, 1, 1, 1)).toBe(false);
  });
});
