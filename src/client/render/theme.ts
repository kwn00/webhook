/**
 * Colors derived from the day's palette. Everything here is computed once per
 * level so the per-frame code only assigns pre-built strings.
 */
import type { Palette } from "@/game/level";

type RGB = [number, number, number];

function parseHex(hex: string): RGB {
  let h = hex.trim();
  if (h[0] === "#") h = h.slice(1);
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h.slice(0, 6), 16);
  if (!Number.isFinite(n)) return [255, 255, 255];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: RGB): string {
  const c = (v: number) => {
    const s = Math.round(Math.max(0, Math.min(255, v))).toString(16);
    return s.length < 2 ? "0" + s : s;
  };
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** Linear blend of two hex colors (t = 0 -> a, 1 -> b). */
export function mix(a: string, b: string, t: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  return toHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}

export function rgba(hex: string, a: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r},${g},${b},${a})`;
}

/** Universal "you die here" red, identical every day so it is learned once. */
export const DANGER = "#ff2448";
export const WHITE = "#ffffff";

/** Particle color slots (index into `Theme.fx`). */
export const C_PRIMARY = 0;
export const C_PRIMARY_HOT = 1;
export const C_SECONDARY = 2;
export const C_ACCENT = 3;
export const C_WHITE = 4;
export const C_DANGER = 5;
export const C_DANGER_HOT = 6;
export const C_DUST = 7;
export const C_WINDOW = 8; // C_WINDOW + i for each palette window color (max 3)

export interface Theme {
  palette: Palette;
  primary: string;
  primaryHot: string;
  secondary: string;
  secondaryHot: string;
  accent: string;
  accentHot: string;
  danger: string;
  dangerHot: string;
  building: string;
  /** Roof-level tint of building bodies. */
  buildingTop: string;
  edge: string;
  /** Rooftop clutter: barely lighter than the body so it never reads as geometry. */
  decor: string;
  metal: string;
  metalDark: string;
  windows: string[];
  haze: string;
  /** Distant air: the horizon sky thickened with haze (skyline haze, veils). */
  skyHaze: string;
  /** Fog-day bank color. */
  fog: string;
  skyTop: string;
  skyBottom: string;
  /** Below-street darkness. */
  abyss: string;
  /** Skyline silhouettes, far -> near. */
  layers: [string, string, string];
  layerRims: [string, string, string];
  fx: string[];
}

export function buildTheme(p: Palette): Theme {
  const windows = p.windows.length > 0 ? p.windows.slice(0, 3) : [p.primary];
  const dust = mix(p.buildingEdge, WHITE, 0.45);
  const skyHaze = mix(p.skyBottom, p.haze, 0.35);
  return {
    palette: p,
    primary: p.primary,
    primaryHot: mix(p.primary, WHITE, 0.6),
    secondary: p.secondary,
    secondaryHot: mix(p.secondary, WHITE, 0.55),
    accent: p.accent,
    accentHot: mix(p.accent, WHITE, 0.55),
    danger: DANGER,
    dangerHot: mix(DANGER, WHITE, 0.5),
    building: p.building,
    buildingTop: mix(p.building, p.buildingEdge, 0.22),
    edge: p.buildingEdge,
    decor: mix(p.building, p.buildingEdge, 0.3),
    metal: mix(mix(p.buildingEdge, "#9aa3b8", 0.55), WHITE, 0.08),
    metalDark: mix(p.building, "#2a2f3c", 0.6),
    windows,
    haze: p.haze,
    skyHaze,
    fog: mix(skyHaze, WHITE, 0.12),
    skyTop: p.skyTop,
    skyBottom: p.skyBottom,
    abyss: mix(p.building, "#000000", 0.55),
    layers: [
      mix(p.skyBottom, p.buildingEdge, 0.3),
      mix(p.building, p.skyBottom, 0.55),
      mix(p.building, p.skyBottom, 0.32),
    ],
    layerRims: [
      mix(p.skyBottom, p.buildingEdge, 0.6),
      mix(p.buildingEdge, p.skyBottom, 0.45),
      mix(p.buildingEdge, p.skyBottom, 0.4),
    ],
    fx: [
      p.primary,
      mix(p.primary, WHITE, 0.6),
      p.secondary,
      p.accent,
      WHITE,
      DANGER,
      mix(DANGER, WHITE, 0.5),
      dust,
      ...windows,
    ],
  };
}
