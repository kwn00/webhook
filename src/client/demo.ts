/**
 * A recorded run played like a film: behind the title, or because someone wants to watch it. A second simulation
 * fed with the recorded inputs; the Game shows it as the hero while nobody plays. No DOM, nothing is recorded.
 */
import { DT, TICK_RATE } from "@/game/constants";
import type { Level } from "@/game/level";
import { InputFeeder } from "@/game/replay";
import { type InputEvent, type SimState, createSim, step } from "@/game/sim";
import { startCoast, stepCoast } from "./coast";

export interface DemoOptions {
  /** Start over after the finish instead of ending. */
  loop?: boolean;
  /** Someone is watching this run: its sounds are played and the HUD numbers follow it. */
  sound?: boolean;
  /** Moves the camera to the right by this fraction of the view width, and so the hero to the left (cards may cover one side). */
  offsetX?: number;
}

/** How long the hero is seen on the finish roof. */
const REST_MS = 1500;

export class Demo {
  /** The run, and after the finish its coast. */
  view!: SimState;
  /** 0..1 between the last two ticks. */
  alpha = 1;
  /** Finish time once the run is over. */
  finishMs: number | null = null;
  private feeder!: InputFeeder;
  private acc = 0;
  private restMs = 0;
  private started = false;

  constructor(
    private readonly level: Level,
    /** From `coastLevel(level)`. */
    private readonly after: Level,
    private readonly events: readonly InputEvent[],
    readonly opts: DemoOptions = {},
  ) {
    this.rewind();
  }

  private rewind(): void {
    this.view = createSim(this.level, true);
    this.feeder = new InputFeeder(this.events);
    this.alpha = 1;
    this.finishMs = null;
    this.acc = 0;
    this.restMs = 0;
    this.started = false;
  }

  get timeMs(): number {
    return this.finishMs ?? Math.max(0, Math.floor(((this.view.tick + this.alpha - 1) * 1000) / TICK_RATE));
  }

  /**
   * Play `dt` seconds. "cut": the run is at its start (again), so the camera has to jump there; "end": it is over
   * and does not loop. `onStep` sees the state after every tick (its `fx` are the caller's to clear).
   */
  advance(dt: number, onStep: (s: SimState) => void): "cut" | "play" | "end" {
    if (!this.started) {
      this.started = true;
      return "cut";
    }
    for (this.acc += dt; this.acc >= DT; this.acc -= DT) {
      if (this.finishMs !== null) stepCoast(this.after, this.view);
      else step(this.level, this.view, this.feeder.at(this.view.tick));
      onStep(this.view);
      if (this.finishMs === null && (this.view.finished || this.view.timedOut)) {
        this.finishMs = this.view.finishMs;
        this.view = startCoast(this.view);
      }
    }
    this.alpha = this.view.timedOut ? 1 : this.acc / DT;
    if (this.finishMs === null) return "play";
    this.restMs += dt * 1000;
    if (this.restMs < REST_MS) return "play";
    if (!this.opts.loop) return "end";
    this.rewind();
    return this.advance(0, onStep);
  }
}
