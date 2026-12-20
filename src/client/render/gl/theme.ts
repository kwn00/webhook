/**
 * GLTheme: the day's palette as float colours, plus everything derived from
 * it once per level (hot variants, lit albedos, ambient light, fog). Colours
 * are display-space values in 0..1; brightness beyond that comes from the
 * batch's gain or a light's intensity, never from the colour itself.
 */
import type { Palette, Weather } from "@/game/level";

/** An immutable colour in three forms: floats, `0xRRGGBB` for the sprite batch, and a vec3 for uniforms. */
export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** 0xRRGGBB. */
  readonly hex: number;
  /** [r, g, b] for `Program.u3fv`. */
  readonly v: Float32Array;
}

export function rgb(hex: number): Rgb {
  const h = hex & 0xffffff;
  const r = ((h >> 16) & 255) / 255;
  const g = ((h >> 8) & 255) / 255;
  const b = (h & 255) / 255;
  return { r, g, b, hex: h, v: new Float32Array([r, g, b]) };
}

/** "#rgb" / "#rrggbb" (the "#" is optional) -> 0xRRGGBB; white for anything else. */
export function parseColor(css: string): number {
  let h = css.trim();
  if (h[0] === "#") h = h.slice(1);
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  if (!/^[0-9a-fA-F]{6}/.test(h)) return 0xffffff;
  return parseInt(h.slice(0, 6), 16);
}

/** Linear blend of two 0xRRGGBB colours (t = 0 -> a, 1 -> b). */
export function mixHex(a: number, b: number, t: number): number {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  const r = ((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * k;
  const g = ((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * k;
  const bl = (a & 255) + ((b & 255) - (a & 255)) * k;
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(bl);
}

/** Per-channel `a / b`, clamped to white: the albedo that shows as `a` under light `b`. */
function divide(a: number, b: Rgb): number {
  const ch = (v: number, l: number) => Math.min(255, Math.round(v / Math.max(l, 0.05)));
  return (ch((a >> 16) & 255, b.r) << 16) | (ch((a >> 8) & 255, b.g) << 8) | ch(a & 255, b.b);
}

const WHITE = 0xffffff;
const BLACK = 0x000000;
/** The street's "you die here" red: identical every day, used by nothing else. */
export const DANGER = 0xff2448;

export interface GLTheme {
  palette: Palette;
  weather: Weather;
  /** Player, rope, roof edges, hook undersides. */
  primary: Rgb;
  primaryHot: Rgb;
  /** Drones, signs. */
  secondary: Rgb;
  secondaryHot: Rgb;
  /** Rings, checkpoints, finish. */
  accent: Rgb;
  accentHot: Rgb;
  danger: Rgb;
  dangerHot: Rgb;
  white: Rgb;
  black: Rgb;
  /** Building body, and its lighter roof-level tint. */
  building: Rgb;
  buildingTop: Rgb;
  /** Building outline / far tint. */
  edge: Rgb;
  /** Rooftop clutter: barely lighter than the body. */
  decor: Rgb;
  metal: Rgb;
  metalDark: Rgb;
  /** 1..3 window light colours. */
  windows: Rgb[];
  haze: Rgb;
  /** Distant air: the horizon sky thickened with haze. */
  skyHaze: Rgb;
  skyTop: Rgb;
  skyBottom: Rgb;
  /** Below-street darkness. */
  abyss: Rgb;
  /** Skyline silhouettes far -> near, and their rim tints. */
  layers: [Rgb, Rgb, Rgb];
  layerRims: [Rgb, Rgb, Rgb];
  /** Fog colour for this weather and how thick the air is (0 clear night .. 1 fog bank). */
  fog: Rgb;
  fogDensity: number;
  /**
   * Ambient light: what a lit surface is multiplied by where no light reaches
   * it. Lit albedos below are pre-divided by it, so an unlit `buildingLit`
   * surface shows exactly `building` and lights only ever brighten it.
   */
  ambient: Rgb;
  buildingLit: Rgb;
  buildingTopLit: Rgb;
  decorLit: Rgb;
  metalLit: Rgb;
  metalDarkLit: Rgb;
}

/** Ambient level per weather: overcast days are flatter and brighter, clear nights darker with more contrast. */
const AMBIENT_LEVEL: Record<Weather, number> = { clear: 0.36, rain: 0.32, fog: 0.46, snow: 0.42 };
const FOG_DENSITY: Record<Weather, number> = { clear: 0.22, rain: 0.42, fog: 0.85, snow: 0.38 };

/** Albedo to use with `lit = 1` so that the surface shows as `color` under ambient light alone. */
export function litAlbedo(color: Rgb, ambient: Rgb): Rgb {
  return rgb(divide(color.hex, ambient));
}

export function buildGLTheme(p: Palette, weather: Weather): GLTheme {
  const primary = parseColor(p.primary);
  const secondary = parseColor(p.secondary);
  const accent = parseColor(p.accent);
  const building = parseColor(p.building);
  const edge = parseColor(p.buildingEdge);
  const haze = parseColor(p.haze);
  const skyTop = parseColor(p.skyTop);
  const skyBottom = parseColor(p.skyBottom);
  const windows = (p.windows.length > 0 ? p.windows.slice(0, 3) : [p.primary]).map((w) => rgb(parseColor(w)));
  const skyHaze = mixHex(skyBottom, haze, 0.35);
  const fog = weather === "fog" ? mixHex(skyHaze, WHITE, 0.12) : weather === "snow" ? mixHex(skyHaze, WHITE, 0.2) : skyHaze;

  // Ambient: a grey of the weather's level, tinted a little by the air colour (normalized so the tint does not darken it).
  const air = rgb(mixHex(WHITE, mixHex(skyHaze, haze, 0.5), 0.45));
  const peak = Math.max(air.r, air.g, air.b, 1e-3);
  const level = AMBIENT_LEVEL[weather];
  const amb = (c: number) => Math.round(Math.min(1, (c / peak) * level) * 255);
  const ambient = rgb((amb(air.r) << 16) | (amb(air.g) << 8) | amb(air.b));

  const buildingTop = mixHex(building, edge, 0.22);
  const decor = mixHex(building, edge, 0.3);
  const metal = mixHex(mixHex(edge, 0x9aa3b8, 0.55), WHITE, 0.08);
  const metalDark = mixHex(building, 0x2a2f3c, 0.6);

  return {
    palette: p,
    weather,
    primary: rgb(primary),
    primaryHot: rgb(mixHex(primary, WHITE, 0.6)),
    secondary: rgb(secondary),
    secondaryHot: rgb(mixHex(secondary, WHITE, 0.55)),
    accent: rgb(accent),
    accentHot: rgb(mixHex(accent, WHITE, 0.55)),
    danger: rgb(DANGER),
    dangerHot: rgb(mixHex(DANGER, WHITE, 0.5)),
    white: rgb(WHITE),
    black: rgb(BLACK),
    building: rgb(building),
    buildingTop: rgb(buildingTop),
    edge: rgb(edge),
    decor: rgb(decor),
    metal: rgb(metal),
    metalDark: rgb(metalDark),
    windows,
    haze: rgb(haze),
    skyHaze: rgb(skyHaze),
    skyTop: rgb(skyTop),
    skyBottom: rgb(skyBottom),
    abyss: rgb(mixHex(building, BLACK, 0.55)),
    layers: [rgb(mixHex(skyBottom, edge, 0.3)), rgb(mixHex(building, skyBottom, 0.55)), rgb(mixHex(building, skyBottom, 0.32))],
    layerRims: [rgb(mixHex(skyBottom, edge, 0.6)), rgb(mixHex(edge, skyBottom, 0.45)), rgb(mixHex(edge, skyBottom, 0.4))],
    fog: rgb(fog),
    fogDensity: FOG_DENSITY[weather],
    ambient,
    buildingLit: rgb(divide(building, ambient)),
    buildingTopLit: rgb(divide(buildingTop, ambient)),
    decorLit: rgb(divide(decor, ambient)),
    metalLit: rgb(divide(metal, ambient)),
    metalDarkLit: rgb(divide(metalDark, ambient)),
  };
}

/** Palette used before the first level arrives (the generator's "violet"). */
export const DEFAULT_PALETTE: Palette = {
  id: "violet",
  skyTop: "#06021a",
  skyBottom: "#1f0a52",
  primary: "#b26bff",
  secondary: "#00ffd5",
  accent: "#ff5ca8",
  building: "#0a0620",
  buildingEdge: "#3d2385",
  windows: ["#b26bff", "#00ffd5", "#ff5ca8"],
  haze: "#7a3dff",
};
