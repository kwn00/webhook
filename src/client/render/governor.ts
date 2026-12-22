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
 * Frames are judged in windows of WINDOW active frames by their mean frame
 * time (hitches over HITCH_MS, e.g. tab switches or cache paints, are left
 * out). Each window over SLOW_MS steps the scale down one level. Frame times
 * are vsync-quantized, so a single step often shows no gain; only when the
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
/** Frames slower than this are hitches, not steady-state cost (ms). */
const HITCH_MS = 250;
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
/** Windows ignored after reset() (cache warm-up after load or restart). */
const GRACE = 1;

export class ResolutionGovernor {
  private level = 0;
  private sum = 0;
  private n = 0;
  private grace = GRACE;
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

  /**
   * Forget the current window (after load, restart or resize). `full` also
   * returns to full resolution and clears the back-offs (quality setting changed).
   */
  reset(full = false): void {
    if (full) {
      this.level = 0;
      this.holdDown = 0;
      this.holdUp = 0;
      this.upBackoff = HOLD_UP_MIN;
      this.downBackoff = HOLD_DOWN_MIN;
      this.slowAtBottom = false;
      this.mean = NaN;
      this.unresponsive = false;
    }
    this.sum = 0;
    this.n = 0;
    this.grace = GRACE;
    this.fastRun = 0;
    // A descent goes on after a restart: forgetting where it began would make a 30 fps cap look like a slow device.
    if (this.level === 0) this.descentMean = NaN;
    if (this.level < this.levels.length - 1) this.slowAtBottom = false;
    this.probingUp = false;
  }

  /**
   * Feed one frame. `active`: the game is being played (not paused, hidden or
   * on a menu); other frames are ignored. Returns true when `scale` changed.
   */
  update(dtMs: number, active: boolean): boolean {
    if (!active || !(dtMs > 0) || dtMs > HITCH_MS) return false;
    this.sum += dtMs;
    this.n++;
    if (this.n < WINDOW) return false;
    const mean = this.sum / this.n;
    this.sum = 0;
    this.n = 0;
    if (this.holdDown > 0) this.holdDown--;
    if (this.holdUp > 0) this.holdUp--;
    if (this.grace > 0) {
      this.grace--;
      return false;
    }
    return this.judge(mean);
  }

  private judge(mean: number): boolean {
    const last = this.levels.length - 1;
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
        this.descentMean = mean;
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

/** What is drawn: the 3D city in full or reduced detail, or the 2D city. */
export type Detail = "high" | "low" | "flat";

/** Play time spent too slow at the lowest resolution before the detail goes down (ms). */
const STRUGGLE_MS = 4000;
/** Slower than a 30 fps cap can explain: on "low" this gives the 3D city up. */
const NOT_A_CAP_MS = 36;
/** Slower than this the game is unplayable: do not wait for the end of the run. */
const CRAWL_MS = 45;
/** "low" must cut the frame time by at least this fraction to be kept. */
const LOW_GAIN = 0.08;

/**
 * Decides when resolution is not enough and the detail has to go down, one step at a time: high, low, flat.
 * A step costs a hitch and changes the look, so it is only `wanted` here; the game takes it between two runs,
 * or at once when `urgent`. "low" is on trial: where it is no faster than "high" was (a device capped at 30 fps
 * by its battery saver), the full picture comes back and stays.
 */
export class DetailGovernor {
  /** The step to take, or null. */
  wanted: Detail | null = null;
  urgent = false;
  private slowMs = 0;
  /** Mean frame time on "high" while "low" is on trial (NaN: no trial). */
  private before = NaN;
  private lowUseless = false;

  /** After every frame of play, with the resolution governor already fed. */
  update(dtMs: number, detail: Detail, res: ResolutionGovernor): void {
    if (detail === "flat" || this.wanted) {
      this.urgent = this.wanted !== null && res.mean > CRAWL_MS;
      return;
    }
    this.slowMs = res.struggling ? this.slowMs + Math.min(dtMs, 100) : 0;
    const struggled = this.slowMs >= STRUGGLE_MS;
    if (detail === "high") {
      if (!struggled && !(res.unresponsive && !this.lowUseless)) return;
      this.before = this.lowUseless ? NaN : res.mean;
      this.want("low", res);
      return;
    }
    if (this.before === this.before && res.mean === res.mean) {
      const gained = res.mean < this.before * (1 - LOW_GAIN);
      this.before = NaN;
      if (!gained && res.mean < NOT_A_CAP_MS) {
        this.lowUseless = true;
        this.want("high", res);
        return;
      }
    }
    if (struggled || (res.unresponsive && res.mean > NOT_A_CAP_MS)) this.want("flat", res);
  }

  /** The step was taken. */
  taken(): void {
    this.wanted = null;
    this.urgent = false;
    this.slowMs = 0;
  }

  /** The player chose a quality: start over. */
  reset(): void {
    this.taken();
    this.before = NaN;
    this.lowUseless = false;
  }

  private want(d: Detail, res: ResolutionGovernor): void {
    this.wanted = d;
    this.urgent = res.mean > CRAWL_MS;
  }
}
