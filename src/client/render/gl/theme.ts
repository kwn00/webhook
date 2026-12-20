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

// ---------------------------------------------------------------- hue tools (level load only: these allocate)

/** 0xRRGGBB -> [hue in degrees, saturation 0..1, value 0..1]. */
function toHsv(hex: number): [number, number, number] {
  const r = ((hex >> 16) & 255) / 255;
  const g = ((hex >> 8) & 255) / 255;
  const b = (hex & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d > 1e-6) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max > 1e-6 ? d / max : 0, max];
}

function fromHsv(h: number, s: number, v: number): number {
  const hh = (((h % 360) + 360) % 360) / 60;
  const c = v * s;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  const m = v - c;
  const i = Math.floor(hh);
  const r = i === 0 || i === 5 ? c : i === 1 || i === 4 ? x : 0;
  const g = i === 1 || i === 2 ? c : i === 0 || i === 3 ? x : 0;
  const b = i === 3 || i === 4 ? c : i === 2 || i === 5 ? x : 0;
  const ch = (k: number) => Math.max(0, Math.min(255, Math.round((k + m) * 255)));
  return (ch(r) << 16) | (ch(g) << 8) | ch(b);
}

/** Signed shortest way from hue `b` to hue `a`, -180..180 degrees. */
function hueGap(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return d;
}

const DANGER_HUE = toHsv(DANGER)[0];
/** Degrees of hue every neon colour keeps from the danger red; the air keeps more. */
const NEON_CLEAR = 18;
const AIR_CLEAR = 28;
/** Degrees of hue the air keeps from the primary neon (turned by at most `AIR_TURN`), and from the secondary. */
const AIR_PRIMARY = 36;
const AIR_SECONDARY = 34;
const AIR_TURN = 24;
/** The air never ends up further than this from the palette's own haze hue (once that is out of the red). */
const AIR_REACH = 30;

/**
 * A bright, saturated colour whose hue is within `clear` degrees of the
 * street's red is turned to the edge of that zone, on the side it already
 * leans to: reds become hot pink or red-orange and keep their saturation and
 * brightness. Anything else comes back unchanged.
 */
function clearOfDanger(hex: number, clear = NEON_CLEAR): number {
  const [h, s, v] = toHsv(hex);
  if (s < 0.3 || v < 0.35) return hex;
  const d = hueGap(h, DANGER_HUE);
  if (Math.abs(d) >= clear) return hex;
  return fromHsv(DANGER_HUE + (d < 0 ? -clear : clear), s, v);
}

function css(hex: number): string {
  return `#${(hex & 0xffffff).toString(16).padStart(6, "0")}`;
}

/**
 * The danger-red rule, applied to a day's palette before the theme is built
 * from it: nothing but the street may read as the danger red, so the neon
 * colours (primary, secondary, accent, window tints) of a palette that sits on
 * that red are moved just clear of it. A "crimson" day still burns, but its
 * roof edges, rope and signs are hot pink, not the colour of the kill plane.
 * Palettes that are already clear come back as they are (the same object).
 *
 * The renderer builds its theme from `dangerSafe(level.palette)`;
 * `buildGLTheme` itself stays faithful to whatever palette it is given.
 */
export function dangerSafe(p: Palette): Palette {
  const fix = (c: string) => {
    const hex = parseColor(c);
    const out = clearOfDanger(hex);
    return out === hex ? c : css(out);
  };
  const primary = fix(p.primary);
  const secondary = fix(p.secondary);
  const accent = fix(p.accent);
  const windows = p.windows.map(fix);
  if (primary === p.primary && secondary === p.secondary && accent === p.accent && windows.every((w, i) => w === p.windows[i])) return p;
  return { ...p, primary, secondary, accent, windows };
}

/**
 * The colour of the air (haze, fog, distance) from the palette's haze. The
 * palettes put the haze on top of one of their neons, which paints the whole
 * frame in a single colour; here it is muted (atmosphere has less saturation
 * than light) and turned away from the danger red, the primary and, where
 * there is room, the secondary, so the lights in front of it keep a hue of
 * their own.
 */
function airColor(hazeHex: number, primaryHex: number, secondaryHex: number): number {
  let [h] = toHsv(hazeHex);
  const [, s, v] = toHsv(hazeHex);
  const hp = toHsv(primaryHex)[0];
  const hs = toHsv(secondaryHex)[0];
  const red = (hue: number) => Math.abs(hueGap(hue, DANGER_HUE)) < AIR_CLEAR;
  // Out of the red, on the side the primary is not on.
  if (red(h)) h = DANGER_HUE + (hueGap(hp, DANGER_HUE) < 0 ? AIR_CLEAR : -AIR_CLEAR);
  const h1 = h;
  const dp = hueGap(h, hp);
  if (Math.abs(dp) < AIR_PRIMARY) {
    const to = h + (dp < 0 ? -1 : 1) * Math.min(AIR_TURN, AIR_PRIMARY - Math.abs(dp));
    if (!red(to)) h = to;
  }
  const ds = hueGap(h, hs);
  if (Math.abs(ds) < AIR_SECONDARY) {
    // Away from the secondary too (drones must not dissolve into the air), as long as that stays out of the red,
    // clear of the primary and within reach of the palette's own hue. The short way out first; when the air sits
    // right on the secondary, the other way.
    const ok = (hue: number) => !red(hue) && Math.abs(hueGap(hue, hp)) >= AIR_PRIMARY - 6 && Math.abs(hueGap(hue, h1)) <= AIR_REACH;
    const dir = ds < 0 ? -1 : 1;
    const near = h + dir * (AIR_SECONDARY - Math.abs(ds));
    const far = h1 - dir * AIR_REACH;
    if (ok(near)) h = near;
    else if (Math.abs(ds) < 2 && ok(far)) h = far;
  }
  return fromHsv(h, Math.min(0.54, s * 0.62), v * 0.76);
}

export interface GLTheme {
  /** The palette this theme was built from (in the renderer: the level's palette after `dangerSafe`). */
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
  /** The air's own colour: the palette haze, muted and turned away from the neon hues and the danger red. */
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
  // Neon: exactly as the palette has it (see `dangerSafe` for the palette pass the renderer applies first).
  const primary = parseColor(p.primary);
  const secondary = parseColor(p.secondary);
  const accent = parseColor(p.accent);
  const building = parseColor(p.building);
  const edge = parseColor(p.buildingEdge);
  // Air: muted, with a hue of its own (see airColor).
  const haze = airColor(parseColor(p.haze), primary, secondary);
  const skyTop = parseColor(p.skyTop);
  const skyBottom = parseColor(p.skyBottom);
  const windows = (p.windows.length > 0 ? p.windows.slice(0, 3) : [p.primary]).map((w) => rgb(parseColor(w)));
  const skyHaze = mixHex(skyBottom, haze, 0.35);
  // Fog is milky: part of the colour drains out of the air as it thickens. Falling snow keeps the night's colour.
  const grey = toHsv(skyHaze)[2] * 255;
  const milk = (k: number) => mixHex(skyHaze, (Math.round(grey * 0.8) << 16) | (Math.round(grey * 0.84) << 8) | Math.round(grey * 0.88), k);
  const fog = weather === "fog" ? mixHex(milk(0.34), WHITE, 0.1) : weather === "snow" ? mixHex(milk(0.1), WHITE, 0.15) : skyHaze;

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
