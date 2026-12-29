/**
 * The controller itself, with a renderer that draws nothing and an input manager driven by the test. The browser
 * globals it touches are stubbed one by one below; frames are run by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioEngine } from "@/client/audio";
import { Game } from "@/client/game";
import type { InputHandlers, PressAim } from "@/client/input";
import type { RendererOptions } from "@/client/render";
import type { Detail } from "@/client/render/governor";
import { DEFAULT_SETTINGS, type FinishResult, type GameCallbacks, type GhostSpec, type RenderFrame, type Settings } from "@/client/types";
import { playBot, planBot } from "@/game/bot";
import { SIM_VERSION } from "@/game/constants";
import { generateLevel } from "@/game/generator";
import { InputFeeder, decodeInputs, encodeInputs } from "@/game/replay";
import { INPUT_PRESS, INPUT_PRESS_AUTO, INPUT_RELEASE, type SimState, createSim, step } from "@/game/sim";
import { gridIndex } from "@/share/aim";

interface FakeRenderer {
  kind: "webgl" | "canvas2d";
  opts: RendererOptions;
  calls: string[];
  fx: string[];
  frame: RenderFrame | null;
}

const fake = vi.hoisted(() => ({
  renderers: [] as unknown[],
  input: null as unknown,
  detail: null as string | null,
  best: null as unknown,
}));

vi.mock("@/client/render", () => ({
  createRenderer: (_canvas: unknown, opts: RendererOptions) => {
    const r: FakeRenderer = { kind: opts.prefer === "canvas2d" ? "canvas2d" : "webgl", opts, calls: [], fx: [], frame: null };
    fake.renderers.push(r);
    const note = (name: string) => () => void r.calls.push(name);
    return {
      kind: r.kind,
      setLevel: note("setLevel"),
      setQuality: (q: string) => void r.calls.push(q),
      resize: note("resize"),
      setResolutionScale: note("scale"),
      simplify: note("simplify"),
      destroy: note("destroy"),
      fx: (ev: { type: string }) => void r.fx.push(ev.type),
      render: (f: RenderFrame) => {
        r.frame = { ...f, camera: { ...f.camera }, player: { ...f.player } };
      },
    };
  },
}));

vi.mock("@/client/input", () => ({
  InputManager: class {
    enabled = true;
    lastDevice = "mouse";
    autoAimTouch = false;
    private held = false;
    constructor(
      _host: unknown,
      readonly h: InputHandlers,
    ) {
      fake.input = this;
    }
    press(aim: PressAim) {
      if (!this.enabled) return;
      this.held = true;
      this.h.press(aim);
    }
    release() {
      if (!this.held) return;
      this.held = false;
      this.h.release();
    }
    cancelHold() {
      this.release();
    }
    pollGamepad() {}
    destroy() {}
  },
}));

vi.mock("@/client/storage", () => ({
  loadDetail: () => fake.detail,
  saveDetail: (d: string) => {
    fake.detail = d;
  },
  clearDetail: () => {
    fake.detail = null;
  },
  getLocalBest: () => fake.best,
}));

const level = generateLevel("2026-12-22");
const novice = playBot(level);
const auto: PressAim = { kind: "auto" };

let now = 0;
let raf: ((t: number) => void) | null = null;
const listeners = new Map<string, () => void>();
let resizeHost: () => void = () => {};
const sounds: string[] = [];
const audio = { ui: (k: string) => sounds.push(k), fx: (ev: { type: string }) => sounds.push(ev.type), update: () => {} } as unknown as AudioEngine;

beforeEach(() => {
  now = 1000;
  sounds.length = 0;
  listeners.clear();
  fake.renderers.length = 0;
  fake.detail = null;
  fake.best = null;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const target = {
    addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  vi.stubGlobal("window", { ...target, devicePixelRatio: 1 });
  vi.stubGlobal("document", { ...target, hidden: false, createElement: () => ({ style: {}, setAttribute: () => {}, remove: () => {} }) });
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("requestAnimationFrame", (fn: (t: number) => void) => {
    raf = fn;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(fn: () => void) {
        resizeHost = fn;
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function make(cb: GameCallbacks = {}, settings: Partial<Settings> = {}) {
  const host = { getBoundingClientRect: () => ({ width: 1280, height: 720 }), appendChild: () => {} } as unknown as HTMLElement;
  const game = new Game(host, cb, { ...DEFAULT_SETTINGS, ...settings }, audio);
  game.load(level);
  const input = fake.input as { lastDevice: string; h: InputHandlers; press(a: PressAim): void; release(): void };
  const peek = game as unknown as { sim: SimState; events: Parameters<typeof encodeInputs>[0] };
  return { game, input, peek };
}

const picture = (): FakeRenderer => fake.renderers[fake.renderers.length - 1] as FakeRenderer;

/** Run frames for `ms`. */
function play(ms: number, frameMs = 1000 / 60): void {
  for (let t = 0; t < ms; t += frameMs) {
    now += frameMs;
    raf?.(now);
  }
}

/** The recorded log, sent through the wire format and replayed, ends in the live state. */
function expectSameAsLog(peek: { sim: SimState; events: Parameters<typeof encodeInputs>[0] }): void {
  const s = createSim(level);
  const feeder = new InputFeeder(decodeInputs(encodeInputs(peek.events))!);
  while (s.tick < peek.sim.tick) step(level, s, feeder.at(s.tick));
  const pick = (v: SimState) => [v.x, v.y, v.vx, v.vy, v.falls, v.hooked, v.held, v.finished];
  expect(pick(s)).toEqual(pick(peek.sim));
}

describe("the aim grid", () => {
  const aims: Record<string, (i: number) => PressAim> = {
    mouse: (i) => ({ kind: "screen", sx: 640 + 61 * i, sy: 300 - 37 * i }),
    "mouse far off the course": (i) => ({ kind: "screen", sx: 90_000 - 7001 * i, sy: -80_000 }),
    touch: (i) => ({ kind: "screen", sx: 800 + 20 * i, sy: 20 + 5 * i }),
    gamepad: (i) => ({ kind: "dir", dx: Math.round(1000 * Math.cos(i / 9)), dy: -Math.round(1000 * Math.sin(i / 9)) }),
  };

  it.each(Object.keys(aims))("%s: what is flown is what is recorded, and fits a link", (device) => {
    const { input, peek } = make();
    input.lastDevice = device.split(" ")[0];
    for (let i = 0; i < 12; i++) {
      input.press(aims[device](i));
      play(330);
      input.release();
      play(180);
    }
    const manual = peek.events.filter((e) => e.code === INPUT_PRESS);
    expect(manual.length).toBeGreaterThan(2);
    for (const e of manual) expect(gridIndex(e.dx, e.dy), `${e.dx},${e.dy}`).not.toBeNull();
    expectSameAsLog(peek);
  });
});

describe("pause", () => {
  /** Swinging on a rope, then paused for five seconds. */
  function pausedMidSwing(cb: GameCallbacks = {}) {
    const g = make(cb);
    g.input.press(auto);
    play(400);
    expect(g.peek.sim.hooked).toBe(true);
    g.game.setPaused(true);
    play(5000);
    const tick = g.peek.sim.tick;
    g.game.setPaused(false);
    return { ...g, tick };
  }

  it("waits for the player after it, then goes on by itself", () => {
    const { game, peek, tick } = pausedMidSwing();
    expect(sounds.filter((x) => x === "countdown")).toHaveLength(1);
    play(600);
    expect(peek.sim.tick).toBe(tick);
    expect(peek.sim.hooked).toBe(true);
    expect(game.getHud().resumeMs).toBeGreaterThan(500);
    expect(game.getHud().resumeMs).toBeLessThan(700);
    const time = game.getHud().timeMs;
    play(700);
    expect(game.getHud().resumeMs).toBe(0);
    expect(peek.sim.tick).toBeGreaterThan(tick);
    expect(peek.sim.hooked).toBe(false); // the pause let go of the rope
    expect(game.getHud().timeMs - time).toBeLessThan(150);
    expectSameAsLog(peek);
  });

  it("goes on at the first press, which takes over on the tick that drops the old rope", () => {
    const { game, input, peek, tick } = pausedMidSwing();
    play(300);
    input.press(auto);
    play(50);
    expect(game.getHud().resumeMs).toBe(0);
    expect(peek.events.slice(-2).map((e) => [e.tick, e.code])).toEqual([
      [tick, INPUT_RELEASE],
      [tick, INPUT_PRESS_AUTO],
    ]);
    play(1500);
    expectSameAsLog(peek);
  });

  it("takes respawn, restart and another pause while it waits", () => {
    const onPauseRequest = vi.fn();
    const { game, input, peek, tick } = pausedMidSwing({ onPauseRequest });
    input.h.pause();
    expect(onPauseRequest).toHaveBeenCalledTimes(1);
    game.setPaused(true);
    play(3000);
    expect(peek.sim.tick).toBe(tick);
    expect(game.getHud().resumeMs).toBe(0);
    game.setPaused(false);
    input.h.respawn();
    play(200);
    expect(peek.sim.tick).toBeGreaterThan(tick);
    expect(peek.sim.falls).toBe(1);
    expectSameAsLog(peek);

    game.setPaused(true);
    game.setPaused(false);
    input.h.restart();
    expect(game.phase).toBe("ready");
    play(100);
    expect(game.getHud().resumeMs).toBe(0);
    input.press(auto);
    play(100);
    expect(peek.sim.tick).toBeGreaterThan(8);
    expectSameAsLog(peek);
  });

  it("does not wait on the start roof", () => {
    const { game, input } = make();
    game.setPaused(true);
    game.setPaused(false);
    play(50);
    expect(game.getHud().resumeMs).toBe(0);
    expect(sounds).toEqual([]);
    input.press(auto);
    expect(game.phase).toBe("running");
  });

  it("is asked for when the window or the graphics are lost, but only during a run", () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const onPauseRequest = vi.fn();
      const { game, input } = make({ onPauseRequest });
      const lose = () => {
        listeners.get("blur")!();
        picture().opts.onContextLost!();
        vi.runAllTimers();
      };
      lose();
      expect(onPauseRequest).not.toHaveBeenCalled();
      input.press(auto);
      play(100);
      lose();
      expect(onPauseRequest).toHaveBeenCalledTimes(2);
      game.setPaused(true);
      lose();
      expect(onPauseRequest).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the camera on the start roof when the menu opens before the first press", () => {
    const { game } = make();
    play(100);
    const x = picture().frame!.camera.x;
    game.setPaused(true);
    game.setInputEnabled(false);
    play(3000);
    expect(picture().frame!.camera.x).toBeCloseTo(x, 0);
    // The title does pan.
    game.setPaused(false);
    play(3000);
    expect(picture().frame!.camera.x).toBeGreaterThan(x + 200);
  });
});

describe("a tap", () => {
  it("becomes auto-aim on a touch screen when it would catch nothing, never with the mouse", () => {
    const code = (device: string) => {
      const { input, peek } = make();
      input.lastDevice = device;
      input.press({ kind: "screen", sx: 20, sy: 700 });
      play(50);
      return peek.events[0].code;
    };
    expect(code("touch")).toBe(INPUT_PRESS_AUTO);
    expect(code("mouse")).not.toBe(INPUT_PRESS_AUTO);
  });
});

/** Play a bot's run through the real input path at 120 frames per second. */
function playRun(input: { h: InputHandlers }, game: Game, events: Parameters<typeof encodeInputs>[0]): void {
  const peek = game as unknown as { sim: SimState };
  let i = 0;
  while (game.phase !== "finished") {
    for (; i < events.length && events[i].tick <= peek.sim.tick; i++) {
      if (events[i].code === INPUT_RELEASE) input.h.release();
      else if (events[i].code === INPUT_PRESS_AUTO) input.h.press(auto);
      else input.h.respawn();
    }
    now += 1000 / 120;
    raf!(now);
  }
}

describe("checkpoint and finish deltas", () => {
  const fast = planBot(level, { interval: 45 });
  const ghost = (over: Partial<GhostSpec>): GhostSpec => ({
    id: "g",
    name: "Gold",
    color: "#fff",
    kind: "pace",
    timeMs: fast.finishMs,
    inputs: encodeInputs(fast.events),
    ...over,
  });
  const splitsOf = (events: typeof novice.events): number[] => {
    const s = createSim(level);
    const feeder = new InputFeeder(events);
    while (!s.finished) step(level, s, feeder.at(s.tick));
    return s.splits;
  };

  it("compare with the target, and the result still with the player's own best", () => {
    fake.best = { timeMs: novice.finishMs + 5000, inputs: "", splits: splitsOf(novice.events), version: SIM_VERSION };
    let result: FinishResult | null = null;
    const onCheckpoint = vi.fn();
    const { game, input } = make({ onCheckpoint, onFinish: (r) => (result = r) });
    game.setGhosts([ghost({ id: "x", name: "Other" }), ghost({ target: true })]);
    playRun(input, game, novice.events);
    play(20);
    expect(onCheckpoint).toHaveBeenCalledTimes(3);
    expect(game.getHud().splitLabel).toBe("Gold");
    expect(game.getHud().splitDelta).toBe(novice.finishMs - fast.finishMs);
    expect(result!.prevBestMs).toBe(novice.finishMs + 5000);
    expect(result!.isPb).toBe(true);
    expect(result!.timeMs).toBe(novice.finishMs);
  });

  it("compare with a run that another tab saved while this one waited at the start", () => {
    const best = (timeMs: number, splits: number[]) => ({ timeMs, inputs: "", splits, version: SIM_VERSION });
    const mine = splitsOf(novice.events);
    fake.best = best(novice.finishMs + 5000, mine.map((t) => t + 600));
    const deltas: (number | null)[] = [];
    const { game, input } = make({ onCheckpoint: (_i, _ms, delta) => deltas.push(delta) });
    fake.best = best(novice.finishMs - 1000, mine.map((t) => t - 120));
    playRun(input, game, novice.events);
    expect(deltas).toEqual([1000, 1000, 1000]);
  });

  it("know a faster run that another tab saved during this one", () => {
    const run = (stored: number, during: number): FinishResult => {
      const best = (timeMs: number) => ({ timeMs, inputs: "", splits: splitsOf(novice.events), version: SIM_VERSION });
      fake.best = best(stored);
      let result: FinishResult | null = null;
      const { game, input } = make({ onFinish: (r) => (result = r), onCheckpoint: () => (fake.best = best(during)) });
      playRun(input, game, novice.events);
      return result!;
    };
    expect(run(novice.finishMs + 5000, novice.finishMs - 1000)).toMatchObject({ isPb: false, prevBestMs: novice.finishMs - 1000 });
    // A best that got slower (the storage was cleared) does not turn a slower run into a new best.
    expect(run(novice.finishMs - 1000, novice.finishMs + 5000)).toMatchObject({ isPb: false, prevBestMs: novice.finishMs - 1000 });
  });

  it("show the split against the target at a gate, and against the best without one", () => {
    const mine = splitsOf(novice.events);
    fake.best = { timeMs: novice.finishMs + 1000, inputs: "", splits: mine.map((t) => t + 120), version: SIM_VERSION };
    for (const target of [true, false]) {
      const shown: [number | null, string | null][] = [];
      const toBest: (number | null)[] = [];
      const g = make({
        onCheckpoint: (_i, _ms, delta) => {
          toBest.push(delta);
          shown.push([(g.game as unknown as { splitDelta: number }).splitDelta, (g.game as unknown as { splitLabel: string }).splitLabel]);
        },
      });
      g.game.setGhosts([ghost({ target })]);
      playRun(g.input, g.game, novice.events);
      expect(toBest).toEqual([-1000, -1000, -1000]);
      const theirs = splitsOf(fast.events);
      expect(shown).toEqual(mine.map((t, i) => (target ? [Math.round(((t - theirs[i]) * 1000) / 120), "Gold"] : [-1000, null])));
      play(20);
      expect(g.game.getHud().splitDelta).toBe(target ? novice.finishMs - fast.finishMs : -1000);
      g.game.restart();
      play(20);
      expect(g.game.getHud().splitLabel).toBeNull();
      expect(g.game.getHud().splitDelta).toBeNull();
    }
  });
});

describe("demo", () => {
  const inputs = encodeInputs(novice.events);

  it("shows the run on the title without a trace in the HUD, the sounds or the next run", () => {
    const { game, input, peek } = make();
    play(50);
    const still = picture().frame!.camera;
    game.setInputEnabled(false);
    game.setDemo(inputs, { loop: true, offsetX: -0.2 });
    play(5000);
    const f = picture().frame!;
    expect(f.player.x).toBeGreaterThan(level.start.x + 500);
    // The hero stays in the picture, right of the middle.
    const sx = (f.player.x - f.camera.x) * f.camera.zoom + 640;
    expect(sx).toBeGreaterThan(300);
    expect(sx).toBeLessThan(1000);
    expect(f.aim).toBeNull();
    expect(f.phase).toBe("loading");
    expect(picture().fx).toContain("attach");
    expect(sounds).toEqual([]);
    expect(game.getHud()).toMatchObject({ phase: "ready", timeMs: 0, speed: 0, progress: 0 });
    expect(peek.sim.tick).toBe(0);

    game.setPaused(true);
    const held = picture().frame!.player.x;
    play(500);
    expect(picture().frame!.player.x).toBe(held);
    game.setPaused(false);

    game.setInputEnabled(true);
    play(20);
    expect(picture().frame!.player.x).toBe(level.start.x);
    expect(picture().frame!.camera).toMatchObject({ x: still.x, y: still.y, zoom: still.zoom });
    input.press(auto);
    play(500);
    expectSameAsLog(peek);
  });

  it("can be watched: with sound and time, and it says when it is over", () => {
    const onDemoEnd = vi.fn();
    const onFx = vi.fn();
    const { game } = make({ onDemoEnd, onFx });
    game.setInputEnabled(false);
    game.setDemo(inputs, { sound: true });
    play(3000);
    expect(sounds).toContain("attach");
    expect(game.getHud().timeMs).toBeGreaterThan(2900);
    expect(game.getHud().speed).toBeGreaterThan(0);
    play(novice.finishMs - 3000 + 500);
    expect(game.getHud().timeMs).toBe(novice.finishMs);
    expect(game.getHud().progress).toBe(1);
    expect(picture().frame!.phase).toBe("finished");
    expect(onDemoEnd).not.toHaveBeenCalled();
    play(1200);
    expect(onDemoEnd).toHaveBeenCalledTimes(1);
    play(200);
    expect(onDemoEnd).toHaveBeenCalledTimes(1);
    expect(game.getHud().timeMs).toBe(0);
    expect(onFx).not.toHaveBeenCalled();
    expect(picture().frame!.player.x).toBe(level.start.x);
  });

  it("is gone after a restart, a load or null", () => {
    const { game } = make();
    game.setInputEnabled(false);
    for (const end of [() => game.restart(), () => game.load(level), () => game.setDemo(null)]) {
      game.setDemo(inputs);
      play(2000);
      expect(picture().frame!.player.x).toBeGreaterThan(level.start.x);
      end();
      play(20);
      expect(picture().frame!.player.x).toBe(level.start.x);
    }
  });
});

describe("coaching", () => {
  it("is in the HUD only while it is on and a run is going", () => {
    const { game, input } = make();
    game.setCoaching(true);
    play(50);
    expect(game.getHud().coach).toBeNull();
    input.press(auto);
    play(200);
    expect(game.getHud().coach).not.toBeNull();
    game.setCoaching(false);
    play(20);
    expect(game.getHud().coach).toBeNull();
  });
});

describe("picture", () => {
  it("is resized in the frame that draws it, not in between", () => {
    make();
    play(20);
    const calls = picture().calls;
    calls.length = 0;
    resizeHost();
    resizeHost();
    expect(calls).toEqual([]);
    play(16);
    expect(calls).toEqual(["resize"]);
    play(50);
    expect(calls).toEqual(["resize"]);
  });

  const start = (detail: Detail | null, settings: Partial<Settings> = {}) => {
    fake.detail = detail;
    const { game } = make({}, settings);
    const r = picture();
    return { game, kind: r.kind, flat: r.opts.flat, quality: r.calls.find((c) => c === "high" || c === "low") };
  };

  it("starts from what the last visit found out, unless the player chose a quality", () => {
    expect(start(null)).toMatchObject({ kind: "webgl", flat: false, quality: "high" });
    expect(start("low")).toMatchObject({ kind: "webgl", flat: false, quality: "low" });
    expect(start("flat")).toMatchObject({ kind: "webgl", flat: true, quality: "low" });
    expect(start("canvas")).toMatchObject({ kind: "canvas2d", quality: "low" });
    expect(start("canvas", { qualityChosen: true })).toMatchObject({ kind: "webgl", flat: false, quality: "high" });
  });

  it("downloads no 3D city when the visitor saves data", () => {
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    expect(start(null)).toMatchObject({ kind: "webgl", flat: true, quality: "high" });
    expect(fake.detail).toBeNull();
    expect(start(null, { qualityChosen: true })).toMatchObject({ flat: false });
  });

  it("gets the 3D city back when the player chooses a quality", () => {
    for (const quality of ["high", "low"] as const) {
      const chosen = { ...DEFAULT_SETTINGS, quality, qualityChosen: true };
      // WebGL is still there: the renderer brings the 3D city back when it is told the quality once more.
      const { game } = start("flat");
      const flat = picture();
      flat.calls.length = 0;
      game.setSettings(chosen);
      expect(picture()).toBe(flat);
      expect(flat.calls[0]).toBe(quality);
      expect(fake.detail).toBeNull();
      // It is not: a new renderer.
      start("canvas").game.setSettings(chosen);
      expect(picture()).toMatchObject({ kind: "webgl", opts: { flat: false } });
      expect(picture().calls).toContain(quality);
      expect(fake.detail).toBeNull();
    }
  });

  it("gets it back for a visitor who saves data, but not because of another setting", () => {
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    const { game } = start(null);
    picture().calls.length = 0;
    game.setSettings({ ...DEFAULT_SETTINGS, volume: 0.1 });
    expect(picture().calls).toEqual([]);
    game.setSettings({ ...DEFAULT_SETTINGS, qualityChosen: true });
    expect(picture().calls[0]).toBe("high");
  });

  it("gives up the 3D city last: a quality set after that would ask for it again", () => {
    const { input } = make();
    input.press(auto);
    let guard = 0;
    while (!picture().calls.includes("simplify") && guard++ < 400) play(200, 200);
    const calls = picture().calls.filter((c) => c === "high" || c === "low" || c === "simplify");
    expect(calls).toEqual(["high", "low", "simplify"]);
  });

  it("goes down to the Canvas 2D city on a hopeless device, and remembers what held", () => {
    const { input } = make();
    input.press(auto);
    // A steady 5 frames per second in WebGL; the Canvas 2D renderer is fast.
    let guard = 0;
    while (picture().kind === "webgl" && guard++ < 400) play(200, 200);
    expect(picture().kind).toBe("canvas2d");
    expect(guard / 5).toBeLessThan(40);
    expect(fake.detail).not.toBe("canvas");
    play(8000);
    expect(fake.detail).toBe("canvas");
  });

  it("stays on Canvas 2D without looking for less when WebGL is gone", () => {
    const { input } = make({}, { compatRenderer: true });
    input.press(auto);
    for (let i = 0; i < 600; i++) play(200, 200);
    expect(fake.renderers).toHaveLength(1);
    expect(picture().calls.filter((c) => c === "low")).toHaveLength(1);
    expect(fake.detail).toBe("low");
  });
});
