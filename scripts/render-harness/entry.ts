/**
 * Browser entry for the renderer harness (bundled by run.mjs with esbuild).
 *
 * Builds a day's level, lets `planBot` play it, then re-steps the recorded
 * inputs with fx enabled to drive the real Renderer: the game's follow camera
 * (`CameraRig`), a ghost built from a second bot run via
 * `simulateRun(..., { trajectory: true })`, and a manual aim reticle. Exposes
 * `window.harness` for Playwright.
 *
 * `bench`, `profile` and `pace` hand the renderer the same DPR the game does
 * (device DPR capped at 1 on 'low', 2 on 'high'; see Game.resize).
 */
import { HOOK_RANGE, STREET_Y, TICK_RATE } from "@/game/constants";
import { planBot, playBot } from "@/game/bot";
import { getLevel } from "@/game/generator";
import type { Level } from "@/game/level";
import { InputFeeder, type Trajectory, simulateRun } from "@/game/replay";
import { type InputEvent, type SimState, createSim, raycast, step } from "@/game/sim";
import { CameraRig } from "@/client/camera";
import { Canvas2DRenderer as Renderer } from "@/client/render";
import { ResolutionGovernor } from "@/client/render/governor";
import type { AimView, GhostView, PlayerView, Quality, RenderFrame } from "@/client/types";

interface SetupInfo {
  day: string;
  name: string;
  palette: string;
  weather: string;
  ticks: number;
  finishMs: number;
  marks: Record<string, number>;
}

interface BenchResult {
  quality: Quality;
  frames: number;
  /** Mean time spent inside render() (CPU, command recording). */
  renderMs: number;
  /** Mean time including a 1px readback that forces the canvas to rasterize. */
  frameMs: number;
  p95Ms: number;
}

interface PaceResult {
  quality: Quality;
  frames: number;
  /** requestAnimationFrame deltas (ms): real frame pacing, including raster and compositing. */
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  /** Frames that took longer than 1.5 / 2 vsync intervals. */
  over25: number;
  over34: number;
  /** Mean / p95 time inside render() (command recording only). */
  renderMs: number;
  renderP95Ms: number;
  /** With the governor: final render scale, its changes ("<s>s:<scale>") and the stats above cover the second half only. */
  scale: number;
  scaleChanges: string[];
}

const STEPS_PER_FRAME = 2; // 120 Hz sim, 60 fps rendering
const MAX_STEPS = 30;

/** DPR the game hands the renderer (Game.resize). */
function gameDpr(deviceDpr: number, q: Quality): number {
  return Math.min(deviceDpr, q === "low" ? 1 : 2);
}

function percentile(sorted: number[], p: number): number {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0;
}

/** Renderer layers (private fields) and the per-frame methods `profile` times. */
const PROFILED: [string, string[]][] = [
  ["backdrop", ["draw"]],
  ["weather", ["drawBack", "drawFront"]],
  ["structures", ["drawBack", "draw"]],
  ["props", ["drawBack", "draw", "drawLabels"]],
  ["buildings", ["draw"]],
  ["street", ["draw"]],
  ["actors", ["draw", "drawLabels"]],
  ["particles", ["draw"]],
  ["post", ["draw"]],
];

class Session {
  readonly level: Level;
  readonly renderer: Renderer;
  readonly events: InputEvent[];
  readonly ticks: number;
  readonly finishMs: number;
  private readonly ghostTraj: Trajectory;
  private readonly pbTraj: Trajectory;
  private sim!: SimState;
  private feeder!: InputFeeder;
  private ringsUsed!: Uint8Array;
  private t = 0;
  private readonly rig = new CameraRig();
  private ghosts: GhostView[] = [
    { id: "leader", name: "NEON_RAVEN", color: "#ffd84d", x: 0, y: 0, hx: NaN, hy: NaN, alpha: 1 },
    { id: "pb", name: "내 기록", color: "#7dfcff", x: 0, y: 0, hx: NaN, hy: NaN, alpha: 1 },
  ];

  constructor(
    day: string,
    readonly canvas: HTMLCanvasElement,
    private cssW: number,
    private cssH: number,
    private readonly dpr: number,
  ) {
    this.level = getLevel(day);
    const bot = planBot(this.level);
    this.events = bot.events;
    this.ticks = bot.ticks;
    this.finishMs = bot.finishMs;
    const rival = playBot(this.level, { releaseLead: 0.42 });
    this.ghostTraj = simulateRun(this.level, rival.events, { trajectory: true }).trajectory as Trajectory;
    this.pbTraj = simulateRun(this.level, this.events, { trajectory: true }).trajectory as Trajectory;
    this.renderer = new Renderer(canvas);
    this.renderer.setLevel(this.level);
    this.renderer.resize(cssW, cssH, dpr);
    this.rig.resize(cssW, cssH);
    this.restart();
  }

  restart(): void {
    this.sim = createSim(this.level, true);
    this.feeder = new InputFeeder(this.events);
    this.ringsUsed = this.sim.ringsUsed;
    this.t = 1000;
    this.rig.snap(this.sim.x, this.sim.y);
  }

  get tick(): number {
    return this.sim.tick;
  }

  /** Same quality + DPR handling as Game.setSettings / Game.resize. */
  setQuality(q: Quality): void {
    this.renderer.setQuality(q);
    this.renderer.resize(this.cssW, this.cssH, gameDpr(this.dpr, q));
  }

  /** Advance one rendered frame (2 sim ticks), feeding fx to the renderer. */
  advance(): void {
    this.stepTicks(STEPS_PER_FRAME, STEPS_PER_FRAME / TICK_RATE);
  }

  /** Advance `ticks` sim steps over `dt` seconds of display time. */
  private stepTicks(ticks: number, dt: number): void {
    const s = this.sim;
    for (let k = 0; k < ticks; k++) {
      if (s.finished || s.timedOut) break;
      step(this.level, s, this.feeder.at(s.tick));
      const fx = s.fx;
      if (fx) {
        for (const ev of fx) {
          this.renderer.fx(ev);
          // Same shake amounts as Game.shakeFor.
          if (ev.type === "fall") this.rig.addShake(9);
          else if (ev.type === "bump") this.rig.addShake(3 + ev.power * 10);
          else if (ev.type === "land") this.rig.addShake(2 + ev.power * 8);
          else if (ev.type === "ring") this.rig.addShake(2.5);
        }
        fx.length = 0;
      }
    }
    this.t += dt;
    this.rig.follow(s.x, s.y, s.vx, s.vy, dt);
  }

  frame(): RenderFrame {
    const s = this.sim;
    const speed = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
    const player: PlayerView = {
      x: s.x,
      y: s.y,
      vx: s.vx,
      vy: s.vy,
      speed,
      grounded: s.grounded,
      hooked: s.hooked,
      hookX: s.hookX,
      hookY: s.hookY,
      ledge: s.ledge >= 0,
      respawning: s.respawnTimer > 0,
      finished: s.finished,
    };
    this.placeGhost(this.ghosts[0], this.ghostTraj, s.tick);
    this.placeGhost(this.ghosts[1], this.pbTraj, Math.max(0, s.tick - 70));
    return {
      t: this.t,
      dt: STEPS_PER_FRAME / TICK_RATE,
      camera: this.rig.cam,
      level: this.level,
      player,
      aim: this.aim(s),
      ghosts: this.ghosts,
      ringsUsed: this.ringsUsed,
      checkpoint: s.checkpoint,
      phase: s.finished ? "finished" : s.tick === 0 ? "ready" : "running",
    };
  }

  private placeGhost(gv: GhostView, tr: Trajectory, tick: number): void {
    const i = Math.min(tick, tr.ticks) * 4;
    gv.x = tr.data[i];
    gv.y = tr.data[i + 1];
    gv.hx = tr.data[i + 2];
    gv.hy = tr.data[i + 3];
    gv.alpha = tick > tr.ticks ? Math.max(0, 1 - (tick - tr.ticks) / 60) : 1;
  }

  /** Mouse aimed at the next drone ahead, like a player lining up the next swing. */
  private aim(s: SimState): AimView | null {
    if (s.finished) return null;
    let tx = s.x + 380;
    let ty = s.y - 330;
    for (const a of this.level.anchors) {
      if (a.x < s.x + 140) continue;
      if (a.x > s.x + HOOK_RANGE * 1.2) break;
      tx = a.x + 8;
      ty = a.y + 6;
      break;
    }
    const dx = tx - s.x;
    const dy = ty - s.y;
    const l = Math.sqrt(dx * dx + dy * dy) || 1;
    const hit = raycast(this.level, s.x, s.y, dx / l, dy / l, HOOK_RANGE);
    return { x: tx, y: ty, hit: !!hit, hx: hit ? hit.x : 0, hy: hit ? hit.y : 0, auto: false };
  }

  render(): void {
    this.renderer.render(this.frame());
  }

  /** Play to `tick`, rendering the last `warm` frames so trails/particles are live. */
  seek(tick: number, warm = 90): void {
    if (tick < this.sim.tick) this.restart();
    const startRender = tick - warm * STEPS_PER_FRAME;
    // After the finish the sim stops; keep counting frames so fx play out.
    let at = this.sim.tick;
    while (at < tick) {
      this.advance();
      at = this.sim.finished ? at + STEPS_PER_FRAME : this.sim.tick;
      if (at >= startRender) this.render();
    }
    this.render();
  }

  /** Bots never hold a ledge zip; show one toward the nearest roof edge ahead. */
  zip(): void {
    const s = this.sim;
    let best: { x: number; y: number } | null = null;
    for (const b of this.level.solids) {
      if ((b.kind !== "building" && b.kind !== "tower") || b.x + b.w < s.x + 60) continue;
      const hx = Math.max(b.x, Math.min(b.x + b.w, s.x + 220));
      const d = Math.hypot(hx - s.x, b.y - s.y);
      if (d < HOOK_RANGE && d > 120) {
        best = { x: hx, y: b.y };
        break;
      }
    }
    if (!best) return;
    const f = this.frame();
    f.t += 0.25;
    f.player.hooked = true;
    f.player.ledge = true;
    f.player.hookX = best.x;
    f.player.hookY = best.y;
    this.renderer.render(f);
  }

  /** Fake a fall splash under the player (bots rarely fall) and render a few frames. */
  splash(): void {
    const s = this.sim;
    this.renderer.fx({ type: "fall", x: s.x, y: STREET_Y, x2: 0, y2: 0, power: 0.8, index: -1 });
    this.rig.addShake(14);
    for (let i = 0; i < 5; i++) {
      this.advance();
      this.render();
    }
  }

  bench(frames: number, quality: Quality): BenchResult {
    this.setQuality(quality);
    const g = this.canvas.getContext("2d") as CanvasRenderingContext2D;
    const samples: number[] = [];
    let renderSum = 0;
    for (let i = 0; i < 20; i++) {
      this.advance();
      this.render();
    }
    for (let i = 0; i < frames; i++) {
      if (this.sim.finished) this.restart();
      this.advance();
      const f = this.frame();
      const t0 = performance.now();
      this.renderer.render(f);
      const t1 = performance.now();
      g.getImageData(0, 0, 1, 1);
      const t2 = performance.now();
      renderSum += t1 - t0;
      samples.push(t2 - t0);
    }
    samples.sort((a, b) => a - b);
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    return { quality, frames, renderMs: renderSum / frames, frameMs: mean, p95Ms: samples[Math.floor(samples.length * 0.95)] };
  }

  /**
   * Per-layer raster cost: every layer call is bracketed by a 1px readback so
   * its draw commands are rasterized on their own. The readbacks add overhead,
   * so compare layers against each other rather than against `bench`.
   */
  profile(frames: number, quality: Quality): Record<string, number> {
    this.setQuality(quality);
    const g = this.canvas.getContext("2d") as CanvasRenderingContext2D;
    const totals: Record<string, number> = {};
    const restore: (() => void)[] = [];
    const layers = this.renderer as unknown as Record<string, Record<string, unknown>>;
    for (const [layer, methods] of PROFILED) {
      const obj = layers[layer];
      for (const m of methods) {
        const fn = obj[m] as (...args: unknown[]) => unknown;
        const key = `${layer}.${m}`;
        totals[key] = 0;
        obj[m] = (...args: unknown[]) => {
          g.getImageData(0, 0, 1, 1);
          const t0 = performance.now();
          const r = fn.apply(obj, args);
          g.getImageData(0, 0, 1, 1);
          totals[key] += performance.now() - t0;
          return r;
        };
        restore.push(() => {
          obj[m] = fn;
        });
      }
    }
    try {
      for (let i = 0; i < frames; i++) {
        if (this.sim.finished) this.restart();
        this.advance();
        this.render();
      }
    } finally {
      for (const r of restore) r();
    }
    for (const k of Object.keys(totals)) totals[k] /= frames;
    return totals;
  }

  /**
   * Real-time play for `seconds`: requestAnimationFrame drives the sim with the
   * game's fixed-step accumulator, so the measured rAF deltas include raster,
   * compositing and anything else the browser does per frame.
   */
  pace(seconds: number, quality: Quality, governed = false): Promise<PaceResult> {
    this.setQuality(quality);
    this.renderer.setResolutionScale(1);
    const gov = governed ? new ResolutionGovernor() : null;
    const changes: string[] = [];
    const deltas: number[] = [];
    const renders: number[] = [];
    const tickDt = 1 / TICK_RATE;
    let acc = 0;
    let last = 0;
    let start = 0;
    return new Promise((resolve) => {
      const frame = (now: number) => {
        if (!last) {
          last = start = now;
          requestAnimationFrame(frame);
          return;
        }
        const ms = now - last;
        // Governed runs judge the second half, once the governor has settled.
        if (!gov || now - start >= seconds * 500) deltas.push(ms);
        last = now;
        if (gov && gov.update(ms, true)) {
          this.renderer.setResolutionScale(gov.scale);
          changes.push(`${((now - start) / 1000).toFixed(1)}s:${gov.scale}`);
        }
        const dt = Math.min(0.1, ms / 1000);
        acc += dt;
        let n = 0;
        while (acc >= tickDt && n < MAX_STEPS) {
          acc -= tickDt;
          n++;
        }
        if (n === MAX_STEPS) acc = 0;
        if (this.sim.finished || this.sim.timedOut) this.restart();
        this.stepTicks(n, dt);
        const f = this.frame();
        f.dt = dt;
        const t0 = performance.now();
        this.renderer.render(f);
        if (!gov || now - start >= seconds * 500) renders.push(performance.now() - t0);
        if (now - start < seconds * 1000) {
          requestAnimationFrame(frame);
          return;
        }
        const sorted = [...deltas].sort((a, b) => a - b);
        const rs = [...renders].sort((a, b) => a - b);
        resolve({
          quality,
          frames: deltas.length,
          avgMs: deltas.reduce((a, b) => a + b, 0) / deltas.length,
          p50Ms: percentile(sorted, 0.5),
          p95Ms: percentile(sorted, 0.95),
          p99Ms: percentile(sorted, 0.99),
          maxMs: sorted[sorted.length - 1],
          over25: deltas.filter((d) => d > 25).length,
          over34: deltas.filter((d) => d > 34).length,
          renderMs: renders.reduce((a, b) => a + b, 0) / renders.length,
          renderP95Ms: percentile(rs, 0.95),
          scale: this.renderer.resolutionScale,
          scaleChanges: changes,
        });
        this.renderer.setResolutionScale(1);
      };
      requestAnimationFrame(frame);
    });
  }

  /** Ticks of notable moments, found by a silent pre-pass. */
  marks(): Record<string, number> {
    const s = createSim(this.level, true);
    const feeder = new InputFeeder(this.events);
    const out: Record<string, number> = {};
    let lowY = 0;
    while (!s.finished && !s.timedOut) {
      step(this.level, s, feeder.at(s.tick));
      if (s.fx) {
        for (const ev of s.fx) {
          const key = ev.type === "checkpoint" ? `checkpoint${ev.index + 1}` : ev.type;
          if ((key === "ring" || key.startsWith("checkpoint") || key === "finish") && !(key in out)) out[key] = s.tick + 6;
        }
        s.fx.length = 0;
      }
      if (!("fast" in out) && s.tick > 400 && s.vx * s.vx + s.vy * s.vy > 1700 * 1700) out.fast = s.tick;
      if (s.tick > 240 && s.respawnTimer === 0 && s.y > lowY) {
        lowY = s.y;
        out.low = s.tick;
      }
    }
    return out;
  }
}

let session: Session | null = null;

const harness = {
  setup(day: string, cssW: number, cssH: number, dpr: number, quality: Quality): SetupInfo {
    session?.renderer.destroy();
    const canvas = document.getElementById("c") as HTMLCanvasElement;
    session = new Session(day, canvas, cssW, cssH, dpr);
    session.setQuality(quality);
    const lv = session.level;
    return {
      day,
      name: lv.name,
      palette: lv.palette.id,
      weather: lv.weather,
      ticks: session.ticks,
      finishMs: session.finishMs,
      marks: session.marks(),
    };
  },
  seek(tick: number): number {
    if (!session) throw new Error("setup() first");
    session.seek(tick);
    return session.tick;
  },
  splash(): void {
    session?.splash();
  },
  zip(): void {
    session?.zip();
  },
  setQuality(q: Quality): void {
    session?.setQuality(q);
    session?.render();
  },
  bench(frames: number, quality: Quality): BenchResult {
    if (!session) throw new Error("setup() first");
    return session.bench(frames, quality);
  },
  profile(frames: number, quality: Quality): Record<string, number> {
    if (!session) throw new Error("setup() first");
    return session.profile(frames, quality);
  },
  pace(seconds: number, quality: Quality, governed = false): Promise<PaceResult> {
    if (!session) throw new Error("setup() first");
    return session.pace(seconds, quality, governed);
  },
  /** Turn renderer layer calls (`"post.draw,buildings.draw"`) into no-ops. */
  skip(list: string): void {
    if (!session) throw new Error("setup() first");
    const layers = session.renderer as unknown as Record<string, Record<string, unknown>>;
    for (const key of list.split(",")) {
      const [layer, method] = key.split(".");
      const obj = layers[layer];
      if (!obj || typeof obj[method] !== "function") throw new Error(`unknown layer call ${key}`);
      obj[method] = () => {};
    }
  },
};

(window as unknown as { harness: typeof harness }).harness = harness;
