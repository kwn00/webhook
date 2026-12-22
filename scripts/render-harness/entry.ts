/**
 * Browser entry for the renderer harness (bundled by run.mjs with esbuild).
 *
 * Builds a day's level, lets `planBot` play it, then re-steps the recorded
 * inputs with fx enabled to drive a real renderer (WebGL2 or Canvas 2D): the
 * game's follow camera (`CameraRig`), two ghosts (a second bot run and a
 * delayed copy of the player, both rebuilt with
 * `simulateRun(..., { trajectory: true })`) and a manual aim reticle. Exposes
 * `window.harness` for Playwright.
 *
 * `bench`, `profile` and `pace` hand the renderer the same DPR the game does
 * (device DPR capped at 1 on 'low', 2 on 'high'; see Game.resize).
 */
import { HOOK_RANGE, RING_RADIUS, STREET_Y, TICK_RATE } from "@/game/constants";
import { planBot, playBot } from "@/game/bot";
import { getLevel } from "@/game/generator";
import type { Level } from "@/game/level";
import { InputFeeder, type Trajectory, simulateRun } from "@/game/replay";
import { type FxEvent, type InputEvent, type SimState, createSim, raycast, step } from "@/game/sim";
import { CameraRig } from "@/client/camera";
import { Canvas2DRenderer, type GameRenderer, GLRenderer } from "@/client/render";
import { nextStrike } from "@/client/render/gl/layers/sky";
import { ResolutionGovernor } from "@/client/render/governor";
import type { AimView, Camera, GhostView, PlayerView, Quality, RenderFrame } from "@/client/types";

/** How a session's renderer is set up (run.mjs flags). */
interface RendererConfig {
  kind: "gl" | "2d";
  /** WebGL: force the RGBA8 fallback path. */
  ldr: boolean;
  /** WebGL: check gl.getError() after every pass. */
  debug: boolean;
  /** WebGL: the 2D city only, no 3D assets. */
  flat: boolean;
  /** WebGL: draw only these layers (null = all). */
  layers: string[] | null;
  /** Camera zoom multiplier; anything but 1 centres the camera on the player (plus the offset). */
  zoom: number;
  atX: number;
  atY: number;
  /** WebGL: overrides for numeric PostParams fields (look tuning). */
  post: Record<string, number>;
  /** Frames rendered before a shot so trails, particles and animation are live (default 90). */
  warm?: number;
}

interface SetupInfo {
  day: string;
  name: string;
  palette: string;
  weather: string;
  ticks: number;
  finishMs: number;
  marks: Record<string, number>;
  renderer: string;
  /** WebGL: float (HDR) scene target in use; null for Canvas 2D. */
  hdr: boolean | null;
  gpu: string;
  pixels: string;
}

interface GLCounters {
  drawCalls: number;
  quads: number;
  instances: number;
  lights: number;
  textureMB: number;
  targetMB: number;
}

interface BenchResult {
  quality: Quality;
  frames: number;
  /** Mean / p95 time spent inside render() (JS: draw command recording or GL calls). */
  renderMs: number;
  renderP95Ms: number;
  /** Mean / p95 including a 1px readback that forces the frame to rasterize (a software GPU here: says nothing about real GPUs). */
  frameMs: number;
  p95Ms: number;
  /** WebGL: per-frame means of the renderer's counters and its GPU memory. */
  gl: GLCounters | null;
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

interface ContextLossResult {
  ok: boolean;
  detail: string;
}

interface RobustResult {
  ok: boolean;
  /** One line per check: "ok   <name>: <detail>" or "FAIL <name>: <detail>". */
  lines: string[];
}

/** Where the gameplay-relevant things are on screen (CSS px) in the frame last drawn: input for readability measurements. */
interface Probe {
  cssW: number;
  cssH: number;
  zoom: number;
  phase: string;
  player: { x: number; y: number; hooked: boolean; hookX: number; hookY: number; grounded: boolean };
  ghosts: { x: number; y: number }[];
  anchors: { x: number; y: number }[];
  rings: { x: number; y: number; r: number; used: boolean }[];
  checkpoints: { x: number }[];
  /** Collision rects that touch the screen. */
  solids: { kind: string; x: number; y: number; w: number; h: number }[];
  streetY: number;
  finishX: number;
}

const STEPS_PER_FRAME = 2; // 120 Hz sim, 60 fps rendering
const MAX_STEPS = 30;
const MB = 1024 * 1024;

/** DPR the game hands the renderer (Game.resize). */
function gameDpr(deviceDpr: number, q: Quality): number {
  return Math.min(deviceDpr, q === "low" ? 1.5 : 2);
}

function percentile(sorted: number[], p: number): number {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0;
}

function mean(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}

/** Canvas 2D renderer layers (private fields) and the per-frame methods `profile` times. */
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

/** Errors the page logged since the last `takeErrors()` (shader failures, GL errors in debug mode, renderer exceptions). */
const errors: string[] = [];
const consoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  errors.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
  consoleError(...args);
};

/** Mean of the centre pixels' luminance and a coarse checksum of a WebGL canvas (same task as the render: the buffer is still there). */
function fingerprint(canvas: HTMLCanvasElement): string {
  const probe = document.createElement("canvas");
  probe.width = 64;
  probe.height = 36;
  const g = probe.getContext("2d");
  if (!g) return "";
  g.drawImage(canvas, 0, 0, probe.width, probe.height);
  const d = g.getImageData(0, 0, probe.width, probe.height).data;
  let sum = 0;
  let hash = 0;
  for (let i = 0; i < d.length; i += 4) {
    sum += d[i] + d[i + 1] + d[i + 2];
    // Quantized so film grain and dither do not change the checksum.
    hash = (Math.imul(hash, 31) + (d[i] >> 5) + ((d[i + 1] >> 5) << 3) + ((d[i + 2] >> 5) << 6)) | 0;
  }
  return `${(sum / (d.length * 0.75)).toFixed(1)}:${hash >>> 0}`;
}

class Session {
  readonly level: Level;
  readonly renderer: GameRenderer;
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
  /** Camera handed to the renderer when `config.zoom` is not 1. */
  private readonly closeUp: Camera = { x: 0, y: 0, zoom: 1, shakeX: 0, shakeY: 0 };
  private ghosts: GhostView[] = [
    { id: "leader", name: "NEON_RAVEN", color: "#ffd84d", x: 0, y: 0, hx: NaN, hy: NaN, alpha: 1 },
    { id: "pb", name: "내 기록", color: "#7dfcff", x: 0, y: 0, hx: NaN, hy: NaN, alpha: 1 },
  ];
  /** Set when the WebGL renderer reported a context lost for good. */
  fatal = false;
  /** The run is shown as a demo on the title: the hero flies while the phase says "ready". */
  demo = false;
  /** The frame last handed to the renderer by a screenshot path (`probe`). */
  private last: RenderFrame | null = null;

  constructor(
    day: string,
    readonly canvas: HTMLCanvasElement,
    private cssW: number,
    private cssH: number,
    private readonly dpr: number,
    readonly config: RendererConfig,
  ) {
    this.level = getLevel(day);
    const bot = planBot(this.level);
    this.events = bot.events;
    this.ticks = bot.ticks;
    this.finishMs = bot.finishMs;
    const rival = playBot(this.level, { releaseLead: 0.42 });
    this.ghostTraj = simulateRun(this.level, rival.events, { trajectory: true }).trajectory as Trajectory;
    this.pbTraj = simulateRun(this.level, this.events, { trajectory: true }).trajectory as Trajectory;
    if (config.kind === "gl") {
      const gl = new GLRenderer(canvas, {
        forceLdr: config.ldr,
        debug: config.debug,
        flat: config.flat,
        noFade: true,
        onFatal: () => {
          this.fatal = true;
        },
      });
      gl.setLayerFilter(config.layers);
      this.renderer = gl;
    } else {
      this.renderer = new Canvas2DRenderer(canvas);
    }
    this.renderer.setLevel(this.level);
    this.applyPost();
    this.renderer.resize(cssW, cssH, dpr);
    this.rig.resize(cssW, cssH);
    this.restart();
  }

  get gl(): GLRenderer | null {
    return this.renderer instanceof GLRenderer ? this.renderer : null;
  }

  /** Apply `config.post` to the renderer's PostParams (again after a level change, which re-runs the grade). */
  private applyPost(): void {
    const params = this.gl?.postParams as unknown as Record<string, unknown> | null | undefined;
    if (!params) return;
    for (const [key, value] of Object.entries(this.config.post)) {
      if (typeof params[key] !== "number") throw new Error(`--post: PostParams has no numeric field "${key}"`);
      params[key] = value;
    }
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
    // Picking a quality brings the 3D city; `--flat` stays with the 2D one.
    if (this.config.flat) this.renderer.simplify?.();
    this.renderer.resize(this.cssW, this.cssH, gameDpr(this.dpr, q));
  }

  /** Until the renderer has its 3D assets decoded (or given up on them); the next frame shows the 3D city. */
  async settled(): Promise<void> {
    const gl = this.gl;
    for (let i = 0; gl && !gl.settled && i < 600; i++) await new Promise((done) => setTimeout(done, 50));
  }

  /** What a restart gives the renderer the time for: frames outside of a run, in which it swaps assets in. */
  private async between(f: RenderFrame): Promise<void> {
    const idle: RenderFrame = { ...f, phase: "ready" };
    this.renderer.render(idle);
    await this.settled();
    this.renderer.render(idle);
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

  private camera(): Camera {
    const cam = this.rig.cam;
    const c = this.config;
    if (c.zoom === 1) return cam;
    const out = this.closeUp;
    out.x = this.sim.x + c.atX;
    out.y = this.sim.y + c.atY;
    out.zoom = cam.zoom * c.zoom;
    out.shakeX = cam.shakeX;
    out.shakeY = cam.shakeY;
    return out;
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
      camera: this.camera(),
      level: this.level,
      player,
      aim: this.aim(s),
      ghosts: this.ghosts,
      ringsUsed: this.ringsUsed,
      checkpoint: s.checkpoint,
      phase: s.finished ? "finished" : s.tick === 0 || this.demo ? "ready" : "running",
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
    this.draw(this.frame());
  }

  /** Render `f` and remember it for `probe`. */
  private draw(f: RenderFrame): void {
    this.last = f;
    this.renderer.render(f);
  }

  /** Screen positions (CSS px) of everything a player has to read in the frame last drawn. */
  probe(): Probe {
    const f = this.last ?? this.frame();
    const c = f.camera;
    const w = this.cssW;
    const h = this.cssH;
    const sx = (x: number) => (x - c.x) * c.zoom + w * 0.5 + c.shakeX;
    const sy = (y: number) => (y - c.y) * c.zoom + h * 0.5 + c.shakeY;
    const on = (x: number, y: number, m: number) => x > -m && x < w + m && y > -m && y < h + m;
    const lv = this.level;
    const p = f.player;
    return {
      cssW: w,
      cssH: h,
      zoom: c.zoom,
      phase: f.phase,
      player: { x: sx(p.x), y: sy(p.y), hooked: p.hooked, hookX: sx(p.hookX), hookY: sy(p.hookY), grounded: p.grounded },
      ghosts: f.ghosts.filter((g) => g.alpha > 0).map((g) => ({ x: sx(g.x), y: sy(g.y) })),
      anchors: lv.anchors.map((a) => ({ x: sx(a.x), y: sy(a.y) })).filter((a) => on(a.x, a.y, 0)),
      rings: lv.rings
        .map((r, i) => ({ x: sx(r.x), y: sy(r.y), r: RING_RADIUS * c.zoom, used: f.ringsUsed[i] > 0 }))
        .filter((r) => on(r.x, r.y, 0)),
      checkpoints: lv.checkpoints.map((k) => ({ x: sx(k.x) })).filter((k) => k.x > 0 && k.x < w),
      solids: lv.solids
        .map((s) => ({ kind: s.kind as string, x: sx(s.x), y: sy(s.y), w: s.w * c.zoom, h: s.h * c.zoom }))
        .filter((s) => s.x < w && s.x + s.w > 0 && s.y < h && s.y + s.h > 0),
      streetY: sy(STREET_Y),
      finishX: sx(lv.finishX),
    };
  }

  /** Play to `tick`, rendering the last `warm` frames so trails/particles are live. */
  seek(tick: number, warm = this.config.warm ?? 90): void {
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

  /**
   * Before the first press (phase "ready"): the runner idle on the start roof.
   * `title` = the attract camera drifting over the city behind the title
   * screen (`CameraRig.drift`), otherwise the follow camera at rest.
   */
  ready(title: boolean): void {
    this.restart();
    const dt = STEPS_PER_FRAME / TICK_RATE;
    const s = this.sim;
    const warm = this.config.warm ?? 90;
    // The drift eases in slowly: let it settle unrendered first.
    for (let i = 0; i < (title ? 900 : 0) + warm; i++) {
      this.t += dt;
      if (title) this.rig.drift(this.level.start, this.t, dt);
      else this.rig.follow(s.x, s.y, 0, 0, dt);
      if (i >= (title ? 900 : 0)) this.render();
    }
    this.render();
  }

  /** A rain day's lightning at its brightest: jump the clock to the next strike and render through its first pulse. */
  storm(): void {
    const at = nextStrike(this.level.seed, this.t + 0.1);
    for (const age of [0.012, 0.028, 0.042]) {
      this.t = at + age;
      this.render();
    }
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
    this.draw(f);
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

  /** Wait for the frame just rendered: a 1px readback (2D) or a GL sync (WebGL). */
  private sync(): void {
    if (this.gl) {
      const ctx = this.canvas.getContext("webgl2");
      if (ctx) ctx.readPixels(0, 0, 1, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, PIXEL);
    } else {
      (this.canvas.getContext("2d") as CanvasRenderingContext2D).getImageData(0, 0, 1, 1);
    }
  }

  bench(frames: number, quality: Quality): BenchResult {
    this.setQuality(quality);
    const samples: number[] = [];
    const renders: number[] = [];
    const counters: GLCounters = { drawCalls: 0, quads: 0, instances: 0, lights: 0, textureMB: 0, targetMB: 0 };
    const gl = this.gl;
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
      this.sync();
      const t2 = performance.now();
      renders.push(t1 - t0);
      samples.push(t2 - t0);
      const st = gl?.stats;
      if (st) {
        counters.drawCalls += st.drawCalls / frames;
        counters.quads += st.quads / frames;
        counters.instances += st.instances / frames;
        counters.lights += st.lights / frames;
        counters.textureMB = st.textureBytes / MB;
        counters.targetMB = st.targetBytes / MB;
      }
    }
    samples.sort((a, b) => a - b);
    renders.sort((a, b) => a - b);
    return {
      quality,
      frames,
      renderMs: mean(renders),
      renderP95Ms: percentile(renders, 0.95),
      frameMs: mean(samples),
      p95Ms: percentile(samples, 0.95),
      gl: gl ? counters : null,
    };
  }

  /**
   * Steady-state loop for allocation checks: one frame object rendered `frames`
   * times with only the clock advancing, plus a recycled fx event now and then
   * so particles, flashes and shockwaves stay busy. The loop itself allocates
   * nothing, so whatever a heap profile shows comes from the renderer.
   */
  steady(frames: number): void {
    const f = this.frame();
    const kinds: FxEvent["type"][] = ["attach", "ring", "land", "bump", "release", "vault"];
    const ev: FxEvent = { type: "attach", x: f.player.x, y: f.player.y, x2: f.player.x + 120, y2: f.player.y - 160, power: 0.6, index: 0 };
    for (let i = 0; i < frames; i++) {
      f.t += 1 / 60;
      if (i % 20 === 0) {
        ev.type = kinds[(i / 20) % kinds.length];
        this.renderer.fx(ev);
      }
      this.renderer.render(f);
    }
  }

  /**
   * Canvas 2D only. Per-layer raster cost: every layer call is bracketed by a
   * 1px readback so its draw commands are rasterized on their own. The
   * readbacks add overhead, so compare layers against each other rather than
   * against `bench`.
   */
  profile(frames: number, quality: Quality): Record<string, number> {
    if (this.gl) throw new Error("--profile is for --renderer 2d (use --layers to isolate WebGL layers)");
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
          avgMs: mean(deltas),
          p50Ms: percentile(sorted, 0.5),
          p95Ms: percentile(sorted, 0.95),
          p99Ms: percentile(sorted, 0.99),
          maxMs: sorted[sorted.length - 1],
          over25: deltas.filter((d) => d > 25).length,
          over34: deltas.filter((d) => d > 34).length,
          renderMs: mean(renders),
          renderP95Ms: percentile(rs, 0.95),
          scale: this.renderer.resolutionScale,
          scaleChanges: changes,
        });
        this.renderer.setResolutionScale(1);
      };
      requestAnimationFrame(frame);
    });
  }

  /**
   * WebGL only: lose the context (WEBGL_lose_context), keep calling the
   * renderer while it is gone, restore it, and check the same frame comes
   * back, with no errors logged along the way.
   */
  async contextLoss(): Promise<ContextLossResult> {
    const gl = this.gl;
    const ctx = this.canvas.getContext("webgl2");
    const ext = ctx?.getExtension("WEBGL_lose_context");
    if (!gl || !ctx || !ext) return { ok: false, detail: "needs --renderer gl and WEBGL_lose_context" };
    errors.length = 0;
    const event = (name: string) =>
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 3000);
        this.canvas.addEventListener(
          name,
          () => {
            clearTimeout(timer);
            // Let the renderer's own listener (registered first or not) finish before we look.
            setTimeout(() => resolve(true), 0);
          },
          { once: true },
        );
      });
    const f = this.frame();
    this.renderer.render(f);
    const before = fingerprint(this.canvas);
    // Read through a function: the renderer swaps its stats object (null while the context is lost).
    const textureMB = () => (gl.stats ? gl.stats.textureBytes / MB : -1);
    const texBefore = textureMB();

    const lost = event("webglcontextlost");
    ext.loseContext();
    if (!(await lost)) return { ok: false, detail: "webglcontextlost never fired" };
    if (textureMB() >= 0) return { ok: false, detail: "renderer still holds GPU state after the loss" };
    // Everything the game may call while the context is gone must be harmless.
    this.renderer.render(f);
    this.renderer.fx({ type: "ring", x: f.player.x, y: f.player.y, x2: 0, y2: 0, power: 1, index: 0 });
    this.renderer.resize(this.cssW, this.cssH, this.dpr);
    this.renderer.setLevel(this.level);

    const restored = event("webglcontextrestored");
    ext.restoreContext();
    if (!(await restored)) return { ok: false, detail: "webglcontextrestored never fired" };
    if (textureMB() < 0) return { ok: false, detail: "renderer did not rebuild after the restore" };
    // A few frames while the images are decoded again, then the picture has to be back.
    this.renderer.render(f);
    this.renderer.render(f);
    await this.settled();
    this.renderer.render(f);
    this.renderer.render(f);
    const after = fingerprint(this.canvas);
    const [meanBefore] = before.split(":").map(Number);
    const [meanAfter] = after.split(":").map(Number);
    const logged = errors.splice(0);
    if (this.fatal) return { ok: false, detail: "onFatal fired" };
    if (logged.length) return { ok: false, detail: `errors: ${logged.join(" | ")}` };
    if (!(meanAfter > 1) || Math.abs(meanAfter - meanBefore) > Math.max(4, meanBefore * 0.25)) {
      return { ok: false, detail: `picture differs after restore (mean ${meanBefore} -> ${meanAfter})` };
    }
    return {
      ok: true,
      detail: `picture back (mean level ${meanBefore} -> ${meanAfter}), textures ${texBefore.toFixed(1)} -> ${textureMB().toFixed(1)} MB, no errors`,
    };
  }

  /**
   * Everything a session does to a renderer besides drawing frames, in a row,
   * on the full scene: quality switches, a resize storm, resolution-scale
   * changes, level changes there and back, the three phases, a real fall and
   * respawn, the 2D city and back, and a long run. After each step: nothing logged, the picture is
   * back (mean level of the canvas against the first frame) and GPU memory is
   * where it was.
   */
  async robust(otherDay: string, longFrames: number): Promise<RobustResult> {
    const lines: string[] = [];
    let ok = true;
    const gl = this.gl;
    const note = (name: string, pass: boolean, detail: string) => {
      lines.push(`${pass ? "ok  " : "FAIL"} ${name}: ${detail}`);
      if (!pass) ok = false;
    };
    const logged = () => {
      const e = errors.splice(0);
      return e.length ? ` errors: ${e.join(" | ")}` : "";
    };
    const mem = (): [number, number] => {
      const st = gl?.stats;
      return st ? [st.textureBytes / MB, st.targetBytes / MB] : [0, 0];
    };
    const memText = (m: [number, number]) => `tex ${m[0].toFixed(1)} MB, targets ${m[1].toFixed(1)} MB`;
    const level = () => Number(fingerprint(this.canvas).split(":")[0]);
    const close = (a: number, b: number, tol = 0.15) => a > 1 && Math.abs(a - b) <= Math.max(4, b * tol);
    const same = (a: [number, number], b: [number, number]) => Math.abs(a[0] - b[0]) < 0.05 && Math.abs(a[1] - b[1]) < 0.05;
    const dt = STEPS_PER_FRAME / TICK_RATE;
    errors.length = 0;

    this.setQuality("high");
    this.seek(Math.round(this.ticks * 0.3), 30);
    const base = this.frame();
    const draw = (n: number) => {
      for (let i = 0; i < n; i++) {
        base.t += dt;
        this.renderer.render(base);
      }
    };
    draw(2);
    const lv0 = level();
    let mem0 = mem();
    note("baseline", lv0 > 1, `mean level ${lv0.toFixed(1)}, ${memText(mem0)}${logged()}`);

    // Quality: high -> low -> high, three times over, a few frames each.
    let lvLow = 0;
    let memLow: [number, number] = [0, 0];
    for (let i = 0; i < 6; i++) {
      this.setQuality(i % 2 === 0 ? "low" : "high");
      if (i % 2 === 1) await this.between(base);
      draw(3);
      if (i === 0) {
        lvLow = level();
        memLow = mem();
      }
    }
    let lv = level();
    let e = logged();
    note("quality high->low->high x3", !e && close(lv, lv0) && close(lvLow, lv0, 0.3) && same(mem(), mem0), `level low ${lvLow.toFixed(1)}, back on high ${lv.toFixed(1)}; low ${memText(memLow)}; high again ${memText(mem())}${e}`);

    // The step to the 2D city and back: as the game takes it (simplify, then the quality to use), then a quality picked by the player, once per tier.
    if (gl && gl.caps?.hdr && !this.config.flat) {
      let lvFlat = 0;
      let memFlat: [number, number] = [0, 0];
      const back: string[] = [];
      for (const q of ["low", "high"] as const) {
        gl.simplify();
        this.setQuality("low");
        await this.between(base);
        draw(3);
        lvFlat = level();
        memFlat = mem();
        this.setQuality(q);
        await this.between(base);
        draw(3);
        back.push(`${q} ${level().toFixed(1)}, ${memText(mem())}`);
      }
      lv = level();
      e = logged();
      // (The shared sprite atlas grew for the 2D city and does not shrink.)
      note("2D city and back, picked low then high", !e && lvFlat > 1 && memFlat[0] < 40 && close(lv, lv0) && mem()[0] - mem0[0] < 11, `2D level ${lvFlat.toFixed(1)}, ${memText(memFlat)}; back on ${back.join("; ")}${e}`);
      mem0 = mem();
    }

    // Resize storm: degenerate, huge, portrait and ordinary sizes, back and forth, a frame each.
    const sizes: [number, number, number][] = [
      [1, 1, 1],
      [0, 0, 1],
      [NaN, 100, 2],
      [5000, 3000, 3],
      [390, 844, 3],
      [2560, 1440, 1],
      [844, 390, 3],
      [320, 240, 0.5],
      [3, 900, 2],
      [1280, 720, 2],
      [1920, 1080, 0],
      [844, 390, 2.625],
      [7, 5, 16],
      [3840, 2160, 2],
    ];
    let peak = 0;
    for (let round = 0; round < 3; round++) {
      for (const [w, h, d] of sizes) {
        this.renderer.resize(w, h, d);
        draw(1);
        peak = Math.max(peak, mem()[1]);
      }
    }
    for (const sc of [0.5, 0.75, 1, 0.6, NaN, 0, 2, 0.9, 1]) {
      this.renderer.setResolutionScale(sc);
      draw(1);
    }
    this.setQuality("high");
    draw(3);
    lv = level();
    e = logged();
    note("resize storm (42 sizes, 9 scales)", !e && close(lv, lv0) && same(mem(), mem0), `back at ${lv.toFixed(1)}, ${memText(mem())} (peak targets ${peak.toFixed(1)} MB)${e}`);

    // Level change: another day and back, three times. Memory must not creep.
    const other = getLevel(otherDay);
    const osim = createSim(other, true);
    const oframe: RenderFrame = {
      ...base,
      level: other,
      camera: { x: other.start.x + 260, y: other.start.y - 120, zoom: base.camera.zoom, shakeX: 0, shakeY: 0 },
      player: { ...base.player, x: other.start.x, y: other.start.y, vx: 0, vy: 0, speed: 0, grounded: true, hooked: false },
      aim: null,
      ghosts: [],
      ringsUsed: osim.ringsUsed,
      checkpoint: -1,
      phase: "ready",
    };
    let lvOther = 0;
    let memOther: [number, number] = [0, 0];
    const creep: string[] = [];
    for (let i = 0; i < 3; i++) {
      for (let k = 0; k < 3; k++) {
        oframe.t = base.t += dt;
        this.renderer.render(oframe);
      }
      lvOther = level();
      memOther = mem();
      draw(3);
      creep.push(mem()[0].toFixed(1));
    }
    lv = level();
    e = logged();
    note(`level change to ${otherDay} (${other.palette.id}/${other.weather}) and back x3`, !e && lvOther > 1 && close(lv, lv0) && same(mem(), mem0), `other day level ${lvOther.toFixed(1)}, ${memText(memOther)}; back at ${lv.toFixed(1)}, textures after each round ${creep.join(" / ")} MB${e}`);

    // Phases: ready, running, finished (with its fireworks), and ready again after a restart.
    this.ready(false);
    const lvReady = level();
    this.seek(Math.round(this.ticks * 0.5), 20);
    const lvRun = level();
    this.seek(this.ticks + 150, 150);
    const lvDone = level();
    const phaseDone = this.frame().phase;
    this.ready(false);
    e = logged();
    note("phases ready / running / finished / ready", !e && lvReady > 1 && lvRun > 1 && lvDone > 1 && phaseDone === "finished", `levels ${lvReady.toFixed(1)} / ${lvRun.toFixed(1)} / ${lvDone.toFixed(1)} (phase "${phaseDone}")${e}`);

    // A real fall and respawn: the bot's inputs stop mid-air, the runner drops to the street and comes back.
    let fell = "no fall found";
    let lvFall = 0;
    let lvBack = 0;
    for (let cut = Math.round(this.ticks * 0.2); cut < this.ticks * 0.8 && lvFall === 0; cut += 37) {
      this.restart();
      const s = this.sim;
      this.feeder = new InputFeeder(this.events.filter((ev) => ev.tick < cut));
      while (s.tick < cut) this.advance();
      if (s.hooked || s.grounded) continue;
      let frames = 0;
      while (s.respawnTimer === 0 && frames < 300 && !s.finished) {
        this.advance();
        if (frames++ % 4 === 0) this.render();
      }
      if (s.respawnTimer === 0) continue;
      // Through the freeze, the beam-in and half a second after it.
      let n = 0;
      while (s.respawnTimer > 0 && n++ < 200) {
        this.advance();
        this.render();
      }
      lvFall = level();
      for (let i = 0; i < 30; i++) {
        this.advance();
        this.render();
      }
      lvBack = level();
      fell = `inputs cut at tick ${cut}, respawned at tick ${s.tick}`;
    }
    this.restart();
    e = logged();
    note("fall + respawn", !e && lvFall > 1 && lvBack > 1, `${fell}; level during ${lvFall.toFixed(1)}, after ${lvBack.toFixed(1)}${e}`);

    // A long run: whole bot runs back to back. Memory flat, nothing logged, the picture still there.
    let texMin = Infinity;
    let texMax = 0;
    let tgtMin = Infinity;
    let tgtMax = 0;
    let dark = 0;
    for (let i = 0; i < longFrames; i++) {
      if (this.sim.finished) this.restart();
      this.advance();
      this.render();
      const m = mem();
      texMin = Math.min(texMin, m[0]);
      texMax = Math.max(texMax, m[0]);
      tgtMin = Math.min(tgtMin, m[1]);
      tgtMax = Math.max(tgtMax, m[1]);
      if (i % 250 === 249) {
        if (!(level() > 1)) dark++;
        // Let the page breathe so the browser does not think it hung.
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    e = logged();
    note(`${longFrames} frames of play`, !e && dark === 0 && texMax - texMin < 0.05 && tgtMax - tgtMin < 0.05 && same(mem(), mem0), `textures ${texMin.toFixed(1)}..${texMax.toFixed(1)} MB, targets ${tgtMin.toFixed(1)}..${tgtMax.toFixed(1)} MB, dark samples ${dark}${e}`);
    if (this.fatal) note("context", false, "onFatal fired");
    return { ok, lines };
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

const PIXEL = new Uint8Array(4);

let session: Session | null = null;

function current(): Session {
  if (!session) throw new Error("setup() first");
  return session;
}

const harness = {
  async setup(day: string, cssW: number, cssH: number, dpr: number, quality: Quality, config: RendererConfig): Promise<SetupInfo> {
    session?.renderer.destroy();
    // A canvas is locked to its first context type: every session gets a fresh one.
    const old = document.getElementById("c") as HTMLCanvasElement;
    const canvas = document.createElement("canvas");
    canvas.id = "c";
    old.replaceWith(canvas);
    session = new Session(day, canvas, cssW, cssH, dpr, config);
    session.setQuality(quality);
    await session.settled();
    const lv = session.level;
    const gl = session.gl;
    const px = session.renderer.pixelSize;
    return {
      day,
      name: lv.name,
      palette: lv.palette.id,
      weather: lv.weather,
      ticks: session.ticks,
      finishMs: session.finishMs,
      marks: session.marks(),
      renderer: session.renderer.kind,
      hdr: gl ? (gl.caps?.hdr ?? null) : null,
      gpu: gl?.caps?.renderer ?? "",
      pixels: `${px.width}x${px.height}`,
    };
  },
  seek(tick: number): number {
    const s = current();
    s.seek(tick);
    return s.tick;
  },
  /** Draw calls and triangles of the last frame (WebGL). */
  load(): { draws: number; triangles: number; textureMB: number; targetMB: number } | null {
    const st = current().gl?.stats;
    return st ? { draws: st.drawCalls, triangles: Math.round(st.triangles), textureMB: Math.round(st.textureBytes / 1048576), targetMB: Math.round(st.targetBytes / 1048576) } : null;
  },
  splash(): void {
    current().splash();
  },
  demo(on: boolean): void {
    current().demo = on;
  },
  ready(title: boolean): void {
    current().ready(title);
  },
  storm(): void {
    current().storm();
  },
  zip(): void {
    current().zip();
  },
  setQuality(q: Quality): void {
    const s = current();
    s.setQuality(q);
    s.render();
  },
  /** Re-render the current moment (e.g. right before a screenshot). */
  render(): void {
    current().render();
  },
  bench(frames: number, quality: Quality): BenchResult {
    return current().bench(frames, quality);
  },
  steady(frames: number): void {
    current().steady(frames);
  },
  profile(frames: number, quality: Quality): Record<string, number> {
    return current().profile(frames, quality);
  },
  pace(seconds: number, quality: Quality, governed = false): Promise<PaceResult> {
    return current().pace(seconds, quality, governed);
  },
  contextLoss(): Promise<ContextLossResult> {
    return current().contextLoss();
  },
  robust(otherDay: string, longFrames: number): Promise<RobustResult> {
    return current().robust(otherDay, longFrames);
  },
  /** Screen positions of the player, hook targets, rings and the street in the frame last drawn (`--probe`). */
  probe(): Probe {
    return current().probe();
  },
  /** Errors logged by the page since the last call. */
  takeErrors(): string[] {
    return errors.splice(0);
  },
  /** Canvas 2D only: turn renderer layer calls (`"post.draw,buildings.draw"`) into no-ops. */
  skip(list: string): void {
    const s = current();
    if (s.gl) throw new Error("--skip is for --renderer 2d (use --layers with WebGL)");
    const layers = s.renderer as unknown as Record<string, Record<string, unknown>>;
    for (const key of list.split(",")) {
      const [layer, method] = key.split(".");
      const obj = layers[layer];
      if (!obj || typeof obj[method] !== "function") throw new Error(`unknown layer call ${key}`);
      obj[method] = () => {};
    }
  },
};

(window as unknown as { harness: typeof harness }).harness = harness;
