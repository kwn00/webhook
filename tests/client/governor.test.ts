import { describe, expect, it } from "vitest";
import { type Detail, DetailGovernor, ResolutionGovernor } from "@/client/render/governor";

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

/** Plays `seconds` with a restart every `every` seconds; `cost(detail, scale)` is the frame time in ms. */
function play(cost: (d: Detail, scale: number) => number, seconds: number, every: number, start: Detail = "high"): { detail: Detail; steps: Detail[] } {
  const res = new ResolutionGovernor();
  const det = new DetailGovernor();
  const steps: Detail[] = [];
  let detail = start;
  const take = (): void => {
    if (!det.wanted) return;
    detail = det.wanted;
    steps.push(detail);
    det.taken();
    res.reset(true);
  };
  let run = 0;
  for (let t = 0; t < seconds * 1000; ) {
    const ms = cost(detail, res.scale);
    t += ms;
    run += ms;
    res.update(ms, true);
    det.update(ms, detail, res);
    if (det.urgent) take();
    if (run >= every * 1000) {
      run = 0;
      take();
      res.reset();
    }
  }
  return { detail, steps };
}

const vsync = (ms: number): number => Math.ceil(ms / 16.667 - 0.02) * 16.667;

describe("DetailGovernor", () => {
  it("leaves a smooth device alone", () => {
    expect(play(() => 16.7, 300, 15).steps).toEqual([]);
  });

  it("does not mistake a 30 fps cap for a slow device, however often the player restarts", () => {
    for (const every of [4, 7, 8, 10, 12, 15, 20, 45, 300]) {
      // (Three runs at least: a step is taken when a run ends.)
      const r = play(() => 33.3, Math.max(600, every * 3.5), every);
      expect(r.detail, `restart every ${every} s`).toBe("high");
      expect(r.steps.length, `restart every ${every} s`).toBeLessThanOrEqual(2);
      expect(play(() => 33.3, 600, every, "low").steps, `on low, restart every ${every} s`).toEqual([]);
    }
  });

  it("steps down to low when geometry sets the pace and low is faster", () => {
    for (const every of [12, 30]) {
      const r = play((d) => vsync(d === "high" ? 26 : 14), 300, every);
      expect(r).toEqual({ detail: "low", steps: ["low"] });
    }
  });

  it("steps down to low when pixels set the pace and even the lowest resolution is too slow", () => {
    expect(play((d, s) => (d === "high" ? 10 + 40 * s * s : 6 + 10 * s * s), 300, 20)).toEqual({ detail: "low", steps: ["low"] });
  });

  it("ends in the 2D city on a device that cannot draw the 3D one", () => {
    const r = play((d) => (d === "high" ? 70 : d === "low" ? 48 : 16), 300, 20);
    expect(r).toEqual({ detail: "flat", steps: ["low", "flat"] });
    const s = play((d) => (d === "high" ? 40 : d === "low" ? 39 : 16), 400, 20);
    expect(s).toEqual({ detail: "flat", steps: ["low", "flat"] });
  });

  it("waits for the end of a run unless the game crawls", () => {
    const res = new ResolutionGovernor();
    const det = new DetailGovernor();
    for (let i = 0; i < 90 * 12 && !det.wanted; i++) {
      res.update(33.3, true);
      det.update(33.3, "high", res);
    }
    expect(det.wanted).toBe("low");
    expect(det.urgent).toBe(false);
    const res2 = new ResolutionGovernor();
    const det2 = new DetailGovernor();
    for (let i = 0; i < 90 * 12 && !det2.wanted; i++) {
      res2.update(60, true);
      det2.update(60, "high", res2);
    }
    expect(det2.urgent).toBe(true);
  });
});
