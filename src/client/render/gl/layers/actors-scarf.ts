/**
 * The courier's scarf: a chain of nodes simulated in world space (position
 * based, follow-the-leader constraints) with gravity, drag against the moving
 * air (`env.wind`) and a travelling flutter that grows with air speed. It
 * hangs and sways at rest, streams behind at speed and lies on the roof when
 * the runner stands on one.
 *
 * No GL here: `step` advances the chain, `draw` feeds one batch ribbon
 * (Catmull-Rom subdivided, so close-ups show a curve and not a polyline).
 * Everything is preallocated; nothing allocates per frame.
 */
import type { SpriteBatch } from "../core/batch";

/** World units/s^2: cloth is light, so less than the runner's gravity. */
const GRAVITY = 520;
/** 1/s: how fast a node takes the speed of the air around it. */
const DRAG = 9;
/** 0..1 per step: how strongly a segment follows the direction of the one before it. */
const STIFF = 0.22;
/** A jump of the anchor beyond this (respawn, restart) re-hangs the scarf instead of whipping it across the map. */
const TELEPORT = 260;

export class Scarf {
  readonly n: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  private readonly ox: Float32Array;
  private readonly oy: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private live = false;

  constructor(
    nodes: number,
    /** Rest length of one segment in world units. */
    readonly seg: number,
  ) {
    this.n = nodes;
    this.x = new Float32Array(nodes);
    this.y = new Float32Array(nodes);
    this.ox = new Float32Array(nodes);
    this.oy = new Float32Array(nodes);
    this.vx = new Float32Array(nodes);
    this.vy = new Float32Array(nodes);
  }

  /** Forget the motion: the next `step` hangs the scarf from its anchor. */
  reset(): void {
    this.live = false;
  }

  /**
   * @param ax,ay   anchor (the neck), world
   * @param wind    horizontal air speed, world units/s
   * @param back    -1 / +1: the side the scarf falls to at rest (behind the runner)
   * @param floorY  nodes never sink below this (the roof under a standing runner); Infinity in the air
   * @param phase   flutter phase offset, so two scarves never move in step
   */
  step(dt: number, t: number, ax: number, ay: number, wind: number, back: number, floorY: number, phase: number): void {
    const n = this.n;
    const x = this.x;
    const y = this.y;
    const seg = this.seg;
    const jx = ax - x[0];
    const jy = ay - y[0];
    if (!this.live || jx * jx + jy * jy > TELEPORT * TELEPORT) {
      for (let i = 0; i < n; i++) {
        x[i] = ax + back * i * seg * 0.35;
        y[i] = Math.min(floorY, ay + i * seg * 0.93);
        this.vx[i] = 0;
        this.vy[i] = 0;
      }
      this.live = true;
      return;
    }
    // dt = 0 (a held frame): no motion of its own, the cloth only follows the knot.
    const h = dt > 1 / 30 ? 1 / 30 : dt > 0 ? dt : 0;
    const vxs = this.vx;
    const vys = this.vy;
    const ox = this.ox;
    const oy = this.oy;
    if (h > 0) {
      const keep = Math.exp(-h * DRAG);
      for (let i = 1; i < n; i++) {
        let vx = vxs[i];
        let vy = vys[i];
        // Air speed past this node drives the flutter.
        const rx = vx - wind;
        let air = Math.sqrt(rx * rx + vy * vy);
        if (air > 1300) air = 1300;
        vx = wind + rx * keep + back * 430 * h;
        vy = vy * keep + GRAVITY * h;
        const sx = x[i] - x[i - 1];
        const sy = y[i] - y[i - 1];
        const u = i / (n - 1);
        const wave = Math.sin(t * (13 + air * 0.01) - i * 0.6 + phase) * (9 + air * 0.022) * u;
        ox[i] = x[i];
        oy[i] = y[i];
        x[i] += (vx - (sy / seg) * wave) * h;
        y[i] += (vy + (sx / seg) * wave) * h;
      }
    }
    x[0] = ax;
    y[0] = ay;
    const inv = h > 0 ? 1 / h : 0;
    for (let i = 1; i < n; i++) {
      if (i > 1 && h > 0) {
        // Bending stiffness: lean towards the line of the previous segment, so the cloth never crumples.
        x[i] += (2 * x[i - 1] - x[i - 2] - x[i]) * STIFF;
        y[i] += (2 * y[i - 1] - y[i - 2] - y[i]) * STIFF;
      }
      let dx = x[i] - x[i - 1];
      let dy = y[i] - y[i - 1];
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 1e-5) {
        const k = seg / d;
        dx *= k;
        dy *= k;
      } else {
        dx = 0;
        dy = seg;
      }
      x[i] = x[i - 1] + dx;
      y[i] = y[i - 1] + dy;
      if (y[i] > floorY) y[i] = floorY;
      if (h > 0) {
        vxs[i] = (x[i] - ox[i]) * inv;
        vys[i] = (y[i] - oy[i]) * inv;
      }
    }
  }

  /**
   * One ribbon from the neck to the tip. `colors` holds one 0xRRGGBB per node
   * (the gradient); width tapers from w0 to w1 with a slight swell after the knot.
   * The caller sets the batch mode (and passes `glow` for the soft underlay).
   */
  draw(b: SpriteBatch, w0: number, w1: number, colors: Uint32Array, alpha: number, glow: boolean, tailFade: number): void {
    const n = this.n;
    if (!this.live || n < 2 || alpha <= 0) return;
    const x = this.x;
    const y = this.y;
    b.ribbonBegin(glow, 2);
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const w = (w0 + (w1 - w0) * u) * (1 + 0.35 * Math.sin(Math.min(1, u * 3.2) * Math.PI));
      const a = alpha * (1 - tailFade * u * u);
      b.ribbonPoint(x[i], y[i], w, colors[i], a);
      if (i < n - 1) {
        // Catmull-Rom midpoint between node i and i + 1.
        const p0 = i > 0 ? i - 1 : i;
        const p3 = i + 2 < n ? i + 2 : i + 1;
        const mx = (-x[p0] + 9 * x[i] + 9 * x[i + 1] - x[p3]) * 0.0625;
        const my = (-y[p0] + 9 * y[i] + 9 * y[i + 1] - y[p3]) * 0.0625;
        const um = (i + 0.5) / (n - 1);
        const wm = (w0 + (w1 - w0) * um) * (1 + 0.35 * Math.sin(Math.min(1, um * 3.2) * Math.PI));
        b.ribbonPoint(mx, my, wm, colors[i], alpha * (1 - tailFade * um * um));
      }
    }
    b.ribbonEnd();
  }
}
