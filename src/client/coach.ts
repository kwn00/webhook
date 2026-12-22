/**
 * First-run coaching: which short prompt fits what the player is doing right
 * now. Pure logic (no DOM); the HUD shows it until the player has reached the
 * first checkpoint once. Someone who does exactly what the prompts say must get
 * to the finish (tests/client/coach.test.ts plays that person).
 */
import { MISS_COOLDOWN, TICK_RATE } from "@/game/constants";
import type { SimState } from "@/game/sim";

/**
 * - `press`: on a roof or falling with nothing hooked: hold to throw the rope
 * - `hold`: hooked and swinging down (or auto-aim still looking for a hook): keep holding
 * - `release`: past the hook and rising: let go now
 * - `zip`: hooked a roof edge: keep holding, it pulls you up
 * - `letgo`: hanging still, or on one rope for too long: let go and hook again
 * - `again`: holding, but the shot caught nothing (or the zip is over): lift, then press again
 * - `aim`: missed twice in a row with the mouse: what to aim at, and that Space aims for you
 * - `stuck`: no progress for a while: respawn
 * - `fell`: waiting to respawn
 */
export type CoachStep = "press" | "hold" | "release" | "zip" | "letgo" | "again" | "aim" | "stuck" | "fell";

type CoachView = Pick<
  SimState,
  | "x"
  | "vx"
  | "vy"
  | "held"
  | "autoAim"
  | "hooked"
  | "hookX"
  | "hookY"
  | "ropeLen"
  | "ledge"
  | "grounded"
  | "respawnTimer"
  | "missCooldown"
>;

/** What one state does not tell: how long things have been going on (ticks). */
export interface CoachMemory {
  /** Hanging on a rope without moving. */
  still: number;
  /** On the same rope. */
  rope: number;
  /** Holding with nothing hooked. */
  loose: number;
  /** Aimed shots in a row that caught nothing. */
  misses: number;
  /** Without getting any further since the last respawn. */
  idle: number;
}

const STILL_SPEED = 60;
const STILL_TICKS = 0.5 * TICK_RATE;
const ROPE_TICKS = 2.5 * TICK_RATE;
const LOOSE_TICKS = 0.2 * TICK_RATE;
const MISSES = 2;
const STUCK_TICKS = 8 * TICK_RATE;
/** Heading forward this fast is a way out: no moment to give up. */
const ESCAPE_SPEED = 200;
/** Getting this much further (units) counts as progress. */
const PROGRESS = 40;
/** A prompt stays at least this long, so that it can be read... */
const SHOWN_TICKS = 0.25 * TICK_RATE;
/** ...and this long when there is nothing to say after it: mostly the next prompt is about to come, and a gap would only flicker. */
const LAST_TICKS = 0.5 * TICK_RATE;

/** Prompt for this moment, or null while there is nothing to do (flying up after a release). */
export function coachStep(s: CoachView, m: CoachMemory, mouse: boolean): CoachStep | null {
  if (s.respawnTimer > 0) return "fell";
  if (m.idle >= STUCK_TICKS && s.vx < ESCAPE_SPEED) return "stuck";
  if (s.hooked) {
    if (m.still >= STILL_TICKS || m.rope >= ROPE_TICKS) return "letgo";
    if (s.ledge >= 0) return "zip";
    // Past the hook by a good part of the rope and still rising: the release that carries furthest.
    const past = (s.x - s.hookX) * (s.vx >= 0 ? 1 : -1);
    return s.vx > 120 && s.vy < -60 && past > s.ropeLen * 0.22 ? "release" : "hold";
  }
  if (s.held && s.autoAim) return "hold";
  if (mouse && m.misses >= MISSES) return "aim";
  if (s.held) return m.loose > LOOSE_TICKS ? "again" : null;
  return s.grounded || s.vy > 40 ? "press" : null;
}

/** Follows a run tick by tick and holds the prompt to show. */
export class Coach {
  step: CoachStep | null = null;
  private shown = 0;
  private hookX = NaN;
  private hookY = NaN;
  private bestX = -Infinity;
  private readonly m: CoachMemory = { still: 0, rope: 0, loose: 0, misses: 0, idle: 0 };

  reset(): void {
    this.step = null;
    this.shown = 0;
    this.bestX = -Infinity;
    this.m.still = this.m.rope = this.m.loose = this.m.misses = this.m.idle = 0;
  }

  /** After every simulation tick. `mouse`: the player aims with a mouse. */
  tick(s: CoachView, mouse: boolean): void {
    const m = this.m;
    const sameRope = s.hooked && s.hookX === this.hookX && s.hookY === this.hookY;
    m.rope = sameRope ? m.rope + 1 : 0;
    m.still = sameRope && s.vx * s.vx + s.vy * s.vy < STILL_SPEED * STILL_SPEED ? m.still + 1 : 0;
    this.hookX = s.hooked ? s.hookX : NaN;
    this.hookY = s.hooked ? s.hookY : NaN;
    m.loose = s.held && !s.hooked ? m.loose + 1 : 0;
    if (s.hooked) m.misses = 0;
    // The cooldown is full only on the tick of a miss.
    else if (s.held && !s.autoAim && s.missCooldown === MISS_COOLDOWN) m.misses++;
    m.idle++;
    if (s.respawnTimer > 0 || s.x > this.bestX + PROGRESS) {
      this.bestX = s.respawnTimer > 0 ? -Infinity : s.x;
      m.idle = 0;
    }

    this.shown++;
    const next = coachStep(s, m, mouse);
    if (next === this.step) return;
    if (this.step !== null && next !== "release" && this.shown < (next === null ? LAST_TICKS : SHOWN_TICKS)) return;
    this.step = next;
    this.shown = 0;
  }
}
