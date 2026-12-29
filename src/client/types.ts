/**
 * Client-side contracts between the game controller (game.ts), the renderer
 * (render/), audio (audio.ts) and the React UI (components/).
 */
import type { Level } from "@/game/level";
import type { CoachStep } from "./coach";
import type { FxEvent } from "@/game/sim";
import type { Trajectory } from "@/game/replay";

export type { Level, FxEvent, Trajectory };

/** World point at the screen center and scale (CSS px per world unit). */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
  /** Screen shake offset in CSS px (already decaying; renderer just applies it). */
  shakeX: number;
  shakeY: number;
}

export interface PlayerView {
  /** Interpolated position (world). */
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  grounded: boolean;
  hooked: boolean;
  hookX: number;
  hookY: number;
  /** Hook caught a roof edge (zipping up). */
  ledge: boolean;
  /** Dead and waiting to respawn. */
  respawning: boolean;
  finished: boolean;
}

/** Aim reticle in world space. Null when there is nothing to show (touch). */
export interface AimView {
  /** Cursor position (world). */
  x: number;
  y: number;
  /** Where the hook would land right now, if anywhere. */
  hit: boolean;
  hx: number;
  hy: number;
  /** True when the auto-aim target is being previewed (keyboard/one-button). */
  auto: boolean;
}

export interface GhostView {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  /** Rope end, NaN when not hooked. */
  hx: number;
  hy: number;
  /** 0..1 fade (ghost finished / far away). */
  alpha: number;
}

export type GamePhase = "loading" | "ready" | "running" | "finished";

export interface RenderFrame {
  /** Seconds, monotonic (performance.now()/1000). */
  t: number;
  /** Seconds since last rendered frame (clamped). */
  dt: number;
  camera: Camera;
  level: Level;
  player: PlayerView;
  aim: AimView | null;
  ghosts: GhostView[];
  ringsUsed: Uint8Array;
  /** Index of last checkpoint passed (-1 = none). */
  checkpoint: number;
  /** "loading" while a demo run is on (`Game.setDemo`): neither the start line nor a run of the player's. */
  phase: GamePhase;
}

export type Quality = "high" | "low";

export interface Settings {
  /** Master volume 0..1 */
  volume: number;
  music: boolean;
  sfx: boolean;
  /** Touch: tap anywhere uses auto-aim instead of aiming at the finger. */
  autoAimTouch: boolean;
  showGhosts: boolean;
  /** Max ghosts raced at once (besides PB). */
  maxGhosts: number;
  quality: Quality;
  /** The player picked `quality`; otherwise it is a guess, made again on every visit. */
  qualityChosen: boolean;
  screenShake: boolean;
  /** Use the Canvas 2D fallback renderer instead of WebGL (for broken GPUs/drivers). */
  compatRenderer: boolean;
  lang: "ko" | "en";
}

export const DEFAULT_SETTINGS: Settings = {
  volume: 0.7,
  music: true,
  sfx: true,
  autoAimTouch: false,
  showGhosts: true,
  maxGhosts: 3,
  quality: "high",
  qualityChosen: false,
  screenShake: true,
  compatRenderer: false,
  lang: "ko",
};

/** A ghost to race: trajectory is built from the run's inputs. */
export interface GhostSpec {
  id: string;
  name: string;
  color: string;
  /** `pace`: an autopilot run (medal time); `rival`: a friend's run; `challenge`: the one of the link that is open. */
  kind: "pb" | "rival" | "pace" | "challenge";
  timeMs: number;
  /** Encoded inputs (replay wire format). */
  inputs: string;
  /** The run to beat: checkpoint deltas compare against it (at most one ghost has this). */
  target?: boolean;
}

/** Live HUD numbers (read every animation frame by the HUD component). */
export interface HudSnapshot {
  phase: GamePhase;
  /** Run time in whole ms; never decreases during a run and equals the finish time once finished. */
  timeMs: number;
  speed: number;
  /** 0..1 course progress of the player. */
  progress: number;
  checkpoint: number;
  checkpointCount: number;
  falls: number;
  /** Last split delta (ms, negative = ahead) vs the target ghost, else vs the PB; shown briefly after a checkpoint. */
  splitDelta: number | null;
  /** Whose split `splitDelta` compares with (the target ghost's name), null for the player's own PB. */
  splitLabel: string | null;
  /** performance.now() when splitDelta was set. */
  splitAt: number;
  ghosts: { id: string; name: string; color: string; progress: number }[];
  /** Hooked right now. */
  hooked: boolean;
  /** First-run prompt for this moment (only while coaching is on), see coach.ts. */
  coach: CoachStep | null;
  /** After a pause the run stays frozen until the first press, or until this many ms are over; 0 = not waiting. */
  resumeMs: number;
}

/** What a gamepad button means while a menu is open. */
export type MenuAction = "confirm" | "back" | "restart" | "pause";

export interface FinishResult {
  day: string;
  version: number;
  timeMs: number;
  /** Encoded inputs (wire format): what gets stored and sent. */
  inputs: string;
  splits: number[];
  falls: number;
  ringsUsed: number;
  /** Previous local PB for this day (ms) before this run, if any. */
  prevBestMs: number | null;
  isPb: boolean;
}

export interface GameCallbacks {
  onPhase?(phase: GamePhase): void;
  onFinish?(result: FinishResult): void;
  /** Checkpoint passed: split time and delta vs PB split (null if no PB). */
  onCheckpoint?(index: number, splitMs: number, deltaMs: number | null): void;
  /** The run should pause: the pause key (Esc / P), or the player cannot see it any more (tab hidden, focus or graphics lost). */
  onPauseRequest?(): void;
  /** A gamepad button was pressed while the game itself takes no input (title, pause menu, results). */
  onMenu?(action: MenuAction): void;
  /** A demo run (`Game.setDemo`) reached the finish and does not loop. */
  onDemoEnd?(): void;
  /** The run hit the 3 minute limit; the game is already back in 'ready' on the start roof. */
  onTimeout?(): void;
  /** Fired for every cosmetic sim event (audio hooks in here). */
  onFx?(ev: FxEvent): void;
}
