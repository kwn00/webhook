/**
 * Canvas painters for the course props' atlas sprites. Painted once per level
 * (the atlas is reset before `setLevel`); everything is in world units with
 * the origin at the top-left of the sprite box.
 *
 * Two families:
 *   - lit pieces (drone hull, finish header) are painted with `*Lit` albedos
 *     and drawn with `batch.lit(...)`, so the scene's neon tints them;
 *   - emissive pieces (trim, status ring, lock brackets, lettering) are
 *     painted white and tinted + driven hot by the batch.
 */
import { FONT_STACK } from "../../text";
import type { GLTheme, Rgb } from "../theme";
import { mixHex } from "../theme";

type G = CanvasRenderingContext2D;

export const DRONE_W = 80;
export const DRONE_H = 38;
/** Hook point (the eye) inside the drone sprite box. */
export const DRONE_CX = 40;
export const DRONE_CY = 19;
/** Rotor hubs relative to the hook point. */
export const ROTOR_X = 25;
export const ROTOR_Y = -12.5;
/** Lens of the scanner under the hull, relative to the hook point. */
export const BELLY_Y = 9;

export const STATUS_SIZE = 64;
export const BRACKET_SIZE = 96;

/** Height of the finish header; its width is fitted to the level (see `Props.setLevel`). */
export const HEADER_H = 96;

export const LABEL_W = 112;
export const LABEL_H = 50;


export function css(hex: number): string {
  return `#${(hex & 0xffffff).toString(16).padStart(6, "0")}`;
}

function shade(c: Rgb, towards: number, t: number): string {
  return css(mixHex(c.hex, towards, t));
}

/** The quad-rotor's unlit-looking parts: hull, arms, nacelles, skids. Painted with lit albedos. */
export function paintDroneBody(g: G, th: GLTheme): void {
  g.translate(DRONE_CX, DRONE_CY);
  g.lineJoin = "round";
  g.lineCap = "round";
  // Display colours, not lit albedos: the drone always sits in its own light, which lifts and tints them.
  const hi = shade(th.metal, 0xffffff, 0.2);
  const mid = shade(th.metalDark, th.metal.hex, 0.55);
  const dark = css(th.metalDark.hex);
  const deep = shade(th.metalDark, 0x000000, 0.5);

  // Skids.
  g.strokeStyle = dark;
  g.lineWidth = 1.5;
  g.beginPath();
  for (const s of [-1, 1]) {
    g.moveTo(s * 7, 6);
    g.lineTo(s * 12.5, 13);
    g.moveTo(s * 9, 13.4);
    g.lineTo(s * 17, 13.4);
  }
  g.stroke();

  // Arms out to the nacelles, with a lighter top edge.
  for (const s of [-1, 1]) {
    g.strokeStyle = dark;
    g.lineWidth = 3.4;
    g.beginPath();
    g.moveTo(s * 10, -2.5);
    g.lineTo(s * ROTOR_X, -6.5);
    g.stroke();
    g.strokeStyle = mid;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(s * 10, -3.8);
    g.lineTo(s * ROTOR_X, -7.8);
    g.stroke();
  }

  // Nacelles and rotor masts.
  for (const s of [-1, 1]) {
    const x = s * ROTOR_X;
    g.fillStyle = dark;
    g.beginPath();
    g.roundRect(x - 5, -9.5, 10, 6.5, 2.2);
    g.fill();
    g.fillStyle = mid;
    g.fillRect(x - 4, -9.5, 8, 1.3);
    g.fillStyle = hi;
    g.fillRect(x - 0.8, ROTOR_Y - 0.5, 1.6, 3.6);
    g.fillStyle = deep;
    g.fillRect(x - 3, -5.4, 6, 1.4);
  }

  // Antenna and dorsal block.
  g.strokeStyle = mid;
  g.lineWidth = 0.9;
  g.beginPath();
  g.moveTo(5, -7);
  g.lineTo(9, -15);
  g.stroke();
  g.fillStyle = dark;
  g.beginPath();
  g.roundRect(-5, -9.6, 10, 4.4, 1.4);
  g.fill();

  // Hull: a faceted lozenge, lighter on top.
  const hull = g.createLinearGradient(0, -7, 0, 8);
  hull.addColorStop(0, mid);
  hull.addColorStop(0.45, dark);
  hull.addColorStop(1, deep);
  g.fillStyle = hull;
  g.beginPath();
  g.moveTo(-16, 0.5);
  g.lineTo(-10.5, -6.5);
  g.lineTo(10.5, -6.5);
  g.lineTo(16, 0.5);
  g.lineTo(9.5, 7.5);
  g.lineTo(-9.5, 7.5);
  g.closePath();
  g.fill();
  g.strokeStyle = hi;
  g.lineWidth = 0.8;
  g.beginPath();
  g.moveTo(-15, -0.4);
  g.lineTo(-10.2, -6.3);
  g.lineTo(10.2, -6.3);
  g.lineTo(15, -0.4);
  g.stroke();
  // Panel seams.
  g.strokeStyle = deep;
  g.lineWidth = 0.7;
  g.beginPath();
  g.moveTo(-8.5, -6);
  g.lineTo(-11, 6.5);
  g.moveTo(8.5, -6);
  g.lineTo(11, 6.5);
  g.stroke();

  // Scanner gimbal under the hull, and the socket of the eye.
  g.fillStyle = dark;
  g.beginPath();
  g.moveTo(-5.5, 7);
  g.lineTo(5.5, 7);
  g.lineTo(3.2, BELLY_Y + 1.6);
  g.lineTo(-3.2, BELLY_Y + 1.6);
  g.closePath();
  g.fill();
  g.fillStyle = "#020308";
  g.beginPath();
  g.arc(0, 0, 6, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = hi;
  g.lineWidth = 0.9;
  g.stroke();
}

/** The drone's neon: belt lines, nacelle bars, tip lights. White; tint with `secondary`. */
export function paintDroneTrim(g: G): void {
  g.translate(DRONE_CX, DRONE_CY);
  g.lineCap = "round";
  g.lineJoin = "round";
  g.strokeStyle = "#ffffff";
  g.fillStyle = "#ffffff";
  g.lineWidth = 1.3;
  g.beginPath();
  for (const s of [-1, 1]) {
    // Belt along the hull's waist, kinked up towards the nose.
    g.moveTo(s * 7.6, 1.2);
    g.lineTo(s * 12.2, 1.2);
    g.lineTo(s * 14.6, -1.2);
    // Lower chine.
    g.moveTo(s * 7, 5.6);
    g.lineTo(s * 9.6, 5.6);
    // Nacelle bar.
    g.moveTo(s * (ROTOR_X - 3.2), -6.3);
    g.lineTo(s * (ROTOR_X + 3.2), -6.3);
  }
  g.stroke();
  // Tip lights: nacelle ends, antenna, skid feet.
  for (const s of [-1, 1]) {
    g.beginPath();
    g.arc(s * (ROTOR_X + 5.6), -6.3, 1.25, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.arc(s * 17, 13.4, 0.9, 0, Math.PI * 2);
    g.fill();
  }
  g.beginPath();
  g.arc(9, -15, 1.1, 0, Math.PI * 2);
  g.fill();
  g.fillRect(-3, -8.2, 6, 1.1);
}

/** Status ring: three arcs with end ticks, to be spun around the eye. White. */
export function paintStatusRing(g: G): void {
  const c = STATUS_SIZE / 2;
  g.translate(c, c);
  g.strokeStyle = "#ffffff";
  g.lineCap = "butt";
  const r = 24;
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(0, 0, r, a + 0.2, a + Math.PI * 2 / 3 - 0.2);
    g.stroke();
    // A fine inner arc trailing each segment.
    g.lineWidth = 0.8;
    g.beginPath();
    g.arc(0, 0, r - 4, a + 0.5, a + 1.25);
    g.stroke();
    // Tick at the head of the segment.
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(Math.cos(a + 0.2) * (r - 3), Math.sin(a + 0.2) * (r - 3));
    g.lineTo(Math.cos(a + 0.2) * (r + 4), Math.sin(a + 0.2) * (r + 4));
    g.stroke();
  }
}

/** Lock-on brackets: four corners and four aiming ticks. White. */
export function paintBrackets(g: G): void {
  const c = BRACKET_SIZE / 2;
  g.translate(c, c);
  g.strokeStyle = "#ffffff";
  g.lineWidth = 1.9;
  g.lineCap = "square";
  g.lineJoin = "miter";
  const o = 40;
  const l = 11;
  g.beginPath();
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      g.moveTo(sx * o, sy * (o - l));
      g.lineTo(sx * o, sy * o);
      g.lineTo(sx * (o - l), sy * o);
    }
  }
  g.stroke();
  g.lineWidth = 1.1;
  g.beginPath();
  for (const s of [-1, 1]) {
    g.moveTo(s * (o + 3), 0);
    g.lineTo(s * (o - 7), 0);
    g.moveTo(0, s * (o + 3));
    g.lineTo(0, s * (o - 7));
  }
  g.stroke();
}

/** Where the lettering sits inside a header `w` wide (shared by the header painters). */
const SIGN_MAX_W = 330;
const SIGN_Y = 12;
const SIGN_H = 50;
const CHECK = 11;
const CHECK_Y = SIGN_Y + SIGN_H + 5;

function signWidth(w: number): number {
  // A whole number of checks, so the band ends on a full square.
  return Math.floor(Math.min(SIGN_MAX_W, w - 60) / (CHECK * 2)) * CHECK * 2;
}

/** Finish header, lit part: a truss beam carrying a dark sign panel. Display colours: its own neon lights it. */
export function paintHeaderBody(g: G, th: GLTheme, w: number): void {
  const mid = shade(th.metalDark, th.metal.hex, 0.6);
  const dark = css(th.metalDark.hex);
  const deep = shade(th.metalDark, 0x000000, 0.55);
  const h = HEADER_H;
  const sw = signWidth(w);
  const sx = (w - sw) / 2;
  // Beam with chamfered ends.
  const body = g.createLinearGradient(0, 0, 0, h);
  body.addColorStop(0, mid);
  body.addColorStop(0.1, dark);
  body.addColorStop(1, deep);
  g.fillStyle = body;
  g.beginPath();
  g.moveTo(14, 2);
  g.lineTo(w - 14, 2);
  g.lineTo(w - 2, 16);
  g.lineTo(w - 2, h - 14);
  g.lineTo(w - 16, h - 2);
  g.lineTo(16, h - 2);
  g.lineTo(2, h - 14);
  g.lineTo(2, 16);
  g.closePath();
  g.fill();
  // Truss diagonals in the margins beside the sign.
  g.strokeStyle = mid;
  g.lineWidth = 1.6;
  g.beginPath();
  const margin = sx - 12;
  const bays = Math.max(1, Math.round(margin / 26));
  const bay = margin / bays;
  for (let side = 0; side < 2; side++) {
    const x0 = side === 0 ? 6 : w - 6 - margin;
    for (let k = 0; k < bays; k++) {
      const x = x0 + k * bay;
      g.moveTo(x + 2, 16);
      g.lineTo(x + bay - 2, h - 16);
      g.moveTo(x + bay - 2, 16);
      g.lineTo(x + 2, h - 16);
      g.moveTo(x + bay, 12);
      g.lineTo(x + bay, h - 12);
    }
  }
  g.stroke();
  // Sign panel and the checker band's bed.
  g.fillStyle = "#020207";
  g.fillRect(sx - 4, SIGN_Y - 4, sw + 8, SIGN_H + 8);
  g.fillRect(sx - 4, CHECK_Y - 2, sw + 8, CHECK * 2 + 4);
  // Rivets.
  g.fillStyle = mid;
  for (let x = 24; x < w - 20; x += 36) {
    g.fillRect(x, 5, 2, 2);
    g.fillRect(x, h - 7, 2, 2);
  }
}

/**
 * Finish header, emissive part: "FINISH" in tube letters (`text` colour), the
 * sign's outline and the checker band (`trim` colour). Painted in its final
 * colours; the batch only drives it hot.
 */
export function paintHeaderNeon(g: G, w: number, text: string, trim: string): void {
  const sw = signWidth(w);
  const sx = (w - sw) / 2;
  g.strokeStyle = trim;
  g.lineWidth = 1.6;
  g.strokeRect(sx - 4, SIGN_Y - 4, sw + 8, SIGN_H + 8);
  g.fillStyle = trim;
  let k = 0;
  for (let x = sx; x < sx + sw - 0.5; x += CHECK, k++) g.fillRect(x, CHECK_Y + (k % 2) * CHECK, CHECK, CHECK);

  g.font = `900 46px ${FONT_STACK}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  const cx = w / 2;
  const cy = SIGN_Y + SIGN_H / 2 + 2;
  // Letter-spaced by hand so every browser agrees.
  const word = "FINISH";
  const gap = 12;
  let total = -gap;
  for (const ch of word) total += g.measureText(ch).width + gap;
  const fit = Math.min(1, (sw - 24) / total);
  let x = cx - (total * fit) / 2;
  g.fillStyle = text;
  for (const ch of word) {
    const cw = g.measureText(ch).width * fit;
    g.save();
    g.translate(x + cw / 2, cy);
    g.scale(fit, 1);
    g.fillText(ch, 0, 0);
    g.restore();
    x += cw + gap * fit;
  }
}

/** Checkpoint holo tag ("CP1"): framed lettering. White; tint by state. */
export function paintCpLabel(g: G, text: string): void {
  const w = LABEL_W;
  const h = LABEL_H;
  g.strokeStyle = "#ffffff";
  g.fillStyle = "#ffffff";
  // Corner brackets.
  g.lineWidth = 2;
  g.lineCap = "square";
  const l = 9;
  g.beginPath();
  for (const sx of [0, 1]) {
    for (const sy of [0, 1]) {
      const x = sx ? w - 3 : 3;
      const y = sy ? h - 3 : 3;
      g.moveTo(x, y + (sy ? -l : l));
      g.lineTo(x, y);
      g.lineTo(x + (sx ? -l : l), y);
    }
  }
  g.stroke();
  // Thin rules above and below the lettering.
  g.globalAlpha = 0.55;
  g.fillRect(16, 7, w - 32, 1);
  g.fillRect(16, h - 8, w - 32, 1);
  g.globalAlpha = 1;
  g.font = `800 30px ${FONT_STACK}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, w / 2, h / 2 + 2);
}
