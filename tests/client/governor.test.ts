import { describe, expect, it } from "vitest";
import { ResolutionGovernor } from "@/client/render/governor";

const WINDOW = 90;

/** Feed `windows` full judging windows of frames at `ms`; returns the scales seen after each. */
function feed(g: ResolutionGovernor, ms: number, windows: number, active = true): number[] {
  const scales: number[] = [];
  for (let w = 0; w < windows; w++) {
    for (let i = 0; i < WINDOW; i++) g.update(ms, active);
    scales.push(g.scale);
  }
  return scales;
}

describe("ResolutionGovernor", () => {
  it("starts at full resolution and stays there while frames are fast", () => {
    const g = new ResolutionGovernor();
    expect(g.scale).toBe(1);
    expect(feed(g, 16.7, 20).every((s) => s === 1)).toBe(true);
  });

  it("ignores inactive frames and hitches", () => {
    const g = new ResolutionGovernor();
    feed(g, 40, 10, false);
    for (let i = 0; i < WINDOW * 10; i++) g.update(400, true);
    expect(g.scale).toBe(1);
  });

  it("steps down one level per slow window after the warm-up window", () => {
    const g = new ResolutionGovernor();
    const scales = feed(g, 24, 3);
    expect(scales[0]).toBe(1); // grace window after construction/reset
    expect(scales[1]).toBeLessThan(1);
    expect(scales[2]).toBeLessThan(scales[1]);
  });

  it("goes back to the start level when dropping resolution does not help (e.g. a 30 fps cap)", () => {
    const g = new ResolutionGovernor();
    const scales = feed(g, 33.4, 8);
    expect(Math.min(...scales)).toBeLessThan(1);
    expect(scales[scales.length - 1]).toBe(1);
  });

  it("keeps a lower level that helped, then probes back up once frames are fast for a while", () => {
    const g = new ResolutionGovernor();
    feed(g, 24, 2);
    const lowered = g.scale;
    expect(lowered).toBeLessThan(1);
    const after = feed(g, 15, 10);
    expect(after[after.length - 1]).toBeGreaterThan(lowered);
  });

  it("reset(true) returns to full resolution", () => {
    const g = new ResolutionGovernor();
    feed(g, 24, 3);
    expect(g.scale).toBeLessThan(1);
    g.reset(true);
    expect(g.scale).toBe(1);
    expect(g.struggling).toBe(false);
  });
});
