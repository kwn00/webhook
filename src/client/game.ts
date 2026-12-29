/**
 * Game controller: owns the fixed-step loop, input recording, camera, ghosts
 * and hands render frames to the Renderer. The simulation itself lives in
 * src/game (deterministic, shared with the server validator).
 */
import { AIM_CLAMP, DT, HOOK_RANGE, MAX_EVENTS, MAX_SPEED, SIM_VERSION, TICK_RATE } from "@/game/constants";
import type { Level } from "@/game/level";
import { decodeInputs, encodeInputs } from "@/game/replay";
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
import { snapAim } from "@/share/aim";
import { tapIsWasted } from "./assist";
import type { AudioEngine } from "./audio";
import { CameraRig, respawnPan } from "./camera";
import { Coach } from "./coach";
import { coastLevel, startCoast, stepCoast } from "./coast";
import { Demo, type DemoOptions } from "./demo";
import { GHOST_STRIDE, type GhostTrack, buildGhostTrack } from "./ghost-track";
import { InputManager, type PressAim } from "./input";
import { type GameRenderer, type RendererKind, createRenderer } from "./render";
import { type Detail, DetailGovernor, ResolutionGovernor } from "./render/governor";
import { clearDetail, getLocalBest, loadDetail, saveDetail } from "./storage";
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

/** After a pause the run waits this long for a press before it goes on by itself (HudSnapshot.resumeMs starts here). */
export const RESUME_MS = 1200;

interface LoadedGhost {
  spec: GhostSpec;
  track: GhostTrack;
}

/** The visitor asked their browser to save data, and has not asked for a picture quality. */
function savesData(settings: Settings): boolean {
  if (settings.qualityChosen) return false;
  return (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
}

/** Ticks as whole ms. */
function toMs(ticks: number): number {
  return Math.round((ticks * 1000) / TICK_RATE);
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
   * What this device was found too slow for, now or on an earlier visit (the saved setting is untouched;
   * choosing a quality clears it). "high" could not hold its frame rate even at the lowest resolution: draw on "low".
   */
  private autoLow = false;
  /** "low" was too slow as well, or the visitor saves data: the renderer draws its 2D city. */
  private flat = false;
  /** That one was too slow in WebGL: the Canvas 2D renderer draws it. */
  private basic = false;
  private readonly detail = new DetailGovernor();
  /** A step down taken in this session that has yet to prove itself before the next visit starts with it. */
  private unsaved: Detail | null = null;
  private readonly rig = new CameraRig();
  private readonly input: InputManager;
  private readonly ro: ResizeObserver | null = null;
  /** Fires when devicePixelRatio changes (window moved to another screen, browser zoom). */
  private dprQuery: MediaQueryList | null = null;
  /** The host or the pixel ratio changed: the next frame resizes before it draws (resizing clears the canvas). */
  private needsResize = false;

  private sim: SimState | null = null;
  /** Cosmetic copy that keeps flying after the finish line (never recorded). */
  private coast: SimState | null = null;
  /** `sim.tick` at the finish; the coast copy counts its own ticks from 0 after it. */
  private finishTick = 0;
  private coastLevel: Level | null = null;
  /** A recorded run shown in place of the hero while nobody plays. */
  private demo: Demo | null = null;
  private events: InputEvent[] = [];
  private pending: PendingInput[] = [];
  private acc = 0;
  private lastFrame = 0;
  private raf = 0;
  private paused = false;
  /** After a pause: ms the run still stands still for unless a press comes first; 0 = not waiting. */
  private resumeMs = 0;
  private inputEnabled = true;
  private destroyed = false;

  private ghosts: LoadedGhost[] = [];
  /** Replayed runs of this level by their inputs: the ghost list changes in mid-run, replaying again would stall it. */
  private readonly tracks = new Map<string, GhostTrack | null>();
  private ghostViews: GhostView[] = [];
  private pbSplits: number[] | null = null;
  private pbTimeMs: number | null = null;

  private hover: { sx: number; sy: number } | null = null;
  private splitDelta: number | null = null;
  private splitLabel: string | null = null;
  private splitAt = 0;
  private coaching = false;
  private readonly coach = new Coach();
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
    const known = settings.qualityChosen ? null : loadDetail();
    this.autoLow = known !== null && known !== "high";
    this.basic = known === "canvas";
    this.flat = this.basic || known === "flat" || savesData(settings);
    this.mountRenderer(settings.compatRenderer || this.basic ? "canvas2d" : "auto");
    this.input = new InputManager(host, {
      press: (aim) => this.onPress(aim),
      release: () => this.queue(INPUT_RELEASE),
      restart: () => this.restart(),
      respawn: () => this.onRespawn(),
      pause: () => this.cb.onPauseRequest?.(),
      menu: (action) => this.cb.onMenu?.(action),
      hover: (sx, sy) => {
        this.hover = { sx, sy };
      },
      hoverEnd: () => {
        this.hover = null;
      },
    });
    this.input.autoAimTouch = settings.autoAimTouch;
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(this.onHostResize);
      this.ro.observe(host);
    } else {
      window.addEventListener("resize", this.onHostResize);
    }
    this.watchDpr();
    this.resize();
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("blur", this.requestPause);
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  // ------------------------------------------------------------ public API

  load(level: Level): void {
    if (this.destroyed) return;
    this.level = level;
    this.coastLevel = coastLevel(level);
    this.renderer.setLevel(level);
    this.tracks.clear();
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
      let track = this.tracks.get(spec.inputs);
      if (track === undefined) {
        const events = decodeInputs(spec.inputs);
        track = events && buildGhostTrack(level, events);
        this.tracks.set(spec.inputs, track);
      }
      if (track) out.push({ spec, track });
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

  /** Give up the current attempt and respawn at the last roof passed (touch button). */
  respawn(): void {
    this.onRespawn();
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.resumeMs = 0;
    if (paused) this.input.cancelHold();
    else if (this.phase === "running") {
      // The pause dropped the rope: give the player a moment to find the hero and hook again. The release still
      // waits in `pending`, so a press that ends the wait reaches the sim on the same tick.
      this.resumeMs = RESUME_MS;
      this.audio?.ui("countdown");
    }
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
    if (chosen || qualityChanged || rendererChanged) clearDetail();
    if (!qualityChanged && !rendererChanged) return;
    const remount = rendererChanged || this.basic;
    this.autoLow = this.basic = false;
    this.flat = savesData(settings);
    this.unsaved = null;
    this.detail.reset();
    this.governor.reset(true);
    if (remount) this.mountRenderer(settings.compatRenderer ? "canvas2d" : "auto");
    else {
      // Also where the quality stays the same: this is what brings the 3D city back.
      this.renderer.setQuality(this.quality);
      this.renderer.setResolutionScale(this.governor.scale);
      this.resize();
    }
  }

  setInputEnabled(enabled: boolean): void {
    if (this.inputEnabled === enabled) return;
    this.inputEnabled = enabled;
    this.input.enabled = enabled;
    if (enabled) this.endDemo();
    else this.input.cancelHold();
  }

  /** First-run prompts in `HudSnapshot.coach`. */
  setCoaching(on: boolean): void {
    this.coaching = on;
    this.coach.reset();
  }

  /**
   * Show a recorded run (encoded inputs) as the hero while the game waits in "ready" with its input disabled; null
   * ends it. Every call starts at the beginning. `restart`, `load` and enabling the input end it too, always with
   * the start roof as it was; a pause freezes it. At the finish it loops, or ends and calls `onDemoEnd`.
   */
  setDemo(inputs: string | null, opts: DemoOptions = {}): void {
    this.endDemo();
    if (!this.level || inputs === null || this.destroyed) return;
    const events = decodeInputs(inputs);
    if (events) this.demo = new Demo(this.level, this.coastLevel!, events, opts);
  }

  getHud(): HudSnapshot {
    return this.hud;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    if (this.ro) this.ro.disconnect();
    else window.removeEventListener("resize", this.onHostResize);
    this.dprQuery?.removeEventListener("change", this.onDprChange);
    this.dprQuery = null;
    this.input.destroy();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("blur", this.requestPause);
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

  /** The run stands still: paused, or waiting for the player after a pause. */
  private get frozen(): boolean {
    return this.paused || this.resumeMs > 0;
  }

  /** Dynamic resolution first; where that is not enough, less detail (see DetailGovernor). */
  private govern(rawMs: number): void {
    const measuring = this.phase === "running" && !this.frozen && !document.hidden;
    if (this.governor.update(rawMs, measuring)) this.renderer.setResolutionScale(this.governor.scale);
    if (!measuring) return;
    this.detail.update(rawMs, this.basic ? "canvas" : this.flat ? "flat" : this.quality, this.governor);
    if (this.unsaved && this.detail.settled) {
      if (!this.settings.qualityChosen) saveDetail(this.unsaved);
      this.unsaved = null;
    }
    if (this.detail.urgent) this.changeDetail();
  }

  /** Take the step the detail governor asks for, if any. */
  private changeDetail(): void {
    const want: Detail | null = this.detail.wanted;
    if (!want) return;
    this.detail.taken();
    const before = this.quality;
    this.autoLow = want !== "high";
    if (want === "flat" || want === "canvas") this.flat = true;
    if (want === "canvas") this.basic = true;
    const webgl = this.renderer.kind === "webgl";
    // Without WebGL (never there, or lost for good) there is nothing below "low" to go to.
    if (!webgl && this.quality === before) return;
    this.unsaved = want === "high" ? null : webgl ? want : "low";
    this.governor.reset(true);
    if (webgl && this.basic) {
      this.mountRenderer("canvas2d");
      return;
    }
    // In this order: a quality set later means that the player wants the 3D city (see setSettings).
    if (this.quality !== before) this.renderer.setQuality(this.quality);
    if (this.flat) this.renderer.simplify?.();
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
      renderer = createRenderer(canvas, { prefer, flat: this.flat, onFatal: this.onRendererFatal, onContextLost: this.onContextLost });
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

  /** The picture is black until the context is back: nobody should have to fly blind (outside the context event). */
  private onContextLost = (): void => {
    setTimeout(this.requestPause, 0);
  };

  /** The player cannot see or control a run in progress any more. */
  private requestPause = (): void => {
    if (!this.destroyed && this.phase === "running" && !this.paused) this.cb.onPauseRequest?.();
  };

  private endDemo(): void {
    if (!this.demo) return;
    this.demo = null;
    this.rig.offsetX = 0;
    if (this.phase === "ready") this.rig.snap(this.level!.start.x, this.level!.start.y);
  }

  private reset(): void {
    const level = this.level!;
    this.endDemo();
    // Drop a held rope first: its release belongs to the attempt being thrown away and must
    // not be queued into (and recorded as the first input of) the next one.
    this.input.cancelHold();
    this.sim = createSim(level, true);
    this.coast = null;
    this.events = [];
    this.pending = [];
    this.acc = 0;
    this.resumeMs = 0;
    this.splitDelta = this.splitLabel = null;
    this.coach.reset();
    this.readBest();
    // Restarts are instant: the player must be on screen (and mouse aim relative to it) at once.
    this.rig.snap(level.start.x, level.start.y);
    this.changeDetail();
    this.governor.reset();
    this.setPhase("ready");
  }

  private readBest(): void {
    const pb = getLocalBest(this.level!.day);
    this.pbSplits = pb ? pb.splits : null;
    this.pbTimeMs = pb ? pb.timeMs : null;
  }

  private setPhase(p: GamePhase): void {
    if (this.phase === p) return;
    this.phase = p;
    this.hud.phase = p;
    this.cb.onPhase?.(p);
  }

  private resize(): void {
    this.needsResize = false;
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

  private onHostResize = (): void => {
    this.needsResize = true;
  };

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
    this.needsResize = true;
  };

  private onVisibility = (): void => {
    if (document.hidden) this.requestPause();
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
      // Another tab may have saved a faster run while this one was waiting at the start.
      this.readBest();
      this.setPhase("running");
      this.acc = DT; // start stepping on the very next frame
    }
    this.resumeMs = 0;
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
    // Before the touch assist, which has to judge the shot that will be fired.
    [dx, dy] = snapAim(dx, dy);
    // A non-finite offset would be recorded as "NaN" and make the whole run unsubmittable.
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) {
      this.queue(INPUT_PRESS_AUTO);
      return;
    }
    const assist = this.input.lastDevice === "touch" && tapIsWasted(this.level!, s, dx, dy);
    if (assist) this.queue(INPUT_PRESS_AUTO);
    else this.queue(INPUT_PRESS, dx, dy);
  }

  private onRespawn(): void {
    if (!this.canAct() || this.phase !== "running") return;
    this.resumeMs = 0;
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
    if (this.coaching) this.coach.tick(s, this.input.lastDevice === "mouse");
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
    const since = (splits: readonly number[] | null): number | null => {
      const other = splits?.[index];
      return other === undefined ? null : toMs(splitTicks - other);
    };
    const rival = this.target;
    this.splitDelta = since(rival ? rival.track.splits : this.pbSplits);
    this.splitLabel = rival ? rival.spec.name : null;
    this.splitAt = performance.now();
    this.cb.onCheckpoint?.(index, toMs(splitTicks), since(this.pbSplits));
  }

  /** The run to beat, if the player has one. */
  private get target(): LoadedGhost | undefined {
    return this.ghosts.find((g) => g.spec.target);
  }

  private finish(): void {
    const level = this.level!;
    const s = this.sim!;
    this.setPhase("finished");
    this.finishTick = s.tick;
    this.coast = startCoast(s);
    let rings = 0;
    for (let i = 0; i < s.ringsUsed.length; i++) rings += s.ringsUsed[i];
    // Another tab may have saved a faster run since this one started: then this is no new best.
    const pb = getLocalBest(level.day);
    if (pb && (this.pbTimeMs === null || pb.timeMs < this.pbTimeMs)) this.pbTimeMs = pb.timeMs;
    const rival = this.target;
    const toBeat = rival ? rival.track.finishMs : this.pbTimeMs;
    if (toBeat !== null) {
      this.splitDelta = s.finishMs - toBeat;
      this.splitLabel = rival ? rival.spec.name : null;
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
    if (this.needsResize) this.resize();
    this.govern(rawMs);
    this.input.pollGamepad();

    const level = this.level;
    if (!level || !this.sim) return;

    if (this.resumeMs > 0 && !this.paused) this.resumeMs = Math.max(0, this.resumeMs - dt * 1000);
    if (!this.frozen && (this.phase === "running" || (this.phase === "finished" && this.coast))) {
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
          stepCoast(this.coastLevel, this.coast);
          this.drainFx(this.coast);
          this.acc -= DT;
          steps++;
        }
        if (steps === MAX_STEPS_PER_FRAME) this.acc = 0;
      }
    }

    const demo = this.playDemo(dt);
    // Read after stepping: a timeout inside tick() replaces the sim.
    const s = this.sim;
    const coasting = this.phase === "finished" && this.coast !== null;
    const view = demo ? demo.view : coasting ? this.coast! : s;
    // Render interpolation between the last two ticks. States that stand still (ready, coast at its limit)
    // show the latest tick; while frozen acc does not change either, so the picture does not move.
    const alpha = demo ? demo.alpha : this.phase === "ready" || view.timedOut ? 1 : Math.min(1, this.acc / DT);
    const px = view.prevX + (view.x - view.prevX) * alpha;
    const py = view.prevY + (view.y - view.prevY) * alpha;
    const speed = Math.sqrt(view.vx * view.vx + view.vy * view.vy);

    const pan = view.respawnTimer > 0 ? respawnPan(view.respawnTimer, alpha) : 0;
    if (this.phase === "ready" && !this.inputEnabled && !this.paused && !demo) {
      this.rig.drift(level.start, now / 1000, dt);
    } else if (pan > 0) {
      this.rig.pan(view.safeX, view.safeY, pan, dt);
    } else {
      this.rig.follow(px, py, view.vx, view.vy, dt);
    }

    // Ghosts: trajectory index k = state after k steps, the same instant the player is drawn at.
    // After the finish the clock keeps running on the coast copy, so slower ghosts carry on.
    const viewTick = coasting ? this.finishTick + view.tick : s.tick;
    const gt = this.phase === "ready" ? 0 : Math.max(0, viewTick - 1 + alpha);
    for (let i = 0; i < this.ghosts.length; i++) this.updateGhost(i, gt, px);

    const finished = demo ? demo.finishMs !== null : this.phase === "finished";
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
      finished,
    };

    const frame: RenderFrame = {
      t: now / 1000,
      dt,
      camera: this.rig.cam,
      level,
      player,
      aim: demo ? null : this.computeAim(s),
      ghosts: this.settings.showGhosts && !demo ? this.ghostViews : NO_GHOSTS,
      ringsUsed: view.ringsUsed,
      checkpoint: view.checkpoint,
      // A demo is no run: "loading" keeps the start markers away and lets the 3D city still arrive meanwhile.
      phase: !demo ? this.phase : finished ? "finished" : "loading",
    };
    this.renderer.render(frame);
    const watching = demo !== null && demo.opts.sound === true;
    const audible = (this.phase === "running" || watching) && !this.frozen;
    this.audio?.update(audible ? speed : 0, audible && view.hooked, this.frozen ? "ready" : audible ? "running" : this.phase);
    this.updateHud(s, alpha, demo && !watching ? 0 : speed);
    if (demo && watching) {
      this.hud.timeMs = demo.timeMs;
      this.hud.progress = this.progressAt(demo.finishMs === null ? view.x : level.finishX);
    }
  };

  /** Advance the demo, if one is to be seen right now. Its effects are for the eye only, unless someone is watching the run. */
  private playDemo(dt: number): Demo | null {
    const demo = this.demo;
    if (!demo || this.phase !== "ready" || this.inputEnabled) return null;
    if (this.paused) return demo;
    const now = demo.advance(dt, (d) => {
      for (const ev of d.fx!) {
        this.renderer.fx(ev);
        if (demo.opts.sound) this.audio?.fx(ev);
      }
      d.fx!.length = 0;
    });
    if (now === "end") {
      this.endDemo();
      this.cb.onDemoEnd?.();
      return null;
    }
    if (now === "cut") {
      this.rig.offsetX = demo.opts.offsetX ?? 0;
      this.rig.snap(demo.view.x, demo.view.y);
    }
    return demo;
  }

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
    this.hud.ghosts[i].progress = this.progressAt(v.x);
  }

  /** Course progress 0..1 at a world x. */
  private progressAt(x: number): number {
    const { start, finishX } = this.level!;
    return Math.max(0, Math.min(1, (x - start.x) / (finishX - start.x)));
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
    h.progress = this.progressAt(this.phase === "finished" ? level.finishX : s.x);
    h.checkpoint = s.checkpoint;
    h.checkpointCount = level.checkpoints.length;
    h.falls = s.falls;
    h.splitDelta = this.splitDelta;
    h.splitLabel = this.splitLabel;
    h.splitAt = this.splitAt;
    h.hooked = s.hooked;
    h.coach = this.coaching && this.phase === "running" && !this.frozen ? this.coach.step : null;
    h.resumeMs = Math.ceil(this.resumeMs);
  }
}
