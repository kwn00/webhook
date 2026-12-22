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

  it("ignores inactive frames and lone hitches", () => {
    const g = new ResolutionGovernor();
    feed(g, 40, 10, false);
    for (let i = 0; i < WINDOW * 20; i++) expect(g.update(i % 30 < 2 ? 400 : 16.7, true)).toBe(false);
    expect(g.mean).toBeCloseTo(16.7);
  });

  it("takes long frames in a row for what they are: a device that slow", () => {
    const g = new ResolutionGovernor();
    let changed = 0;
    for (let i = 0; i < 40; i++) if (g.update(400, true)) changed++;
    expect(changed).toBeGreaterThan(1);
    expect(g.mean).toBe(400);
  });

  it("closes a window after 3 s of play when 90 frames take longer, but not on fewer than 4 frames", () => {
    const framesTo = (ms: number): number => {
      const g = new ResolutionGovernor();
      for (let i = 1; ; i++) if (g.update(ms, true)) return i;
    };
    // (After 1.5 s of warm-up, and the two long frames that could still be lone hitches.)
    expect(framesTo(24)).toBe(63 + 90);
    expect(framesTo(100)).toBe(15 + 30);
    expect(framesTo(900)).toBe(2 + 2 + 4);
    expect(framesTo(5000)).toBe(2 + 2 + 4);
  });

  it("carries an unfinished window over a restart", () => {
    const g = new ResolutionGovernor();
    let changed = false;
    // 2.5 s runs, 1 s of each after the warm-up: no single one fills a window.
    for (let run = 0; run < 3; run++) {
      for (let i = 0; i < 25; i++) changed = g.update(100, true) || changed;
      expect(changed).toBe(run === 2);
      g.reset();
    }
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

interface Played {
  detail: Detail;
  steps: Detail[];
  /** Play time at each step (s). */
  at: number[];
  settled: boolean;
}

type Cost = (d: Detail, scale: number, frame: number) => number;

/** Plays `seconds` with a restart every `every` seconds; `cost(detail, scale, frame)` is the frame time in ms. */
function run(cost: Cost, seconds: number, every: number, start: Detail = "high"): Played {
  const res = new ResolutionGovernor();
  const det = new DetailGovernor();
  const steps: Detail[] = [];
  const at: number[] = [];
  let detail = start;
  let t = 0;
  const take = (): void => {
    if (!det.wanted) return;
    detail = det.wanted;
    steps.push(detail);
    at.push(t / 1000);
    det.taken();
    res.reset(true);
  };
  let run = 0;
  for (let i = 0; t < seconds * 1000; i++) {
    const ms = cost(detail, res.scale, i);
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
  return { detail, steps, at, settled: det.settled };
}

function play(cost: Cost, seconds: number, every: number, start: Detail = "high"): { detail: Detail; steps: Detail[] } {
  const { detail, steps } = run(cost, seconds, every, start);
  return { detail, steps };
}

const vsync = (ms: number): number => Math.ceil(ms / 16.667 - 0.02) * 16.667;

describe("DetailGovernor", () => {
  it("leaves a smooth device alone", () => {
    for (const every of [3, 7, 15, 300]) {
      expect(play(() => 16.7, 300, every).steps).toEqual([]);
      // A hitch every 5 s, half of them over the hitch limit.
      expect(play((_d, _s, i) => (i % 300 ? 16.7 : i % 600 ? 180 : 700), 300, every).steps).toEqual([]);
    }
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

  it("does not give the 3D city up when such a capped device also hitches now and then", () => {
    for (const every of [4, 7, 15, 300]) {
      const jank = (_d: Detail, _s: number, i: number): number => (i % 450 < 3 ? 130 : 33.3);
      expect(play(jank, 900, every).steps, `restart every ${every} s`).not.toContain("flat");
      expect(play(jank, 900, every, "low").steps, `on low, restart every ${every} s`).toEqual([]);
    }
  });

  it("puts a device that draws a few frames a second in the 2D city at once, restarts or not", () => {
    for (const ms of [100, 200, 400, 1000]) {
      for (const every of [7, 15, Infinity]) {
        const r = run((d) => (d === "flat" ? 16.7 : ms), 120, every);
        const label = `${ms} ms, restart every ${every} s`;
        expect(r.steps, label).toEqual(["flat"]);
        expect(r.at[0], label).toBeLessThan(ms < 1000 ? 11 : 15);
        expect(r.settled, label).toBe(true);
      }
    }
  });

  it("goes on to Canvas 2D when WebGL crawls in the 2D city too", () => {
    for (const every of [7, 15, Infinity]) {
      // A software rasteriser at 1280x720, then a weak chip that is only a little too slow.
      const soft = run((d) => ({ high: 1450, low: 450, flat: 100, canvas: 17 })[d], 120, every);
      expect(soft.steps).toEqual(["flat", "canvas"]);
      expect(soft.at[1]).toBeLessThan(40);
      expect(soft.settled).toBe(true);
      const weak = run((d) => (d === "canvas" ? 20 : 60), 300, every);
      expect(weak.steps).toEqual(["low", "flat", "canvas"]);
    }
    // The lowest resolution is enough here, or it is no crawl: WebGL stays.
    expect(run((d, s) => (d === "flat" ? 10 + 70 * s * s : 120), 300, 15).detail).toBe("flat");
    expect(run((d) => (d === "flat" ? 40 : 120), 300, 15).detail).toBe("flat");
    // Nothing below Canvas 2D.
    expect(run(() => 300, 300, 15).steps).toEqual(["flat", "canvas"]);
  });

  it("settles on a step only once it has been measured, and never on a detail the session began with", () => {
    const res = new ResolutionGovernor();
    const det = new DetailGovernor();
    const frames = (n: number, ms: number, d: Detail): void => {
      for (let i = 0; i < n; i++) {
        res.update(ms, true);
        det.update(ms, d, res);
      }
    };
    frames(200, 200, "high");
    expect(det.wanted).toBe("flat");
    expect(det.settled).toBe(false);
    det.taken();
    res.reset(true);
    frames(100, 16.7, "flat");
    expect(det.settled).toBe(false);
    frames(90, 16.7, "flat");
    expect(det.settled).toBe(true);
    det.reset();
    expect(det.settled).toBe(false);

    for (const d of ["high", "low", "flat", "canvas"] as const) expect(run(() => 16.7, 60, 15, d).settled).toBe(false);
    // "low" on trial at a 30 fps cap: back on "high" there is nothing to remember.
    const capped = run(() => 33.3, 300, 15);
    expect(capped.steps).toEqual(["low", "high"]);
    expect(capped.settled).toBe(false);
    expect(run((d) => (d === "high" ? 33.3 : 16.7), 300, 15)).toMatchObject({ steps: ["low"], settled: true });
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
