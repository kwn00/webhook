/**
 * The foreground's sprite sheet: out-of-focus silhouettes of things that pass
 * close to the lens (cable bundles, a gantry corner, antennas) and two steam
 * puffs, as one R8 coverage mask. Pure data, no GL: `foreground.ts` uploads it.
 *
 * Shapes are painted crisp with Canvas 2D, then blurred here (three box
 * passes, close to a gaussian) instead of with `ctx.filter`, which not every
 * browser has. Each one is painted with a margin and cropped after the blur,
 * so art that runs off a sprite edge (a cable going up out of the picture, a
 * mast coming from below) keeps its full strength right up to that edge.
 *
 * Sheet px are drawn at 2 CSS px (720p), so the blur reads as depth of field.
 */
import { tilingNoise } from "./weather-noise";

export const SHEET_W = 1024;
export const SHEET_H = 448;

/** Sprite rectangle in the sheet (px) and how much of it stays hidden beyond the screen edge it hangs from. */
export interface SheetSprite {
  x: number;
  y: number;
  w: number;
  h: number;
  hidden: number;
  /** Light positions inside the sprite (px): x, y pairs. */
  lights: Float32Array;
}

const MARGIN = 10;
const BLUR_RADIUS = 2;

/** A hanging cable: quadratic curve from (x0, y0) over the control point (cx, cy) to (x1, y1). */
type Cable = readonly [x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, width: number];

const CABLES_A: readonly Cable[] = [
  [28, -10, 330, 246, 612, -10, 6.5],
  [64, -10, 300, 168, 560, -10, 3.4],
  [10, -10, 350, 214, 634, -10, 2.8],
];
const CABLES_B: readonly Cable[] = [
  [40, -10, 250, 186, 590, -10, 5.5],
  [90, -10, 400, 150, 620, -10, 3.2],
];
/** Bulbs: cable index, position along it (0..1), drop wire length. */
const BULBS_A: readonly (readonly [number, number, number])[] = [
  [0, 0.27, 13],
  [0, 0.43, 19],
  [0, 0.58, 15],
  [0, 0.74, 21],
];
const BULBS_B: readonly (readonly [number, number, number])[] = [
  [0, 0.34, 16],
  [0, 0.52, 12],
  [0, 0.69, 18],
];

function cableX(c: Cable, t: number): number {
  const u = 1 - t;
  return u * u * c[0] + 2 * u * t * c[2] + t * t * c[4];
}

function cableY(c: Cable, t: number): number {
  const u = 1 - t;
  return u * u * c[1] + 2 * u * t * c[3] + t * t * c[5];
}

function bulbLights(cables: readonly Cable[], bulbs: readonly (readonly [number, number, number])[]): Float32Array {
  const out = new Float32Array(bulbs.length * 2);
  for (let i = 0; i < bulbs.length; i++) {
    const c = cables[bulbs[i][0]];
    out[i * 2] = cableX(c, bulbs[i][1]);
    out[i * 2 + 1] = cableY(c, bulbs[i][1]) + bulbs[i][2] + 9;
  }
  return out;
}

const NONE = new Float32Array(0);

export const SPRITES = {
  cableA: { x: 0, y: 0, w: 640, h: 170, hidden: 34, lights: bulbLights(CABLES_A, BULBS_A) },
  cableB: { x: 0, y: 174, w: 640, h: 140, hidden: 34, lights: bulbLights(CABLES_B, BULBS_B) },
  gantry: { x: 644, y: 0, w: 240, h: 170, hidden: 40, lights: NONE },
  antenna: { x: 888, y: 0, w: 96, h: 170, hidden: 44, lights: new Float32Array([48, 9]) },
  masts: { x: 644, y: 174, w: 200, h: 150, hidden: 30, lights: new Float32Array([62, 10]) },
  puffA: { x: 848, y: 174, w: 128, h: 128, hidden: 0, lights: NONE },
  puffB: { x: 0, y: 318, w: 128, h: 128, hidden: 0, lights: NONE },
} satisfies Record<string, SheetSprite>;

type G = CanvasRenderingContext2D;

function paintCables(g: G, cables: readonly Cable[], bulbs: readonly (readonly [number, number, number])[], box: boolean): void {
  g.lineCap = "round";
  for (const c of cables) {
    g.lineWidth = c[6];
    g.beginPath();
    g.moveTo(c[0], c[1]);
    g.quadraticCurveTo(c[2], c[3], c[4], c[5]);
    g.stroke();
  }
  // Clamps along the thick bundle.
  const main = cables[0];
  for (let t = 0.14; t < 0.9; t += 0.115) {
    g.beginPath();
    g.arc(cableX(main, t), cableY(main, t), main[6] * 0.9, 0, Math.PI * 2);
    g.fill();
  }
  // Drop wires with a socket at the end; the bulb itself is light, drawn by the layer.
  for (const b of bulbs) {
    const c = cables[b[0]];
    const x = cableX(c, b[1]);
    const y = cableY(c, b[1]);
    g.lineWidth = 2.2;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x, y + b[2]);
    g.stroke();
    g.fillRect(x - 3.5, y + b[2], 7, 7);
  }
  if (box) {
    // A junction box riding the second cable.
    const c = cables[1];
    const x = cableX(c, 0.6);
    const y = cableY(c, 0.6);
    g.fillRect(x - 14, y - 2, 28, 17);
    g.fillRect(x - 3, y + 15, 6, 12);
  }
}

/** Lattice between two parallel chords from (x0, y0) to (x1, y1), `depth` apart. */
function truss(g: G, x0: number, y0: number, x1: number, y1: number, depth: number, chord: number, bays: number): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  const nx = (-dy / len) * depth;
  const ny = (dx / len) * depth;
  g.lineCap = "butt";
  g.lineJoin = "miter";
  g.lineWidth = chord;
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1, y1);
  g.moveTo(x0 + nx, y0 + ny);
  g.lineTo(x1 + nx, y1 + ny);
  g.stroke();
  g.lineWidth = chord * 0.55;
  g.beginPath();
  for (let i = 0; i <= bays; i++) {
    const t = i / bays;
    const px = x0 + dx * t + (i % 2 ? nx : 0);
    const py = y0 + dy * t + (i % 2 ? ny : 0);
    if (i === 0) g.moveTo(px, py);
    else g.lineTo(px, py);
  }
  g.stroke();
}

function paintGantry(g: G): void {
  // The corner of a steel frame: a column and a diagonal strut, both leaving through the top of the picture.
  // Nothing in it is level, so it cannot pass for something to land on.
  truss(g, 24, 150, 24, -12, 38, 8, 5);
  truss(g, 62, 138, 196, -12, 30, 7, 5);
  g.fillRect(18, 146, 52, 9);
  g.fillRect(34, 155, 20, 7);
  g.lineCap = "round";
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(62, 62);
  g.lineTo(130, 62);
  g.stroke();
  // Gusset plate where they meet and a loop of cable.
  g.beginPath();
  g.moveTo(62, 140);
  g.lineTo(62, 100);
  g.lineTo(98, 100);
  g.closePath();
  g.fill();
  g.lineWidth = 2.6;
  g.beginPath();
  g.moveTo(62, 30);
  g.quadraticCurveTo(96, 74, 146, 22);
  g.stroke();
}

function paintAntenna(g: G): void {
  // A mast from below with dipoles getting shorter towards the tip.
  g.beginPath();
  g.moveTo(43.5, 180);
  g.lineTo(46, 16);
  g.lineTo(50, 16);
  g.lineTo(52.5, 180);
  g.closePath();
  g.fill();
  g.lineCap = "round";
  const bars: readonly (readonly [number, number, number])[] = [
    [34, 40, 3],
    [56, 32, 3.2],
    [80, 25, 3.6],
    [106, 18, 3.8],
  ];
  for (const [y, half, w] of bars) {
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(48 - half, y);
    g.lineTo(48 + half, y);
    g.stroke();
  }
  g.fillRect(45, 6, 6, 12);
  // Guy wire.
  g.lineWidth = 1.2;
  g.beginPath();
  g.moveTo(48, 60);
  g.lineTo(4, 180);
  g.stroke();
}

function paintMasts(g: G): void {
  // Whips and a dish on poles coming up from a roof below the picture.
  g.lineCap = "round";
  g.lineWidth = 4.6;
  g.beginPath();
  g.moveTo(58, 162);
  g.lineTo(62, 14);
  g.stroke();
  g.lineWidth = 3.6;
  g.beginPath();
  g.moveTo(98, 162);
  g.lineTo(108, 46);
  g.stroke();
  g.lineWidth = 2.4;
  g.beginPath();
  g.moveTo(52, 118);
  g.lineTo(108, 124);
  g.moveTo(56, 92);
  g.lineTo(72, 92);
  g.stroke();
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(158, 162);
  g.lineTo(158, 92);
  g.stroke();
  g.beginPath();
  g.ellipse(164, 82, 21, 9, -0.75, 0, Math.PI * 2);
  g.fill();
  g.lineWidth = 2.2;
  g.beginPath();
  g.moveTo(164, 82);
  g.lineTo(184, 62);
  g.stroke();
  g.fillRect(59, 8, 6, 9);
}

/** Three box-blur passes over a w x h float image, in place (edges clamp). */
function blur(img: Float32Array, w: number, h: number, r: number): void {
  const tmp = new Float32Array(Math.max(w, h));
  const k = 1 / (2 * r + 1);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) tmp[x] = img[row + x];
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += tmp[Math.min(w - 1, Math.max(0, i))];
      for (let x = 0; x < w; x++) {
        img[row + x] = sum * k;
        sum += tmp[Math.min(w - 1, x + r + 1)] - tmp[Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) tmp[y] = img[y * w + x];
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += tmp[Math.min(h - 1, Math.max(0, i))];
      for (let y = 0; y < h; y++) {
        img[y * w + x] = sum * k;
        sum += tmp[Math.min(h - 1, y + r + 1)] - tmp[Math.max(0, y - r)];
      }
    }
  }
}

function bake(out: Uint8Array, s: SheetSprite, paint: (g: G) => void): void {
  const w = s.w + 2 * MARGIN;
  const h = s.h + 2 * MARGIN;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d");
  if (!g) return;
  g.translate(MARGIN, MARGIN);
  g.fillStyle = "#fff";
  g.strokeStyle = "#fff";
  paint(g);
  const rgba = g.getImageData(0, 0, w, h).data;
  const img = new Float32Array(w * h);
  for (let i = 0; i < img.length; i++) img[i] = rgba[i * 4 + 3];
  blur(img, w, h, BLUR_RADIUS);
  for (let y = 0; y < s.h; y++) {
    const src = (y + MARGIN) * w + MARGIN;
    const dst = (s.y + y) * SHEET_W + s.x;
    for (let x = 0; x < s.w; x++) out[dst + x] = Math.round(img[src + x]);
  }
  canvas.width = canvas.height = 0;
}

/** A torn, soft puff: noise shaped by a radial falloff. */
function puff(out: Uint8Array, s: SheetSprite, seed: number): void {
  const n = s.w;
  const noise = tilingNoise(n, seed, 4, 3);
  const half = n / 2;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = (x + 0.5 - half) / half;
      const dy = (y + 0.5 - half) / half;
      const r = Math.sqrt(dx * dx + dy * dy);
      const fall = Math.max(0, 1 - r);
      const v = noise[y * n + x] / 255;
      const a = fall * fall * (3 - 2 * fall) * (0.36 + 0.64 * v);
      out[(s.y + y) * SHEET_W + s.x + x] = Math.round(255 * Math.min(1, a));
    }
  }
}

let cache: Uint8Array | null = null;

/** The sheet's bytes (SHEET_W x SHEET_H, one channel). Painted once per page, reused after a context restore. */
export function foregroundSheet(): Uint8Array | null {
  if (cache) return cache;
  if (typeof document === "undefined") return null;
  const out = new Uint8Array(SHEET_W * SHEET_H);
  bake(out, SPRITES.cableA, (g) => paintCables(g, CABLES_A, BULBS_A, false));
  bake(out, SPRITES.cableB, (g) => paintCables(g, CABLES_B, BULBS_B, true));
  bake(out, SPRITES.gantry, paintGantry);
  bake(out, SPRITES.antenna, paintAntenna);
  bake(out, SPRITES.masts, paintMasts);
  puff(out, SPRITES.puffA, 0x51ea);
  puff(out, SPRITES.puffB, 0x7e4d);
  cache = out;
  return out;
}
