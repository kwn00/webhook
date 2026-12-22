/**
 * Dynamic-resolution governor: watches frame times and picks a render scale
 * for `Renderer.setResolutionScale` so slow devices keep 60 fps instead of
 * dropping frames. Pure logic (no DOM), fed one frame at a time:
 *
 *   const gov = new ResolutionGovernor();
 *   // every animation frame:
 *   if (gov.update(dtMs, phase === "running" && !paused)) renderer.setResolutionScale(gov.scale);
 *   // after load / restart / resize:
 *   gov.reset();
 *   // quality setting changed (a different cost profile): gov.reset(true)
 *
 * Frames are judged by their mean frame time, in windows of WINDOW active frames
 * or, on a device too slow for that, of WINDOW_MS. A window goes on across a
 * restart, so short runs cannot hide a slow device. A lone frame over HITCH_MS
 * (tab switch, cache paint) is left out; HITCH_RUN of them in a row are what the
 * device can do. Each window over SLOW_MS steps the scale down one level. Frame
 * times are vsync-quantized, so a single step often shows no gain; only when the
 * lowest level is reached still slow and no more than MIN_GAIN faster than
 * where the descent started does it conclude that resolution is not the
 * bottleneck (e.g. iOS Low Power Mode's 30 fps cap), go back up and hold off
 * for a while. After FAST_WINDOWS consecutive windows under FAST_MS it tries
 * one level up, and backs off exponentially when that brings the slowness back.
 */

/** Render scales, best first (fill cost goes with the square). */
const LEVELS = [1, 0.85, 0.72, 0.6];
/** Active frames per judged window (~1.5 s at 60 Hz). */
const WINDOW = 90;
/** A slower device closes its window after this much play (90 frames at 30 fps), given a few frames to average (ms). */
const WINDOW_MS = 3000;
const WINDOW_MIN_FRAMES = 4;
/** Frames slower than this are hitches (ms), unless this many come in a row. */
const HITCH_MS = 250;
const HITCH_RUN = 3;
/** No single frame counts for more (ms). */
const FRAME_MAX_MS = 1000;
/** A window whose mean frame time exceeds this is too slow (60 Hz budget + 15%). */
const SLOW_MS = 19.2;
/** A window under this counts toward stepping back up (60 Hz budget + 3%). */
const FAST_MS = 17.2;
const FAST_WINDOWS = 5;
/** A step down must cut the mean frame time by at least this fraction to be kept. */
const MIN_GAIN = 0.08;
/** Hold-offs in windows (~1.5 s each), doubling on each repeat. */
const HOLD_DOWN_MIN = 40;
const HOLD_DOWN_MAX = 640;
const HOLD_UP_MIN = 20;
const HOLD_UP_MAX = 320;
/** Play time left out after reset(): caches warm up, the camera jumps (ms). */
const GRACE_MS = 1500;

export class ResolutionGovernor {
  private level = 0;
  private sum = 0;
  private n = 0;
  private grace = GRACE_MS;
  /** Frames over HITCH_MS in a row. */
  private longRun = 0;
  private fastRun = 0;
  /** Mean frame time and level where the current descent started (NaN: none). */
  private descentMean = NaN;
  private descentLevel = 0;
  /** Last step was up and has not proven itself yet. */
  private probingUp = false;
  private holdDown = 0;
  private holdUp = 0;
  private upBackoff = HOLD_UP_MIN;
  private downBackoff = HOLD_DOWN_MIN;
  private slowAtBottom = false;
  /** Mean frame time of the last judged window in ms (NaN: none since the last full reset). */
  mean = NaN;
  /** `mean` of the window before that one. */
  private meanBefore = NaN;
  /** The last frame fed was measured: not idle, a lone hitch or warm-up. */
  counted = false;
  /** Lowering the resolution was tried and changed nothing: geometry, draw calls or a frame-rate cap set the pace. */
  unresponsive = false;

  constructor(private readonly levels: readonly number[] = LEVELS) {}

  /** Current render scale. */
  get scale(): number {
    return this.levels[this.level];
  }

  /**
   * True while the lowest scale is in use and frames are still too slow: a
   * cue to suggest the 'low' quality setting (resolution alone is not enough).
   */
  get struggling(): boolean {
    return this.slowAtBottom;
  }

  /** Mean frame time of the better of the last two judged windows in ms (NaN: fewer than two since the last full reset). */
  get sustained(): number {
    return Math.min(this.mean, this.meanBefore);
  }

  /**
   * Leave the next moments out (after load, restart or resize); what was measured
   * before stays. `full` forgets everything and returns to full resolution (the
   * detail changed: a different cost profile).
   */
  reset(full = false): void {
    this.grace = GRACE_MS;
    if (full) {
      this.level = 0;
      this.holdDown = 0;
      this.holdUp = 0;
      this.upBackoff = HOLD_UP_MIN;
      this.downBackoff = HOLD_DOWN_MIN;
      this.slowAtBottom = false;
      this.mean = this.meanBefore = NaN;
      this.unresponsive = false;
      this.sum = 0;
      this.n = 0;
      this.fastRun = 0;
      this.descentMean = NaN;
      this.probingUp = false;
    }
  }

  /**
   * Feed one frame. `active`: the game is being played (not paused, hidden or
   * on a menu); other frames are ignored. Returns true when `scale` changed.
   */
  update(dtMs: number, active: boolean): boolean {
    this.counted = false;
    if (!active || !(dtMs > 0)) return false;
    this.longRun = dtMs > HITCH_MS ? this.longRun + 1 : 0;
    if (this.longRun > 0 && this.longRun < HITCH_RUN) return false;
    const ms = Math.min(dtMs, FRAME_MAX_MS);
    if (this.grace > 0) {
      this.grace -= ms;
      return false;
    }
    this.counted = true;
    this.sum += ms;
    this.n++;
    if (this.n < WINDOW && (this.sum < WINDOW_MS || this.n < WINDOW_MIN_FRAMES)) return false;
    const mean = this.sum / this.n;
    this.sum = 0;
    this.n = 0;
    if (this.holdDown > 0) this.holdDown--;
    if (this.holdUp > 0) this.holdUp--;
    return this.judge(mean);
  }

  private judge(mean: number): boolean {
    const last = this.levels.length - 1;
    this.meanBefore = this.mean;
    this.mean = mean;
    this.slowAtBottom = mean > SLOW_MS && this.level === last;
    if (mean > SLOW_MS) {
      this.fastRun = 0;
      if (this.probingUp) {
        // The step up brought the slowness back: return and wait longer next time.
        this.probingUp = false;
        this.level++;
        this.holdUp = this.upBackoff;
        this.upBackoff = Math.min(HOLD_UP_MAX, this.upBackoff * 2);
        return true;
      }
      if (this.holdDown > 0) return false;
      if (this.descentMean !== this.descentMean) {
        // The better of two slow windows: a few hitches in this one must not pass for a gain later.
        this.descentMean = this.sustained > SLOW_MS ? this.sustained : mean;
        this.descentLevel = this.level;
      }
      if (this.level < last) {
        this.level++;
        return true;
      }
      // At the bottom and still slow: keep it only if it helped at all.
      const helped = mean < this.descentMean * (1 - MIN_GAIN);
      const from = this.descentLevel;
      this.descentMean = NaN;
      if (helped) return false;
      this.unresponsive = true;
      this.slowAtBottom = false;
      this.holdDown = this.downBackoff;
      this.downBackoff = Math.min(HOLD_DOWN_MAX, this.downBackoff * 2);
      if (this.level === from) return false;
      this.level = from;
      return true;
    }
    this.descentMean = NaN;
    if (this.probingUp) {
      this.probingUp = false;
      this.upBackoff = HOLD_UP_MIN;
    }
    if (mean < FAST_MS) this.fastRun++;
    else this.fastRun = 0;
    if (this.fastRun >= FAST_WINDOWS && this.level > 0 && this.holdUp === 0) {
      this.fastRun = 0;
      this.level--;
      this.probingUp = true;
      return true;
    }
    return false;
  }
}

/** What is drawn: the 3D city in full or reduced detail, the 2D city, or the 2D city without WebGL. */
export type Detail = "high" | "low" | "flat" | "canvas";

/** Play time spent too slow at the lowest resolution before the detail goes down (ms). */
const STRUGGLE_MS = 4000;
/** Slower than a 30 fps cap can explain. */
const NOT_A_CAP_MS = 36;
/** Slower than this the game is unplayable: do not wait for the end of the run. */
const CRAWL_MS = 45;
/** Two windows in a row over this crawl even at the lowest resolution: skip the steps in between. */
const HOPELESS_MS = 90;
/** "low" must cut the frame time by at least this fraction to be kept. */
const LOW_GAIN = 0.08;

/**
 * Decides when resolution is not enough and the detail has to go down, one step at a time: high, low, flat, canvas
 * (a device far too slow goes to flat at once). A step costs a hitch and changes the look, so it is only `wanted`
 * here; the game takes it between two runs, or at once when `urgent`. "low" is on trial: where it is no faster than
 * "high" was (a device capped at 30 fps by its battery saver), the full picture comes back and stays.
 */
export class DetailGovernor {
  /** The step to take, or null. */
  wanted: Detail | null = null;
  urgent = false;
  private slowMs = 0;
  /** Mean frame time on "high" while "low" is on trial (NaN: no trial). */
  private before = NaN;
  private lowUseless = false;
  /** The last step taken led below "high". */
  private lowered = false;
  private proven = false;

  /**
   * The step below "high" taken in this session has been measured and stays: worth remembering for the next
   * visit. Never true for a detail the session started with, so a remembered one still expires.
   */
  get settled(): boolean {
    return this.proven && this.wanted === null;
  }

  /** After every frame of play, with the resolution governor already fed. */
  update(dtMs: number, detail: Detail, res: ResolutionGovernor): void {
    const measured = res.mean === res.mean;
    if (detail === "canvas") {
      this.proven = this.lowered && measured;
      return;
    }
    if (res.sustained > HOPELESS_MS) this.wanted = detail === "flat" ? "canvas" : "flat";
    if (this.wanted) {
      this.urgent = res.mean > CRAWL_MS;
      return;
    }
    if (detail === "flat") {
      this.proven = this.lowered && measured;
      if (res.sustained > CRAWL_MS && (res.struggling || res.unresponsive)) this.want("canvas", res);
      return;
    }
    if (!res.struggling) this.slowMs = 0;
    else if (res.counted) this.slowMs += Math.min(dtMs, FRAME_MAX_MS);
    const struggled = this.slowMs >= STRUGGLE_MS;
    if (detail === "high") {
      // Where "low" was no faster once, only a crawl makes it worth another try.
      if (!struggled && !(res.unresponsive && (!this.lowUseless || res.sustained > CRAWL_MS))) return;
      this.before = this.lowUseless ? NaN : res.sustained;
      this.want("low", res);
      return;
    }
    if (!measured) return;
    if (this.before === this.before) {
      const gained = res.mean < this.before * (1 - LOW_GAIN);
      this.before = NaN;
      if (!gained && res.mean < NOT_A_CAP_MS) {
        this.lowUseless = true;
        this.want("high", res);
        return;
      }
    }
    this.proven = this.lowered;
    // Two windows, not one: a few hitches must not cost a device capped at 30 fps its 3D city.
    if (struggled || (res.unresponsive && res.sustained > NOT_A_CAP_MS)) this.want("flat", res);
  }

  /** The step was taken (and `ResolutionGovernor.reset(true)` called: what comes next has another cost). */
  taken(): void {
    this.lowered = this.wanted !== null && this.wanted !== "high";
    this.proven = false;
    this.wanted = null;
    this.urgent = false;
    this.slowMs = 0;
  }

  /** The player chose a quality: start over. */
  reset(): void {
    this.wanted = null;
    this.taken();
    this.before = NaN;
    this.lowUseless = false;
  }

  private want(d: Detail, res: ResolutionGovernor): void {
    this.wanted = d;
    this.urgent = res.mean > CRAWL_MS;
  }
}
