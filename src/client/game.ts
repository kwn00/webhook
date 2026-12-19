/**
 * Game controller: owns the fixed-step loop, input recording, camera, ghosts
 * and hands render frames to the Renderer. The simulation itself lives in
 * src/game (deterministic, shared with the server validator).
 */
import { AIM_CLAMP, DT, HOOK_RANGE, MAX_SPEED, SIM_VERSION, TICK_RATE } from "@/game/constants";
import type { Level } from "@/game/level";
import { decodeInputs, encodeInputs, simulateRun, type Trajectory } from "@/game/replay";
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
import { Renderer } from "./render";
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

interface LoadedGhost {
  spec: GhostSpec;
  traj: Trajectory;
}

interface PendingInput {
  code: InputEvent["code"];
  dx: number;
  dy: number;
}

export class Game {
  phase: GamePhase = "loading";
  level: Level | null = null;

  private readonly renderer: Renderer;
  private readonly rig = new CameraRig();
  private readonly input: InputManager;
  private readonly ro: ResizeObserver | null = null;

  private sim: SimState | null = null;
  /** Cosmetic copy that keeps flying after the finish line (never recorded). */
  private coast: SimState | null = null;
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
    splitAt: 0,
    ghosts: [],
    hooked: false,
  };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly cb: GameCallbacks,
    private settings: Settings,
    private readonly audio?: AudioEngine,
  ) {
    this.renderer = new Renderer(canvas);
    this.renderer.setQuality(settings.quality);
    this.input = new InputManager(canvas, {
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
      this.ro.observe(canvas);
    }
    this.resize();
    document.addEventListener("visibilitychange", this.onVisibility);
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  // ------------------------------------------------------------ public API

  load(level: Level): void {
    this.level = level;
    this.coastLevel = { ...level, finishX: Infinity };
    this.renderer.setLevel(level);
    this.ghosts = [];
    this.ghostViews = [];
    this.hud.ghosts = [];
    this.reset();
    this.rig.snap(level.start.x, level.start.y);
  }

  setGhosts(specs: GhostSpec[]): void {
    const level = this.level;
    if (!level) return;
    const out: LoadedGhost[] = [];
    for (const spec of specs) {
      const reuse = this.ghosts.find((g) => g.spec.id === spec.id && g.spec.inputs === spec.inputs);
      if (reuse) {
        out.push({ spec, traj: reuse.traj });
        continue;
      }
      const events = decodeInputs(spec.inputs);
      if (!events) continue;
      const { trajectory } = simulateRun(level, events, { trajectory: true });
      if (!trajectory || !trajectory.finished) continue;
      out.push({ spec, traj: trajectory });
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
    this.lastFrame = performance.now();
    this.acc = 0;
  }

  setSettings(settings: Settings): void {
    const qualityChanged = settings.quality !== this.settings.quality;
    this.settings = settings;
    this.input.autoAimTouch = settings.autoAimTouch;
    if (qualityChanged) {
      this.renderer.setQuality(settings.quality);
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
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.ro?.disconnect();
    this.input.destroy();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.renderer.destroy();
  }

  // ------------------------------------------------------------ internals

  private reset(): void {
    const level = this.level!;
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
    this.input.cancelHold();
    this.setPhase("ready");
  }

  private setPhase(p: GamePhase): void {
    if (this.phase === p) return;
    this.phase = p;
    this.hud.phase = p;
    this.cb.onPhase?.(p);
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const maxDpr = this.settings.quality === "low" ? 1 : 2;
    const dpr = Math.min(maxDpr, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
    this.rig.resize(w, h);
    this.renderer.resize(w, h, dpr);
  }

  private onVisibility = (): void => {
    if (document.hidden && this.phase === "running" && !this.paused) this.cb.onPauseRequest?.();
    this.lastFrame = performance.now();
  };

  private canAct(): boolean {
    return !!this.sim && !!this.level && this.inputEnabled && !this.paused && this.phase !== "loading";
  }

  private queue(code: InputEvent["code"], dx = 0, dy = 0): void {
    if (!this.sim || this.phase !== "running") return;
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
    if (dx === 0 && dy === 0) {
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
    else if (s.timedOut) this.restart();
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
    this.coast = {
      ...s,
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
    const dt = Math.min(0.1, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    this.input.pollGamepad();

    const level = this.level;
    const s = this.sim;
    if (!level || !s) return;

    if (!this.paused) {
      if (this.phase === "running") {
        this.acc += dt;
        let steps = 0;
        while (this.acc >= DT && steps < MAX_STEPS_PER_FRAME && this.phase === "running") {
          this.tick();
          this.acc -= DT;
          steps++;
        }
        if (steps === MAX_STEPS_PER_FRAME) this.acc = 0;
      } else if (this.phase === "finished" && this.coast && this.coastLevel) {
        this.acc += dt;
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

    const view = this.phase === "finished" && this.coast ? this.coast : s;
    const alpha = this.phase === "ready" || this.paused ? 1 : Math.min(1, this.acc / DT);
    const px = view.prevX + (view.x - view.prevX) * alpha;
    const py = view.prevY + (view.y - view.prevY) * alpha;
    const speed = Math.sqrt(view.vx * view.vx + view.vy * view.vy);

    if (this.phase === "ready" && !this.inputEnabled) {
      this.rig.drift(level.start, now / 1000, dt);
    } else {
      this.rig.follow(px, py, view.vx, view.vy, dt);
    }

    // Ghosts: trajectory index k = state after k steps.
    const gt = this.phase === "ready" ? 0 : Math.max(0, s.tick - 1 + alpha);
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
    const d = g.traj.data;
    const last = g.traj.ticks;
    const t0 = Math.min(last, Math.floor(t));
    const t1 = Math.min(last, t0 + 1);
    const f = t0 === t1 ? 0 : t - t0;
    const a = t0 * 4;
    const b = t1 * 4;
    v.x = d[a] + (d[b] - d[a]) * f;
    v.y = d[a + 1] + (d[b + 1] - d[a + 1]) * f;
    v.hx = d[a + 2];
    v.hy = d[a + 3];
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
    if (this.phase === "running") h.timeMs = ((s.tick + (this.paused ? 0 : alpha) - 1) * 1000) / TICK_RATE;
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
