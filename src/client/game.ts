/**
 * Game controller: owns the fixed-step loop, input recording, camera, ghosts
 * and hands render frames to the Renderer. The simulation itself lives in
 * src/game (deterministic, shared with the server validator).
 */
import { AIM_CLAMP, DT, HOOK_RANGE, MAX_EVENTS, MAX_SPEED, SIM_VERSION, TICK_RATE } from "@/game/constants";
import type { Level } from "@/game/level";
import { InputFeeder, decodeInputs, encodeInputs } from "@/game/replay";
import {
  type FxEvent,
  type InputEvent,
  INPUT_PRESS,
  INPUT_PRESS_AUTO,
  INPUT_RELEASE,
  INPUT_RESPAWN,
  type SimState,
  autoAimDirection,
  createSim,
  previewHook,
  step,
} from "@/game/sim";
import type { AudioEngine } from "./audio";
import { CameraRig } from "./camera";
import { InputManager, type PressAim } from "./input";
import { type GameRenderer, type RendererKind, createRenderer } from "./render";
import { type Detail, DetailGovernor, ResolutionGovernor } from "./render/governor";
import { getLocalBest } from "./storage";
import type {
  AimView,
  GameCallbacks,
  GamePhase,
  GhostSpec,
  GhostView,
  HudSnapshot,
  PlayerView,
  RenderFrame,
  Settings,
} from "./types";

const NO_GHOSTS: GhostView[] = [];

/** Max simulation steps per animation frame (avoid spiral of death). */
const MAX_STEPS_PER_FRAME = 30;

/** Floats per ghost tick: x, y, hookX, hookY (NaN when not hooked), fromX, fromY. */
const GHOST_STRIDE = 6;

interface GhostTrack {
  /**
   * Per tick k (the state after k steps): position, rope end, and the point the step into tick k
   * started from (`prevX/prevY`: the previous position, or the respawn spot after a respawn).
   * The player view interpolates from that same point, so a ghost is drawn exactly where a
   * player with the same inputs is, respawns included (a respawn can be a short hop).
   */
  data: Float32Array;
  /** Ticks to the finish. */
  ticks: number;
}

interface LoadedGhost {
  spec: GhostSpec;
  track: GhostTrack;
}

/** Replays a ghost's inputs (the loop of `simulateRun`). Null unless the run finishes. */
function buildGhostTrack(level: Level, events: readonly InputEvent[]): GhostTrack | null {
  const s = createSim(level, false);
  const feeder = new InputFeeder(events);
  let data = new Float32Array(GHOST_STRIDE * 4096);
  const push = (): void => {
    const i = s.tick * GHOST_STRIDE;
    if (i + GHOST_STRIDE > data.length) {
      const grown = new Float32Array(data.length * 2);
      grown.set(data);
      data = grown;
    }
    data[i] = s.x;
    data[i + 1] = s.y;
    data[i + 2] = s.hooked ? s.hookX : NaN;
    data[i + 3] = s.hooked ? s.hookY : NaN;
    data[i + 4] = s.prevX;
    data[i + 5] = s.prevY;
  };
  push();
  while (!s.finished && !s.timedOut) {
    step(level, s, feeder.at(s.tick));
    push();
  }
  if (!s.finished) return null;
  return { data: data.slice(0, (s.tick + 1) * GHOST_STRIDE), ticks: s.tick };
}

interface PendingInput {
  code: InputEvent["code"];
  dx: number;
  dy: number;
}

export class Game {
  phase: GamePhase = "loading";
  level: Level | null = null;

  /** The canvas is owned by the Game: a canvas is locked to its first context type, so every renderer switch needs a fresh one. */
  private canvas!: HTMLCanvasElement;
  private renderer!: GameRenderer;
  /** Lowers the render resolution when frames run slow (keeps the sim untouched). */
  private readonly governor = new ResolutionGovernor();
  /**
   * The device could not hold its frame rate on "high" even at the lowest resolution, so this
   * session renders on "low" (the saved setting is untouched; choosing a quality again clears it).
   */
  private autoLow = false;
  /** "low" was too slow as well: the renderer draws its 2D city. */
  private flat = false;
  private readonly detail = new DetailGovernor();
  private readonly rig = new CameraRig();
  private readonly input: InputManager;
  private readonly ro: ResizeObserver | null = null;
  /** Fires when devicePixelRatio changes (window moved to another screen, browser zoom). */
  private dprQuery: MediaQueryList | null = null;

  private sim: SimState | null = null;
  /** Cosmetic copy that keeps flying after the finish line (never recorded). */
  private coast: SimState | null = null;
  /** `sim.tick` at the finish; the coast copy counts its own ticks from 0 after it. */
  private finishTick = 0;
  private coastLevel: Level | null = null;
  private events: InputEvent[] = [];
  private pending: PendingInput[] = [];
  private acc = 0;
  private lastFrame = 0;
  private raf = 0;
  private paused = false;
  private inputEnabled = true;
  private destroyed = false;

  private ghosts: LoadedGhost[] = [];
  private ghostViews: GhostView[] = [];
  private pbSplits: number[] | null = null;
  private pbTimeMs: number | null = null;

  private hover: { sx: number; sy: number } | null = null;
  private splitDelta: number | null = null;
  private splitAt = 0;
  private readonly hud: HudSnapshot = {
    phase: "loading",
    timeMs: 0,
    speed: 0,
    progress: 0,
    checkpoint: -1,
    checkpointCount: 0,
    falls: 0,
    splitDelta: null,
    splitLabel: null,
    splitAt: 0,
    ghosts: [],
    hooked: false,
    coach: null,
    resumeMs: 0,
  };

  constructor(
    /** Positioned element the game fills; it receives the pointer input. */
    private readonly host: HTMLElement,
    private readonly cb: GameCallbacks,
    private settings: Settings,
    private readonly audio?: AudioEngine,
  ) {
    this.mountRenderer(settings.compatRenderer ? "canvas2d" : "auto");
    this.input = new InputManager(host, {
      press: (aim) => this.onPress(aim),
      release: () => this.queue(INPUT_RELEASE),
      restart: () => this.restart(),
      respawn: () => this.onRespawn(),
      pause: () => this.cb.onPauseRequest?.(),
      hover: (sx, sy) => {
        this.hover = { sx, sy };
      },
      hoverEnd: () => {
        this.hover = null;
      },
    });
    this.input.autoAimTouch = settings.autoAimTouch;
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(host);
    } else {
      window.addEventListener("resize", this.onWindowResize);
    }
    this.watchDpr();
    this.resize();
    document.addEventListener("visibilitychange", this.onVisibility);
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  // ------------------------------------------------------------ public API

  load(level: Level): void {
    if (this.destroyed) return;
    this.level = level;
    this.coastLevel = { ...level, finishX: Infinity };
    this.renderer.setLevel(level);
    this.ghosts = [];
    this.ghostViews = [];
    this.hud.ghosts = [];
    this.reset();
  }

  setGhosts(specs: GhostSpec[]): void {
    const level = this.level;
    if (!level || this.destroyed) return;
    const out: LoadedGhost[] = [];
    for (const spec of specs) {
      const reuse = this.ghosts.find((g) => g.spec.id === spec.id && g.spec.inputs === spec.inputs);
      if (reuse) {
        out.push({ spec, track: reuse.track });
        continue;
      }
      const events = decodeInputs(spec.inputs);
      if (!events) continue;
      const track = buildGhostTrack(level, events);
      if (!track) continue;
      out.push({ spec, track });
    }
    this.ghosts = out;
    this.ghostViews = out.map((g) => ({
      id: g.spec.id,
      name: g.spec.name,
      color: g.spec.color,
      x: 0,
      y: 0,
      hx: NaN,
      hy: NaN,
      alpha: 0,
    }));
    this.hud.ghosts = out.map((g) => ({ id: g.spec.id, name: g.spec.name, color: g.spec.color, progress: 0 }));
  }

  restart(): void {
    if (!this.level) return;
    this.reset();
  }

  /** Give up the current attempt and respawn at the last safe roof (touch button). */
  respawn(): void {
    this.onRespawn();
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) this.input.cancelHold();
    // Wall time spent paused never reaches the sim. The sub-tick accumulator is kept, so the
    // interpolated player and the HUD timer freeze exactly where they were and resume from there.
    this.lastFrame = performance.now();
  }

  setSettings(settings: Settings): void {
    const chosen = settings.qualityChosen && !this.settings.qualityChosen;
    const qualityChanged = settings.quality !== this.settings.quality || (chosen && (this.autoLow || this.flat));
    const rendererChanged = settings.compatRenderer !== this.settings.compatRenderer;
    this.settings = settings;
    this.input.autoAimTouch = settings.autoAimTouch;
    if (qualityChanged || rendererChanged) {
      this.autoLow = this.flat = false;
      this.detail.reset();
    }
    if (rendererChanged) {
      this.governor.reset(true);
      this.mountRenderer(settings.compatRenderer ? "canvas2d" : "auto");
    } else if (qualityChanged) {
      this.renderer.setQuality(this.quality);
      this.governor.reset(true);
      this.renderer.setResolutionScale(this.governor.scale);
      this.resize();
    }
  }

  setInputEnabled(enabled: boolean): void {
    if (this.inputEnabled === enabled) return;
    this.inputEnabled = enabled;
    this.input.enabled = enabled;
    if (!enabled) this.input.cancelHold();
  }

  getHud(): HudSnapshot {
    return this.hud;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    if (this.ro) this.ro.disconnect();
    else window.removeEventListener("resize", this.onWindowResize);
    this.dprQuery?.removeEventListener("change", this.onDprChange);
    this.dprQuery = null;
    this.input.destroy();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.renderer.destroy();
    this.canvas.remove();
  }

  /** Which renderer is drawing right now. */
  get rendererKind(): RendererKind {
    return this.renderer.kind;
  }

  /** Quality in effect: the setting, unless this device proved too slow for "high". */
  private get quality(): Settings["quality"] {
    return this.autoLow ? "low" : this.settings.quality;
  }

  /** Dynamic resolution first; where that is not enough, less detail (see DetailGovernor). */
  private govern(rawMs: number): void {
    const measuring = this.phase === "running" && !this.paused && !document.hidden;
    if (this.governor.update(rawMs, measuring)) this.renderer.setResolutionScale(this.governor.scale);
    if (!measuring) return;
    this.detail.update(rawMs, this.flat ? "flat" : this.quality, this.governor);
    if (this.detail.urgent) this.changeDetail();
  }

  /** Take the step the detail governor asks for, if any. */
  private changeDetail(): void {
    const want: Detail | null = this.detail.wanted;
    if (!want) return;
    this.detail.taken();
    if (want === "flat") {
      this.flat = true;
      if (!this.renderer.simplify?.()) return;
    } else {
      this.autoLow = want === "low";
      this.renderer.setQuality(this.quality);
    }
    this.governor.reset(true);
    this.renderer.setResolutionScale(this.governor.scale);
    this.resize();
  }

  // ------------------------------------------------------------ internals

  /**
   * (Re)create the canvas and its renderer, then bring the new renderer to the current state.
   * WebGL problems (no support, init failure, a context that never comes back) end on Canvas 2D.
   */
  private mountRenderer(prefer: "auto" | "canvas2d"): void {
    this.renderer?.destroy();
    this.canvas?.remove();
    let canvas = this.createCanvas();
    let renderer: GameRenderer;
    try {
      renderer = createRenderer(canvas, { prefer, onFatal: this.onRendererFatal });
    } catch (err) {
      if (prefer === "canvas2d") throw err;
      console.warn("[webhook] WebGL renderer failed to start; using the Canvas 2D fallback.", err);
      canvas.remove();
      canvas = this.createCanvas();
      renderer = createRenderer(canvas, { prefer: "canvas2d" });
    }
    this.canvas = canvas;
    this.renderer = renderer;
    renderer.setQuality(this.quality);
    renderer.setResolutionScale(this.governor.scale);
    if (this.level) renderer.setLevel(this.level);
    this.resize();
  }

  private createCanvas(): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none";
    canvas.setAttribute("aria-hidden", "true");
    this.host.appendChild(canvas);
    return canvas;
  }

  /** The WebGL context was lost for good: carry on with Canvas 2D (outside the renderer's own call stack). */
  private onRendererFatal = (): void => {
    setTimeout(() => {
      if (this.destroyed || this.renderer.kind !== "webgl") return;
      console.warn("[webhook] WebGL context lost; switching to the Canvas 2D fallback.");
      this.mountRenderer("canvas2d");
    }, 0);
  };

  private reset(): void {
    const level = this.level!;
    // Drop a held rope first: its release belongs to the attempt being thrown away and must
    // not be queued into (and recorded as the first input of) the next one.
    this.input.cancelHold();
    this.sim = createSim(level, true);
    this.coast = null;
    this.events = [];
    this.pending = [];
    this.acc = 0;
    this.splitDelta = null;
    const pb = getLocalBest(level.day);
    const pbOk = pb && pb.version === SIM_VERSION;
    this.pbSplits = pbOk ? pb.splits : null;
    this.pbTimeMs = pbOk ? pb.timeMs : null;
    // Restarts are instant: the player must be on screen (and mouse aim relative to it) at once.
    this.rig.snap(level.start.x, level.start.y);
    this.changeDetail();
    this.governor.reset();
    this.setPhase("ready");
  }

  private setPhase(p: GamePhase): void {
    if (this.phase === p) return;
    this.phase = p;
    this.hud.phase = p;
    this.cb.onPhase?.(p);
  }

  private resize(): void {
    const rect = this.host.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    // "low" renders the Canvas 2D fallback at 1x (CPU raster); WebGL keeps some sharpness.
    const maxDpr = this.quality === "high" ? 2 : this.renderer.kind === "webgl" ? 1.5 : 1;
    const dpr = Math.min(maxDpr, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
    this.rig.resize(w, h);
    this.renderer.resize(w, h, dpr);
    this.governor.reset();
  }

  private onWindowResize = (): void => this.resize();

  /** Re-arm a one-shot media query that fires when devicePixelRatio changes. */
  private watchDpr(): void {
    this.dprQuery?.removeEventListener("change", this.onDprChange);
    this.dprQuery = null;
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    if (typeof mq?.addEventListener !== "function") return; // pre-2020 Safari: no DPR tracking
    mq.addEventListener("change", this.onDprChange);
    this.dprQuery = mq;
  }

  private onDprChange = (): void => {
    if (this.destroyed) return;
    this.watchDpr();
    this.resize();
  };

  private onVisibility = (): void => {
    if (document.hidden && this.phase === "running" && !this.paused) this.cb.onPauseRequest?.();
    this.lastFrame = performance.now();
  };

  private canAct(): boolean {
    return !!this.sim && !!this.level && this.inputEnabled && !this.paused && this.phase !== "loading";
  }

  private queue(code: InputEvent["code"], dx = 0, dy = 0): void {
    if (!this.sim || this.phase !== "running") return;
    // The validator rejects logs longer than MAX_EVENTS. Past that, inputs are ignored (neither
    // applied nor recorded), so the live run always stays identical to its submittable replay.
    if (this.events.length + this.pending.length >= MAX_EVENTS) return;
    this.pending.push({ code, dx, dy });
  }

  private onPress(aim: PressAim): void {
    if (!this.canAct() || this.phase === "finished") return;
    const s = this.sim!;
    if (this.phase === "ready") {
      this.setPhase("running");
      this.acc = DT; // start stepping on the very next frame
    }
    if (aim.kind === "auto") {
      this.queue(INPUT_PRESS_AUTO);
      return;
    }
    let dx: number;
    let dy: number;
    if (aim.kind === "dir") {
      dx = aim.dx;
      dy = aim.dy;
    } else {
      const w = this.rig.screenToWorld(aim.sx, aim.sy);
      dx = Math.round(w.x - s.x);
      dy = Math.round(w.y - s.y);
    }
    dx = Math.max(-AIM_CLAMP, Math.min(AIM_CLAMP, dx));
    dy = Math.max(-AIM_CLAMP, Math.min(AIM_CLAMP, dy));
    // A non-finite offset would be recorded as "NaN" and make the whole run unsubmittable.
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) {
      this.queue(INPUT_PRESS_AUTO);
      return;
    }
    this.queue(INPUT_PRESS, dx, dy);
  }

  private onRespawn(): void {
    if (!this.canAct() || this.phase !== "running") return;
    this.queue(INPUT_RESPAWN);
  }

  /** One fixed simulation tick, applying inputs queued since the last tick. */
  private tick(): void {
    const level = this.level!;
    const s = this.sim!;
    let batch: InputEvent[] | null = null;
    if (this.pending.length) {
      batch = this.pending.map((p) => ({ tick: s.tick, code: p.code, dx: p.dx, dy: p.dy }));
      this.pending.length = 0;
      for (const e of batch) this.events.push(e);
    }
    step(level, s, batch);
    this.drainFx(s);
    if (s.finished) this.finish();
    else if (s.timedOut) {
      this.restart();
      this.cb.onTimeout?.();
    }
  }

  private drainFx(s: SimState): void {
    const fx = s.fx;
    if (!fx || fx.length === 0) return;
    for (let i = 0; i < fx.length; i++) {
      const ev = fx[i];
      this.renderer.fx(ev);
      this.audio?.fx(ev);
      this.cb.onFx?.(ev);
      this.shakeFor(ev);
      if (ev.type === "checkpoint" && s === this.sim) this.onCheckpoint(ev.index);
    }
    fx.length = 0;
  }

  private shakeFor(ev: FxEvent): void {
    if (!this.settings.screenShake) return;
    switch (ev.type) {
      case "bump":
        this.rig.addShake(3 + ev.power * 10);
        break;
      case "land":
        this.rig.addShake(2 + ev.power * 8);
        break;
      case "fall":
        this.rig.addShake(9);
        break;
      case "finish":
        this.rig.addShake(6);
        break;
      case "ring":
        this.rig.addShake(2.5);
        break;
      case "attach":
        this.rig.addShake(1);
        break;
    }
  }

  private onCheckpoint(index: number): void {
    const s = this.sim!;
    const splitTicks = s.splits[index];
    if (splitTicks === undefined) return;
    const splitMs = Math.round((splitTicks * 1000) / TICK_RATE);
    let delta: number | null = null;
    if (this.pbSplits && this.pbSplits[index] !== undefined) {
      delta = Math.round(((splitTicks - this.pbSplits[index]) * 1000) / TICK_RATE);
    }
    this.splitDelta = delta;
    this.splitAt = performance.now();
    this.cb.onCheckpoint?.(index, splitMs, delta);
  }

  private finish(): void {
    const level = this.level!;
    const s = this.sim!;
    this.setPhase("finished");
    this.finishTick = s.tick;
    this.coast = {
      ...s,
      // Own tick budget, so the cosmetic coast does not hit the run time limit and freeze mid-air.
      tick: 0,
      finished: false,
      hooked: false,
      held: false,
      ledge: -1,
      splits: s.splits.slice(),
      ringsUsed: s.ringsUsed.slice(),
      fx: [],
    };
    let rings = 0;
    for (let i = 0; i < s.ringsUsed.length; i++) rings += s.ringsUsed[i];
    if (this.pbTimeMs !== null) {
      this.splitDelta = s.finishMs - this.pbTimeMs;
      this.splitAt = performance.now();
    }
    const inputs = encodeInputs(this.events);
    this.cb.onFinish?.({
      day: level.day,
      version: SIM_VERSION,
      timeMs: s.finishMs,
      inputs,
      splits: s.splits.slice(),
      falls: s.falls,
      ringsUsed: rings,
      prevBestMs: this.pbTimeMs,
      isPb: this.pbTimeMs === null || s.finishMs < this.pbTimeMs,
    });
  }

  // ------------------------------------------------------------ frame loop

  private frame = (now: number): void => {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this.frame);
    const rawMs = now - this.lastFrame;
    const dt = Math.min(0.1, Math.max(0, rawMs / 1000));
    this.lastFrame = now;
    this.govern(rawMs);
    this.input.pollGamepad();

    const level = this.level;
    if (!level || !this.sim) return;

    if (!this.paused && (this.phase === "running" || (this.phase === "finished" && this.coast))) {
      this.acc += dt;
      if (this.phase === "running") {
        let steps = 0;
        while (this.acc >= DT && steps < MAX_STEPS_PER_FRAME && this.phase === "running") {
          // Consume before ticking: a timeout inside tick() resets the run (and acc to 0).
          this.acc -= DT;
          this.tick();
          steps++;
        }
        if (steps === MAX_STEPS_PER_FRAME) this.acc = 0;
      }
      // Not `else`: when the finish happens above, the rest of this frame's time goes to the coast
      // copy, so the player does not stall on the finish tick for a frame and then jump.
      if (this.phase === "finished" && this.coast && this.coastLevel) {
        let steps = 0;
        while (this.acc >= DT && steps < MAX_STEPS_PER_FRAME) {
          step(this.coastLevel, this.coast, null);
          this.drainFx(this.coast);
          this.acc -= DT;
          steps++;
        }
        if (steps === MAX_STEPS_PER_FRAME) this.acc = 0;
      }
    }

    // Read after stepping: a timeout inside tick() replaces the sim.
    const s = this.sim;
    const coasting = this.phase === "finished" && this.coast !== null;
    const view = coasting ? this.coast! : s;
    // Render interpolation between the last two ticks. Frozen states (ready, coast at its limit)
    // show the latest tick; while paused acc is frozen, so the picture does not move.
    const alpha = this.phase === "ready" || view.timedOut ? 1 : Math.min(1, this.acc / DT);
    const px = view.prevX + (view.x - view.prevX) * alpha;
    const py = view.prevY + (view.y - view.prevY) * alpha;
    const speed = Math.sqrt(view.vx * view.vx + view.vy * view.vy);

    if (this.phase === "ready" && !this.inputEnabled) {
      this.rig.drift(level.start, now / 1000, dt);
    } else {
      this.rig.follow(px, py, view.vx, view.vy, dt);
    }

    // Ghosts: trajectory index k = state after k steps, the same instant the player is drawn at.
    // After the finish the clock keeps running on the coast copy, so slower ghosts carry on.
    const viewTick = coasting ? this.finishTick + view.tick : s.tick;
    const gt = this.phase === "ready" ? 0 : Math.max(0, viewTick - 1 + alpha);
    for (let i = 0; i < this.ghosts.length; i++) this.updateGhost(i, gt, px);

    const player: PlayerView = {
      x: px,
      y: py,
      vx: view.vx,
      vy: view.vy,
      speed,
      grounded: view.grounded,
      hooked: view.hooked,
      hookX: view.hookX,
      hookY: view.hookY,
      ledge: view.ledge >= 0,
      respawning: view.respawnTimer > 0,
      finished: this.phase === "finished",
    };

    const frame: RenderFrame = {
      t: now / 1000,
      dt,
      camera: this.rig.cam,
      level,
      player,
      aim: this.computeAim(s),
      ghosts: this.settings.showGhosts ? this.ghostViews : NO_GHOSTS,
      ringsUsed: s.ringsUsed,
      checkpoint: s.checkpoint,
      phase: this.phase,
    };
    this.renderer.render(frame);
    const audible = this.phase === "running" && !this.paused;
    this.audio?.update(audible ? speed : 0, audible && view.hooked, this.paused ? "ready" : this.phase);
    this.updateHud(s, alpha, speed);
  };

  private updateGhost(i: number, t: number, playerX: number): void {
    const g = this.ghosts[i];
    const v = this.ghostViews[i];
    const d = g.track.data;
    const last = g.track.ticks;
    // Same rule as the player view: during the step into tick t1 the ghost moves from where that
    // step started (its previous position, or the respawn spot) to tick t1's position, and the
    // rope is tick t1's. Past its finish it rests on the last tick.
    const t0 = Math.min(last, Math.floor(t));
    const t1 = Math.min(last, t0 + 1);
    const b = t1 * GHOST_STRIDE;
    const f = t0 === t1 ? 1 : t - t0;
    v.x = d[b + 4] + (d[b] - d[b + 4]) * f;
    v.y = d[b + 5] + (d[b + 1] - d[b + 5]) * f;
    v.hx = d[b + 2];
    v.hy = d[b + 3];
    // Fade out after the ghost finished, and when overlapping the player.
    const done = t >= last ? Math.max(0, 1 - (t - last) / 90) : 1;
    const near = Math.min(1, Math.abs(v.x - playerX) / 60);
    v.alpha = done * (0.35 + 0.65 * near);
    const level = this.level!;
    const span = level.finishX - level.start.x;
    this.hud.ghosts[i].progress = Math.max(0, Math.min(1, (v.x - level.start.x) / span));
  }

  private computeAim(s: SimState): AimView | null {
    const level = this.level!;
    if (!this.inputEnabled || this.paused || this.phase === "finished" || s.respawnTimer > 0) return null;
    const dev = this.input.lastDevice;
    if (dev === "mouse" && this.hover) {
      const w = this.rig.screenToWorld(this.hover.sx, this.hover.sy);
      const dx = w.x - s.x;
      const dy = w.y - s.y;
      const l = Math.sqrt(dx * dx + dy * dy);
      if (l < 1) return null;
      const hit = previewHook(level, s.x, s.y, dx / l, dy / l);
      return { x: w.x, y: w.y, hit: !!hit, hx: hit ? hit.x : 0, hy: hit ? hit.y : 0, auto: false };
    }
    if (dev === "keyboard" || dev === "gamepad" || (dev === "touch" && this.settings.autoAimTouch)) {
      if (s.hooked) return null;
      const [ux, uy] = autoAimDirection(level, s.x, s.y);
      const hit = previewHook(level, s.x, s.y, ux, uy);
      if (!hit) return null;
      return { x: s.x + ux * HOOK_RANGE, y: s.y + uy * HOOK_RANGE, hit: true, hx: hit.x, hy: hit.y, auto: true };
    }
    return null;
  }

  private updateHud(s: SimState, alpha: number, speed: number): void {
    const level = this.level!;
    const h = this.hud;
    h.phase = this.phase;
    // Whole milliseconds (what the HUD shows): the finish time is rounded, so an unrounded running
    // time could sit up to 1/3 ms above the finish time it then turns into, and tick backwards.
    if (this.phase === "running") h.timeMs = Math.floor(((s.tick + alpha - 1) * 1000) / TICK_RATE);
    else if (this.phase === "finished") h.timeMs = s.finishMs;
    else h.timeMs = 0;
    if (h.timeMs < 0) h.timeMs = 0;
    h.speed = Math.min(speed, MAX_SPEED);
    const span = level.finishX - level.start.x;
    const x = this.phase === "finished" ? level.finishX : s.x;
    h.progress = Math.max(0, Math.min(1, (x - level.start.x) / span));
    h.checkpoint = s.checkpoint;
    h.checkpointCount = level.checkpoints.length;
    h.falls = s.falls;
    h.splitDelta = this.splitDelta;
    h.splitAt = this.splitAt;
    h.hooked = s.hooked;
  }
}
