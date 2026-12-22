import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioEngine } from "@/client/audio";
import { DEFAULT_SETTINGS } from "@/client/types";

/** Applies set / target / cancel the way the spec does, as far as these tests ask for values. */
class FakeParam {
  value = 0;
  events: { at: number; to: number; jump: boolean }[] = [];
  setValueAtTime(to: number, at: number): void {
    this.events.push({ at, to, jump: true });
  }
  setTargetAtTime(to: number, at: number): void {
    this.events.push({ at, to, jump: false });
  }
  linearRampToValueAtTime(): void {}
  exponentialRampToValueAtTime(): void {}
  cancelScheduledValues(from: number): void {
    this.events = this.events.filter((e) => e.at < from);
  }
  /** Where the automation is heading after `t`. */
  target(t: number): number {
    return this.events.filter((e) => e.at <= t).at(-1)?.to ?? this.value;
  }
}

class FakeNode {
  readonly params = new Map<string, FakeParam>();
  onended: (() => void) | null = null;
  constructor(readonly ctx: FakeContext) {
    return new Proxy(this, {
      get: (node, name, self) => {
        if (name in node || typeof name !== "string") return Reflect.get(node, name, self) as unknown;
        if (!node.params.has(name)) node.params.set(name, new FakeParam());
        return node.params.get(name);
      },
    });
  }
  connect<T>(dest: T): T {
    return dest;
  }
  disconnect(): void {}
  start(at?: number): void {
    if (at !== undefined) this.ctx.starts.push({ at, now: this.ctx.currentTime });
  }
  stop(): void {}
}

/** An AudioContext whose clock and state the test moves by hand. */
class FakeContext extends EventTarget {
  static last: FakeContext;
  /** Resumes at once, the way a browser does inside a real gesture. */
  static gesture = true;
  state = "suspended";
  currentTime = 0;
  sampleRate = 100;
  destination = {};
  resumes = 0;
  gains: FakeNode[] = [];
  /** Every voice started: for when, and when that was asked. */
  starts: { at: number; now: number }[] = [];
  constructor() {
    super();
    FakeContext.last = this;
  }
  private node = (): FakeNode => new FakeNode(this);
  createDynamicsCompressor = this.node;
  createBiquadFilter = this.node;
  createDelay = this.node;
  createOscillator = this.node;
  createConstantSource = this.node;
  createBufferSource = this.node;
  createGain = (): FakeNode => {
    this.gains.push(this.node());
    return this.gains.at(-1)!;
  };
  createBuffer = (_c: number, n: number): { getChannelData(): Float32Array } => ({ getChannelData: () => new Float32Array(n) });
  become(state: string): void {
    if (this.state === state) return;
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
  resume(): Promise<void> {
    this.resumes++;
    if (!FakeContext.gesture) return new Promise(() => undefined);
    return Promise.resolve().then(() => this.become("running"));
  }
  suspend(): Promise<void> {
    return Promise.resolve().then(() => this.become("suspended"));
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

let page: EventTarget & { hidden: boolean };
let audio: AudioEngine;

const show = (hidden: boolean): void => {
  page.hidden = hidden;
  page.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("window", { AudioContext: FakeContext });
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("document", page);
  FakeContext.gesture = true;
  audio = new AudioEngine();
  audio.setSettings({ ...DEFAULT_SETTINGS, volume: 1 });
});

afterEach(() => {
  audio.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("starting the audio", () => {
  it("plays the sound of the tap that starts the audio as soon as it can", async () => {
    // A finger going down is no gesture yet: the context stays suspended.
    FakeContext.gesture = false;
    void audio.unlock();
    const ctx = FakeContext.last;
    audio.ui("go");
    // Its end is one. Unlocking twice for one tap does no harm.
    FakeContext.gesture = true;
    void audio.unlock();
    void audio.unlock();
    audio.ui("go");
    audio.ui("hover");
    expect(ctx.starts).toEqual([]);
    await vi.advanceTimersByTimeAsync(50);
    expect(FakeContext.last).toBe(ctx);
    expect(ctx.state).toBe("running");
    const voices = ctx.starts.length;
    expect(voices).toBeGreaterThan(0);
    // Exactly what one "go" sounds like.
    ctx.currentTime = 1;
    ctx.starts = [];
    audio.ui("go");
    expect(ctx.starts.length).toBe(voices);
    const resumes = ctx.resumes;
    await audio.unlock();
    expect(ctx.resumes).toBe(resumes);
  });

  it("drops the sound when the audio takes too long to start", async () => {
    FakeContext.gesture = false;
    void audio.unlock();
    audio.ui("go");
    await vi.advanceTimersByTimeAsync(320);
    FakeContext.last.become("running");
    expect(FakeContext.last.starts).toEqual([]);
  });

  it("keeps quiet when no gesture has come yet", () => {
    audio.ui("click");
    audio.fx({ type: "fire", x: 0, y: 0, x2: 0, y2: 0, power: 1, index: -1 });
    expect(() => audio.update(500, true, "running")).not.toThrow();
  });
});

describe("page hidden and shown", () => {
  /** [master, wind, hum]: the gains that carry something while the player swings. */
  const layers = (): FakeParam[] => {
    // In the order buildGraph makes them: master, sfx, duck, music, wind, hum.
    const g = FakeContext.last.gains.map((n) => n.params.get("gain")!);
    return [g[0], g[4], g[5]];
  };

  it("comes back without the wind and the rope of the swing it was hidden in", async () => {
    await audio.unlock();
    const ctx = FakeContext.last;
    audio.update(1500, true, "running");
    expect(layers().every((p) => p.target(0) > 0)).toBe(true);
    ctx.currentTime = 5;
    show(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.state).toBe("suspended");
    expect(layers().map((p) => p.target(5))).toEqual([0, 0, 0]);
    show(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.state).toBe("running");
    // Paused: only the volume is back. Playing on brings the wind back too.
    audio.update(0, false, "ready");
    expect(layers().map((p) => p.target(5))).toEqual([1, 0, 0]);
    audio.update(1500, true, "running");
    expect(layers().every((p) => p.target(5) > 0)).toBe(true);
  });

  it("does the same when the phone took the audio away first", async () => {
    await audio.unlock();
    const ctx = FakeContext.last;
    audio.update(1500, true, "running");
    ctx.become("interrupted");
    show(true);
    expect(layers().map((p) => p.target(0))).toEqual([0, 0, 0]);
    show(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.state).toBe("running");
    expect(layers().map((p) => p.target(0))).toEqual([1, 0, 0]);
  });

  it("is not left silent by a tab switch before the audio ever ran", async () => {
    FakeContext.gesture = false;
    void audio.unlock();
    show(true);
    show(false);
    FakeContext.gesture = true;
    await audio.unlock();
    expect(FakeContext.last.state).toBe("running");
    expect(layers()[0].target(0)).toBe(1);
  });

  it("does not start in a page that was hidden while it was starting up", async () => {
    FakeContext.gesture = false;
    void audio.unlock();
    show(true);
    await vi.advanceTimersByTimeAsync(500);
    const ctx = FakeContext.last;
    expect(ctx.state).toBe("suspended");
    const before = ctx.resumes;
    await audio.unlock();
    expect(ctx.resumes).toBe(before);
    FakeContext.gesture = true;
    show(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.state).toBe("running");
  });
});

describe("music", () => {
  /** Runs the page for `ms`: timers fire at most every `stall` ms, the audio clock goes on. */
  async function play(ms: number, stall: number): Promise<{ at: number; now: number }[]> {
    const ctx = FakeContext.last;
    ctx.starts = [];
    for (let t = 0; t < ms; t += stall) {
      ctx.currentTime += stall / 1000;
      await vi.advanceTimersToNextTimerAsync();
    }
    return ctx.starts;
  }

  it("never starts a note late, even when the page stalls", async () => {
    await audio.unlock();
    audio.startMusic(12345);
    const smooth = (await play(10_000, 25)).length;
    for (const stall of [100, 250, 350]) {
      const notes = await play(10_000, stall);
      expect(notes.filter((n) => n.at < n.now)).toEqual([]);
      expect(notes.length).toBeGreaterThan(smooth * 0.6);
    }
    // A long freeze: the music goes on from here, without a burst of what was missed.
    const after = await play(3000, 3000);
    expect(after.every((n) => n.at >= n.now)).toBe(true);
    expect(after.length).toBeLessThan(smooth / 10);
  });

  it("asked for before the first gesture starts with it, once", async () => {
    audio.startMusic(1);
    await audio.unlock();
    const ctx = FakeContext.last;
    const gains = ctx.gains.length;
    expect(ctx.starts.length).toBeGreaterThan(0);
    audio.startMusic(1);
    expect(ctx.gains.length).toBe(gains);
    audio.stopMusic();
    expect(await play(1000, 25)).toEqual([]);
  });
});
