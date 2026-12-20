/**
 * Atlas sprites of the Buildings layer: rooftop props, wall details, tower
 * spires and the vertical Korean neon signs. All of them are painted with the
 * kit's channel convention (see buildings-kit.ts): blue = albedo value,
 * red = emissive mask, green = sheen, so one sprite takes any palette, any
 * neon colour and the scene light. Sizes are world units.
 */
import type { Atlas, Region } from "../core/atlas";
import { chB, chBG, chG, chR } from "./buildings-kit";

/** Vertical facade signs (Seoul back-street staples). */
export const SIGN_WORDS = ["노래방", "PC방", "편의점", "치킨", "24시", "호텔", "오락실", "네온", "웹훅"] as const;

const FONT = '"Pretendard Variable", Pretendard, "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", system-ui, sans-serif';

/** Cell of one glyph on a vertical sign, and the sign's width. */
export const SIGN_CELL = 25;
export const SIGN_W = 31;

export interface BuildingSprites {
  acRoof: Region;
  tank: Region;
  vent: Region;
  mast: Region;
  dish: Region;
  pipes: Region;
  hut: Region;
  spire: Region;
  acWall: Region;
  fireEscape: Region;
  duct: Region;
  railing: Region;
  signs: Region[];
}

type G = CanvasRenderingContext2D;

function box(g: G, x: number, y: number, w: number, h: number, v: number, sheen = 0): void {
  g.fillStyle = sheen > 0 ? chBG(v, sheen) : chB(v);
  g.fillRect(x, y, w, h);
}

/** A box with a lit top lip and a shaded right side: the standard "small volume". */
function volume(g: G, x: number, y: number, w: number, h: number, v: number): void {
  box(g, x, y, w, h, v);
  box(g, x, y, w, Math.min(1.6, h * 0.2), v + 0.3, 0.25);
  box(g, x + w - Math.min(2.2, w * 0.2), y + 1.6, Math.min(2.2, w * 0.2), h - 1.6, v - 0.16);
  box(g, x, y, 0.9, h, v + 0.12);
}

function stroke(g: G, v: number, width: number, pts: number[]): void {
  g.strokeStyle = chB(v);
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
  g.stroke();
}

function emissive(g: G, paint: () => void): void {
  g.save();
  g.globalCompositeOperation = "lighter";
  paint();
  g.restore();
}

function paintAcRoof(g: G, w: number, h: number): void {
  // Feet, casing, fan grille, louvres.
  box(g, 3, h - 3, 3, 3, 0.2);
  box(g, w - 6, h - 3, 3, 3, 0.2);
  volume(g, 0, 2, w, h - 5, 0.46);
  const cx = w * 0.3;
  const cy = 2 + (h - 5) * 0.52;
  const r = (h - 5) * 0.36;
  g.fillStyle = chB(0.14);
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = chBG(0.62, 0.3);
  g.lineWidth = 0.9;
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.stroke();
  for (let a = 0; a < 3; a++) {
    const ang = (a * Math.PI * 2) / 3 + 0.4;
    stroke(g, 0.34, 1.1, [cx, cy, cx + Math.cos(ang) * r * 0.85, cy + Math.sin(ang) * r * 0.85]);
  }
  for (let y = 6; y < h - 6; y += 2.6) box(g, w * 0.58, y, w * 0.34, 1.1, 0.24);
}

function paintTank(g: G, w: number, h: number): void {
  const legTop = h * 0.62;
  // Stand: legs and cross braces.
  for (const x of [5, w - 7]) box(g, x, legTop - 2, 2, h - legTop + 2, 0.26);
  stroke(g, 0.22, 1.1, [6, legTop + 3, w - 6, h - 2]);
  stroke(g, 0.22, 1.1, [w - 6, legTop + 3, 6, h - 2]);
  box(g, 3, legTop - 2, w - 6, 2.4, 0.4, 0.2);
  // Tank: a cylinder shaded across, hoops, a conical lid.
  const top = 9;
  const grad = g.createLinearGradient(2, 0, w - 2, 0);
  grad.addColorStop(0, chB(0.34));
  grad.addColorStop(0.3, chBG(0.62, 0.25));
  grad.addColorStop(0.62, chB(0.42));
  grad.addColorStop(1, chB(0.2));
  g.fillStyle = grad;
  g.fillRect(2, top, w - 4, legTop - 2 - top);
  for (let y = top + 5; y < legTop - 4; y += 7.5) box(g, 2, y, w - 4, 1.2, 0.22);
  g.fillStyle = chB(0.5);
  g.beginPath();
  g.moveTo(1, top);
  g.lineTo(w * 0.5, 1);
  g.lineTo(w - 1, top);
  g.closePath();
  g.fill();
  box(g, 1, top - 0.6, w - 2, 1.4, 0.7, 0.3);
  // Ladder.
  box(g, w - 12, top + 2, 0.9, legTop - top, 0.16);
  box(g, w - 8.5, top + 2, 0.9, legTop - top, 0.16);
  for (let y = top + 4; y < legTop; y += 3.4) box(g, w - 12, y, 4.4, 0.8, 0.16);
}

function paintVent(g: G, w: number, h: number): void {
  const cx = w / 2;
  const grad = g.createLinearGradient(cx - 3.5, 0, cx + 3.5, 0);
  grad.addColorStop(0, chB(0.3));
  grad.addColorStop(0.35, chBG(0.6, 0.25));
  grad.addColorStop(1, chB(0.2));
  g.fillStyle = grad;
  g.fillRect(cx - 3.5, 7, 7, h - 7);
  box(g, cx - 5, h - 3, 10, 3, 0.3);
  box(g, cx - 4.4, 12, 8.8, 1.3, 0.2);
  // Rain cap.
  g.fillStyle = chB(0.5);
  g.beginPath();
  g.moveTo(0.5, 6.5);
  g.lineTo(cx, 0.5);
  g.lineTo(w - 0.5, 6.5);
  g.closePath();
  g.fill();
  box(g, 0.5, 5.6, w - 1, 1.3, 0.7, 0.3);
}

function paintMast(g: G, w: number, h: number): void {
  const cx = w / 2;
  box(g, cx - 4, h - 4, 8, 4, 0.34);
  // Lattice lower half, a plain pole above it.
  const mid = h * 0.45;
  box(g, cx - 2.6, mid, 0.9, h - mid - 4, 0.42);
  box(g, cx + 1.7, mid, 0.9, h - mid - 4, 0.42);
  let left = true;
  for (let y = h - 4; y > mid + 5; y -= 5.5) {
    stroke(g, 0.32, 0.8, [left ? cx - 2.2 : cx + 2.2, y, left ? cx + 2.2 : cx - 2.2, y - 5.5]);
    left = !left;
  }
  box(g, cx - 0.7, 3, 1.4, mid - 3, 0.46);
  // Yagi elements and a small panel antenna.
  for (const [y, half] of [
    [mid - 6, 8],
    [mid - 12, 6.5],
    [mid - 18, 5],
  ]) {
    box(g, cx - half, y, half * 2, 0.9, 0.44);
  }
  volume(g, cx + 2.5, mid + 6, 3.4, 9, 0.5);
  emissive(g, () => {
    g.fillStyle = chR(1);
    g.beginPath();
    g.arc(cx, 2.6, 1.7, 0, Math.PI * 2);
    g.fill();
  });
}

function paintDish(g: G, w: number, h: number): void {
  box(g, w * 0.5 - 1, h * 0.55, 2, h * 0.45, 0.3);
  box(g, w * 0.5 - 4.5, h - 2.5, 9, 2.5, 0.3);
  g.save();
  g.translate(w * 0.5, h * 0.44);
  g.rotate(-0.5);
  const rx = w * 0.44;
  const grad = g.createLinearGradient(-rx, 0, rx, 0);
  grad.addColorStop(0, chBG(0.64, 0.3));
  grad.addColorStop(1, chB(0.3));
  g.fillStyle = grad;
  g.beginPath();
  g.ellipse(0, 0, rx, rx * 0.42, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = chB(0.2);
  g.beginPath();
  g.ellipse(0, -1, rx * 0.84, rx * 0.26, 0, 0, Math.PI * 2);
  g.fill();
  stroke(g, 0.5, 0.9, [0, 0, 0, -rx * 0.8]);
  box(g, -1.5, -rx * 0.8 - 2, 3, 2.6, 0.55);
  g.restore();
}

function paintPipes(g: G, w: number, h: number): void {
  for (let i = 0; i < 2; i++) {
    const y = 1 + i * 4.2;
    const grad = g.createLinearGradient(0, y, 0, y + 3.2);
    grad.addColorStop(0, chBG(0.62, 0.3));
    grad.addColorStop(1, chB(0.22));
    g.fillStyle = grad;
    g.fillRect(0, y, w, 3.2);
  }
  for (let x = 6; x < w; x += 22) {
    box(g, x, 0.4, 2.2, 8.4, 0.5, 0.2);
    box(g, x + 4, 8, 2, h - 8, 0.24);
  }
}

function paintHut(g: G, w: number, h: number): void {
  volume(g, 0, 6, w, h - 6, 0.38);
  // Sloped lid with an overhang.
  g.fillStyle = chB(0.52);
  g.beginPath();
  g.moveTo(-0.5, 7);
  g.lineTo(w * 0.28, 0.6);
  g.lineTo(w + 0.5, 3.4);
  g.lineTo(w + 0.5, 7);
  g.closePath();
  g.fill();
  box(g, 0, 6.4, w, 1.2, 0.2);
  // Door with a kick plate, a conduit, a louvre.
  box(g, w * 0.16, h - 22, 12, 22, 0.22);
  box(g, w * 0.16 + 1, h - 21, 10, 13, 0.28);
  box(g, w * 0.16 + 9, h - 11, 1.4, 1.4, 0.7, 0.4);
  box(g, w * 0.62, 12, 11, 8, 0.2);
  for (let y = 13.2; y < 19.4; y += 2) box(g, w * 0.62 + 1, y, 9, 0.9, 0.44);
  box(g, w - 5, 8, 1.2, h - 8, 0.24);
  emissive(g, () => {
    g.fillStyle = chR(0.9);
    g.fillRect(w * 0.16 + 3.5, h - 25.2, 5, 1.8);
    const glow = g.createRadialGradient(w * 0.16 + 6, h - 23, 0, w * 0.16 + 6, h - 23, 11);
    glow.addColorStop(0, chR(0.4));
    glow.addColorStop(1, chR(0));
    g.fillStyle = glow;
    g.fillRect(w * 0.16 - 6, h - 26, 24, 16);
  });
}

function paintSpire(g: G, w: number, h: number): void {
  const cx = w / 2;
  // Plinth.
  volume(g, cx - 13, h - 12, 26, 12, 0.36);
  box(g, cx - 9, h - 18, 18, 6, 0.3);
  // Tapering lattice mast.
  const baseY = h - 18;
  const topY = 26;
  const half = (y: number) => 1.2 + ((y - topY) / (baseY - topY)) * 6.4;
  g.fillStyle = chB(0.2);
  g.beginPath();
  g.moveTo(cx - half(baseY), baseY);
  g.lineTo(cx - half(topY), topY);
  g.lineTo(cx + half(topY), topY);
  g.lineTo(cx + half(baseY), baseY);
  g.closePath();
  g.fill();
  stroke(g, 0.52, 1.1, [cx - half(baseY), baseY, cx - half(topY), topY]);
  stroke(g, 0.34, 1.1, [cx + half(baseY), baseY, cx + half(topY), topY]);
  let left = true;
  for (let y = baseY; y > topY + 8; ) {
    const step = 5 + half(y) * 1.5;
    const y1 = y - step;
    stroke(g, 0.44, 0.8, [left ? cx - half(y) : cx + half(y), y, left ? cx + half(y1) : cx - half(y1), y1]);
    left = !left;
    y = y1;
  }
  // Two service rings and the needle.
  for (const y of [baseY - (baseY - topY) * 0.42, baseY - (baseY - topY) * 0.74]) {
    box(g, cx - half(y) - 3.5, y, half(y) * 2 + 7, 1.6, 0.56, 0.3);
    box(g, cx - half(y) - 3.5, y - 3, 0.8, 3, 0.4);
    box(g, cx + half(y) + 2.7, y - 3, 0.8, 3, 0.4);
  }
  box(g, cx - 0.8, 4, 1.6, topY - 4, 0.5);
  emissive(g, () => {
    g.fillStyle = chR(1);
    g.beginPath();
    g.arc(cx, 3.4, 2.2, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = chR(0.7);
    g.fillRect(cx - half(baseY - (baseY - topY) * 0.42) - 3.5, baseY - (baseY - topY) * 0.42 - 4.4, 1.6, 1.6);
  });
}

function paintAcWall(g: G, w: number, h: number): void {
  // Bracket, casing, grille.
  stroke(g, 0.2, 1, [1, h - 0.5, w - 1, h - 0.5]);
  stroke(g, 0.2, 1, [2, h - 0.5, 5, h - 4]);
  volume(g, 0.5, 0.5, w - 1, h - 3, 0.5);
  g.fillStyle = chB(0.16);
  g.beginPath();
  g.arc(w * 0.36, (h - 2) * 0.5, (h - 4) * 0.36, 0, Math.PI * 2);
  g.fill();
  for (let y = 3; y < h - 4; y += 2) box(g, w * 0.66, y, w * 0.24, 0.8, 0.26);
}

function paintFireEscape(g: G, w: number, h: number): void {
  // One storey: a landing at the bottom, the flight up to the next landing, railings.
  const land = h - 5;
  stroke(g, 0.2, 2.2, [10, land, w - 12, 3]);
  stroke(g, 0.5, 0.8, [10, land - 1.4, w - 12, 1.6]);
  for (let i = 1; i < 9; i++) {
    const k = i / 9;
    const x = 10 + (w - 22) * k;
    const y = land + (3 - land) * k;
    box(g, x - 1.6, y - 0.4, 3.6, 0.9, 0.42);
  }
  // Stair rail.
  stroke(g, 0.3, 0.8, [10, land - 11, w - 12, 3 - 11 < 0 ? 0.4 : -8]);
  // Landing: grating slab, rail, balusters.
  box(g, 0, land, w, 2.2, 0.26);
  box(g, 0, land, w, 0.8, 0.58, 0.3);
  box(g, 0, land - 12, w, 0.9, 0.36);
  box(g, 0, land - 6, w, 0.6, 0.26);
  for (let x = 0.2; x < w; x += 5.3) box(g, x, land - 12, 0.7, 12, 0.28);
  // Hangers.
  box(g, 0, land + 2.2, 1.2, 2.8, 0.2);
  box(g, w - 1.2, land + 2.2, 1.2, 2.8, 0.2);
}

function paintDuct(g: G, w: number, h: number): void {
  const grad = g.createLinearGradient(2, 0, w - 2, 0);
  grad.addColorStop(0, chB(0.3));
  grad.addColorStop(0.3, chBG(0.6, 0.3));
  grad.addColorStop(0.7, chB(0.36));
  grad.addColorStop(1, chB(0.16));
  g.fillStyle = grad;
  g.fillRect(2, 8, w - 4, h - 8);
  // Elbow into the wall and a cowl.
  g.fillStyle = chB(0.44);
  g.beginPath();
  g.moveTo(2, 9);
  g.quadraticCurveTo(2, 1, w * 0.6, 1);
  g.lineTo(w - 2, 1);
  g.lineTo(w - 2, 9);
  g.closePath();
  g.fill();
  box(g, 2, 0.8, w - 4, 1.2, 0.7, 0.3);
  for (let y = 16; y < h; y += 15) {
    box(g, 0.6, y, w - 1.2, 2.2, 0.52, 0.25);
    box(g, 0.6, y + 2.2, w - 1.2, 1, 0.14);
  }
}

function paintRailing(g: G, w: number, h: number): void {
  box(g, 0, 0, w, 1, 0.5, 0.2);
  box(g, 0, h * 0.5, w, 0.7, 0.34);
  for (let x = 0.2; x < w; x += 8) box(g, x, 0, 0.9, h, 0.36);
}

/** Vertical neon sign: dark cabinet with a tube border and one glyph per cell. */
function paintSign(g: G, w: number, h: number, word: string): void {
  const px = g.getTransform().a;
  // Cabinet with brackets towards the wall.
  box(g, 0, 0, w, h, 0.1);
  box(g, 0, 0, w, 1.2, 0.5, 0.3);
  box(g, 0, 0, 1, h, 0.3);
  box(g, w - 1.4, 0, 1.4, h, 0.04);
  box(g, 2.2, 2.2, w - 4.4, h - 4.4, 0.05);
  emissive(g, () => {
    const chars = Array.from(word);
    // Glow on the cabinet face first, then the tubes.
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (let pass = 0; pass < 2; pass++) {
      g.shadowColor = chR(pass === 0 ? 0.75 : 0);
      g.shadowBlur = pass === 0 ? 5 * px : 0;
      g.strokeStyle = chR(pass === 0 ? 0.3 : 0.85);
      g.lineWidth = pass === 0 ? 1.6 : 0.9;
      g.strokeRect(2.6, 2.6, w - 5.2, h - 5.2);
      g.fillStyle = chR(pass === 0 ? 0.45 : 1);
      for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        const ascii = ch.charCodeAt(0) < 128;
        g.font = `800 ${ascii ? 20 : 19}px ${FONT}`;
        g.fillText(ch, w / 2, 6 + SIGN_CELL * (i + 0.5) + (ascii ? 1 : 0.5));
      }
    }
    g.shadowBlur = 0;
    // A faint sheen on the cabinet glass.
    g.fillStyle = chG(0.12);
    g.fillRect(2.2, 2.2, (w - 4.4) * 0.4, h - 4.4);
  });
}

/** Paint every sprite into the shared atlas (call from `setLevel`). */
export function paintBuildingSprites(atlas: Atlas): BuildingSprites {
  const S = 2.5;
  return {
    acRoof: atlas.add(36, 22, paintAcRoof, S),
    tank: atlas.add(40, 54, paintTank, S),
    vent: atlas.add(14, 26, paintVent, S),
    mast: atlas.add(20, 86, paintMast, S),
    dish: atlas.add(28, 26, paintDish, S),
    pipes: atlas.add(72, 12, paintPipes, S),
    hut: atlas.add(46, 38, paintHut, S),
    spire: atlas.add(40, 190, paintSpire, S),
    acWall: atlas.add(18, 13, paintAcWall, S),
    fireEscape: atlas.add(64, 56, paintFireEscape, S),
    duct: atlas.add(22, 120, paintDuct, S),
    railing: atlas.add(64, 9, paintRailing, S),
    signs: SIGN_WORDS.map((word) => {
      const n = Array.from(word).length;
      return atlas.add(SIGN_W, n * SIGN_CELL + 12, (g, w, h) => paintSign(g, w, h, word), 3);
    }),
  };
}
