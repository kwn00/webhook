/**
 * The grapple: an energy cable from the rope hand to the hook.
 *
 *   - hot core over a soft primary halo, drawn as two ribbons through the
 *     same displaced points
 *   - shoots out over SHOOT_TIME on `fire`; a travelling wave on `attach`
 *     that damps out; a slight sag when the runner outruns the reel; beads
 *     of light running down to the hand while the rope reels in
 *   - `miss`: flicks out and whips back; `release`: retracts to the hand
 *   - ledge zip: accent colour, dashes racing to the roof edge, fast pulses
 *   - a three-pronged claw with a flickering spark at the end
 *
 * Pure batch drawing, no GL objects; all scratch is preallocated.
 */
import { HOOK_RANGE } from "@/game/constants";
import type { SpriteBatch } from "../core/batch";

/** The rope takes this long to reach the hook after firing. */
const SHOOT_TIME = 0.08;
const MISS_TIME = 0.24;
const RETRACT_TIME = 0.13;
const MAX_POINTS = 40;
const TAU = Math.PI * 2;

export class Rope {
  /** End of the rope as drawn this frame (for the hook light); valid when `visible`. */
  tipX = 0;
  tipY = 0;
  visible = false;
  /** 0..1 light at the claw: 1 once it bit, brighter for a moment after the attach. */
  glow = 0;

  private fireAt = -10;
  /** Time of the last `fire`: becomes `fireAt` when that shot bites somewhere new. */
  private shotAt = -10;
  private attachAt = -10;
  private attachPow = 0;
  private missAt = -10;
  private missDX = 1;
  private missDY = 0;
  private releaseAt = -10;
  private relX = 0;
  private relY = 0;
  private slack = 0;
  private readonly px = new Float32Array(MAX_POINTS);
  private readonly py = new Float32Array(MAX_POINTS);
  private readonly pw = new Float32Array(MAX_POINTS);

  reset(): void {
    this.fireAt = this.shotAt = this.attachAt = this.missAt = this.releaseAt = -10;
    this.slack = 0;
    this.visible = false;
  }

  fire(t: number): void {
    this.shotAt = t;
  }

  /**
   * The hook bit at (hookX, hookY). Letting go and catching the same spot again
   * within a moment (tapping the button) keeps the cable as it is: no new shot, no new snap.
   */
  attach(t: number, power: number, hookX: number, hookY: number): void {
    const dx = hookX - this.relX;
    const dy = hookY - this.relY;
    const again = t - this.releaseAt < 0.2 && dx * dx + dy * dy < 40 * 40;
    if (!again) {
      this.fireAt = this.shotAt;
      this.attachAt = t;
      this.attachPow = power;
    }
    this.releaseAt = -10;
  }

  miss(t: number, dx: number, dy: number): void {
    const l = Math.sqrt(dx * dx + dy * dy) || 1;
    this.missAt = t;
    this.missDX = dx / l;
    this.missDY = dy / l;
  }

  release(t: number, hookX: number, hookY: number): void {
    this.releaseAt = t;
    this.relX = hookX;
    this.relY = hookY;
  }

  /** Track how slack the rope is: it sags when the runner closes on the hook faster than the reel takes it in. */
  update(dt: number, hooked: boolean, ledge: boolean, x: number, y: number, vx: number, vy: number, hookX: number, hookY: number): void {
    let target = 0;
    if (hooked && !ledge) {
      const dx = hookX - x;
      const dy = hookY - y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const closing = (vx * dx + vy * dy) / d;
      target = Math.min(1, Math.max(0, (closing - 240) / 520));
    }
    this.slack += (target - this.slack) * (1 - Math.exp(-dt * 9));
  }

  /**
   * @param hx,hy   the rope hand (world)
   * @param hair    one CSS px in world units
   * @param primary / accent / hot  0xRRGGBB
   */
  draw(b: SpriteBatch, t: number, hx: number, hy: number, hooked: boolean, ledge: boolean, hookX: number, hookY: number, hair: number, primary: number, accent: number, hot: number): void {
    this.visible = false;
    this.glow = 0;
    if (hooked) {
      const age = t - this.fireAt;
      let k = 1;
      if (age >= 0 && age < SHOOT_TIME) {
        const u = 1 - age / SHOOT_TIME;
        k = 1 - u * u;
      }
      const tx = hx + (hookX - hx) * k;
      const ty = hy + (hookY - hy) * k;
      const wAge = t - this.attachAt;
      // The snap: a wave runs down the rope from the hook and dies away.
      let wave = wAge >= 0 && wAge < 0.7 ? (2.5 + 4.5 * this.attachPow) * Math.exp(-wAge * 10) : 0;
      if (k < 1) wave += 5 * (1 - k);
      const bite = wAge >= 0 ? Math.exp(-wAge * 11) : 0;
      if (ledge) {
        this.cable(b, t, hx, hy, tx, ty, hair, accent, hot, wave * 0.5, wAge * 40, 0, 0, 1, 0.75);
        // Dashes race to the roof edge; three fast pulses overtake them.
        b.mode(3.4, 0, 0);
        const w = Math.max(2.2, hair * 2.6);
        b.dashedLine(hx, hy, tx, ty, w, w * 3.2, w * 2.6, -t * w * 95, accent, 1);
        for (let j = 0; j < 3; j++) {
          const s = (t * 3.6 + j / 3) % 1;
          const qx = hx + (tx - hx) * s;
          const qy = hy + (ty - hy) * s;
          b.mode(1, 1, 0);
          b.glow(qx, qy, w * 5, accent, 0.8 * (1 - s * 0.5));
          b.mode(4.5, 0, 0);
          b.circle(qx, qy, w * 0.75, hot, 1);
        }
        this.claw(b, t, hx, hy, tx, ty, hair, accent, hot, k >= 1, 1);
      } else {
        this.cable(b, t, hx, hy, tx, ty, hair, primary, hot, wave, wAge * 34, this.slack, 1, 1, 1);
        this.claw(b, t, hx, hy, tx, ty, hair, primary, hot, k >= 1, 1);
      }
      this.tipX = tx;
      this.tipY = ty;
      this.visible = true;
      this.glow = k * (1 + 1.6 * bite);
      return;
    }
    const ra = (t - this.releaseAt) / RETRACT_TIME;
    if (ra >= 0 && ra < 1) {
      // Let go: the cable whips back into the hand.
      const k = (1 - ra) * (1 - ra);
      const tx = hx + (this.relX - hx) * k;
      const ty = hy + (this.relY - hy) * k;
      this.cable(b, t, hx, hy, tx, ty, hair, primary, hot, 12 * ra, t * 40, 0.4 * ra, 0, 1 - ra * 0.6, 1);
      this.claw(b, t, hx, hy, tx, ty, hair, primary, hot, false, 1 - ra * 0.5);
      this.tipX = tx;
      this.tipY = ty;
      this.visible = true;
      this.glow = 0.6 * (1 - ra);
    }
    const mu = (t - this.missAt) / MISS_TIME;
    if (mu >= 0 && mu < 1) {
      // A miss: the hook flicks out, finds nothing and snaps back.
      const len = HOOK_RANGE * 0.5 * Math.sin(Math.PI * Math.min(1, mu * 1.25));
      const tx = hx + this.missDX * len;
      const ty = hy + this.missDY * len;
      const a = 1 - mu * mu;
      this.cable(b, t, hx, hy, tx, ty, hair, primary, hot, 4 + 12 * mu, t * 44, 0.3 * mu, 0, a * 0.85, 0.8);
      this.claw(b, t, hx, hy, tx, ty, hair, primary, hot, false, a);
      this.tipX = tx;
      this.tipY = ty;
      this.visible = true;
      this.glow = 0.5 * a;
    }
  }

  /**
   * The cable between two points: displaced by a wave and a sag, as a soft
   * halo ribbon plus a hot core ribbon.
   *
   * @param wave    world units of travelling-wave amplitude
   * @param phase   phase of that wave (advance it to make it travel to the hand)
   * @param sag     0..1 slack
   * @param beads   0..1 strength of the reel pulses
   */
  private cable(
    b: SpriteBatch,
    t: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    hair: number,
    color: number,
    hot: number,
    wave: number,
    phase: number,
    sag: number,
    beads: number,
    alpha: number,
    weight: number,
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 2 || alpha <= 0) return;
    const nx = -dy / len;
    const ny = dx / len;
    const n = Math.max(6, Math.min(MAX_POINTS - 1, Math.ceil(len / 14)));
    const px = this.px;
    const py = this.py;
    const pw = this.pw;
    const amp = wave * Math.min(1, len / 240);
    const droop = sag * len * 0.07 * ny;
    for (let i = 0; i <= n; i++) {
      const s = i / n;
      const arch = Math.sin(Math.PI * s);
      const off = amp * arch * Math.sin(s * 7 + phase) + droop * 4 * s * (1 - s);
      px[i] = x0 + dx * s + nx * off;
      py[i] = y0 + dy * s + ny * off;
      // Beads of light running down the rope to the hand.
      let bead = Math.sin(TAU * ((s * len) / 190 + t * 2.2));
      bead = bead > 0 ? bead * bead * bead * bead * bead * bead : 0;
      pw[i] = bead * beads;
    }
    const core = Math.max(1.6, hair * 1.9) * weight;
    const halo = Math.max(12, hair * 10.5) * weight;
    b.mode(1, 1, 0);
    b.ribbonBegin(true, 2);
    for (let i = 0; i <= n; i++) b.ribbonPoint(px[i], py[i], halo * (1 + 0.6 * pw[i]), color, alpha * (0.27 + 0.3 * pw[i]));
    b.ribbonEnd();
    b.mode(3.3, 0, 0);
    b.ribbonBegin();
    for (let i = 0; i <= n; i++) b.ribbonPoint(px[i], py[i], core * (1 + 0.9 * pw[i]), pw[i] > 0.5 ? hot : color, alpha);
    b.ribbonEnd();
  }

  /** The hook head: three prongs (open in flight, splayed once it bit), a white core and a flickering spark. */
  private claw(b: SpriteBatch, t: number, x0: number, y0: number, x: number, y: number, hair: number, color: number, hot: number, gripping: boolean, alpha: number): void {
    let dx = x - x0;
    let dy = y - y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-3) return;
    dx /= len;
    dy /= len;
    const nx = -dy;
    const ny = dx;
    const u = Math.max(1, hair * 1.25);
    const flick = 0.75 + 0.25 * Math.sin(t * 47) * Math.sin(t * 29 + 1.3);
    b.mode(1, 1, 0);
    b.glow(x, y, u * 15 * flick, color, 0.85 * alpha);
    // Four-point flare.
    const fl = u * (13 + 5 * flick);
    b.glowLine(x - nx * fl, y - ny * fl, x + nx * fl, y + ny * fl, u * 4.5, hot, 0.8 * alpha, 3);
    b.glowLine(x - dx * fl * 0.6, y - dy * fl * 0.6, x + dx * fl * 0.6, y + dy * fl * 0.6, u * 4, hot, 0.6 * alpha, 3);
    b.mode(3.2, 0, 0);
    const w = u * 1.5;
    const open = gripping ? 4.6 : 3.2;
    const fwd = gripping ? -0.6 : 2.2;
    const bx = x - dx * u * 4.2;
    const by = y - dy * u * 4.2;
    b.line(bx, by, x + (dx * fwd + nx * open) * u, y + (dy * fwd + ny * open) * u, w, color, alpha);
    b.line(bx, by, x + (dx * fwd - nx * open) * u, y + (dy * fwd - ny * open) * u, w, color, alpha);
    b.line(bx - dx * u * 2, by - dy * u * 2, x, y, w * 1.25, color, alpha);
    b.mode(5, 0, 0);
    b.circle(x, y, u * 2, 0xffffff, alpha);
  }
}
