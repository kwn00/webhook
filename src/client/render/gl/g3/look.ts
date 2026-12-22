/**
 * The lighting of a day: key and rim light, ambient, fog, exposure and the
 * linear colours of the material slots, derived from the palette and weather.
 */
import { STREET_Y } from "@/game/constants";
import { airOf, luma3, type V3 } from "../layers/sky-air";
import type { GLTheme, Rgb } from "../theme";
import { SLOTS } from "./materials";

export interface Look {
  /** Unit vectors in game space (y down, z towards the viewer), pointing at the light. */
  keyDir: V3;
  keyCol: V3;
  shadow: number;
  rimDir: V3;
  rimCol: V3;
  sky: V3;
  horizon: V3;
  ground: V3;
  fogLow: V3;
  fogHigh: V3;
  /** Extinction per unit of depth, and of the ground haze. */
  fogDensity: number;
  groundFog: number;
  exposure: number;
  wet: number;
  rain: number;
  lightning: number;
  /** Share of lit windows. */
  windows: number;
  streetY: number;
  slots: V3[];
}

export function lin3(c: V3 | Rgb, k = 1): V3 {
  const [r, g, b] = Array.isArray(c) ? c : [c.r, c.g, c.b];
  return [Math.pow(Math.max(0, r), 2.2) * k, Math.pow(Math.max(0, g), 2.2) * k, Math.pow(Math.max(0, b), 2.2) * k];
}

function norm(v: V3): V3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function mix(a: V3, b: V3, t: number): V3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function scale(a: V3, k: number): V3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}

/** Scale to a given luminance, keeping the hue; `sat` < 1 pulls it towards grey first. */
function at(c: V3, luma: number, sat = 1): V3 {
  const l = Math.max(1e-4, luma3(c));
  return scale(mix([l, l, l], c, sat), luma / l);
}

export function defaultLook(): Look {
  return {
    keyDir: norm([-0.46, -0.72, 0.52]),
    keyCol: [1, 1, 1],
    shadow: 0.9,
    rimDir: norm([0.5, -0.42, -0.76]),
    rimCol: [1, 1, 1],
    sky: [0.1, 0.12, 0.2],
    horizon: [0.1, 0.1, 0.15],
    ground: [0.05, 0.02, 0.03],
    fogLow: [0.1, 0.1, 0.2],
    fogHigh: [0.05, 0.05, 0.1],
    fogDensity: 0.0004,
    groundFog: 0.002,
    exposure: 1,
    wet: 0.1,
    rain: 0,
    lightning: 0,
    windows: 0.45,
    streetY: STREET_Y,
    slots: Array.from({ length: SLOTS }, () => [1, 1, 1] as V3),
  };
}

const WEATHER = {
  clear: { key: 0.72, rim: 1, amb: 0.076, fog: 0.00021, ground: 0.0006, wet: 0.35, rain: 0 },
  rain: { key: 0.36, rim: 0.54, amb: 0.078, fog: 0.00034, ground: 0.0011, wet: 1, rain: 1 },
  fog: { key: 0.46, rim: 0.6, amb: 0.12, fog: 0.00072, ground: 0.0026, wet: 0.6, rain: 0 },
  snow: { key: 0.5, rim: 0.6, amb: 0.12, fog: 0.00042, ground: 0.0017, wet: 0.3, rain: 0 },
} as const;

export function applyLook(look: Look, theme: GLTheme): void {
  const w = WEATHER[theme.weather];
  const air = airOf(theme);
  const zenith = lin3(air.zenith);
  const horizon = lin3(air.horizon);
  const glow = lin3(air.glow);
  const moon: V3 = [0.62, 0.76, 1.0];
  look.keyCol = scale(mix(moon, at(glow, 0.8, 0.5), 0.25), w.key);
  look.rimCol = at(mix(glow, moon, 0.35), w.rim, 0.9);
  look.sky = at(mix(zenith, moon, 0.35), w.amb, 0.75);
  look.horizon = at(mix(glow, horizon, 0.35), w.amb * 1.15, 0.85);
  look.ground = at(mix(lin3(theme.danger), glow, 0.55), w.amb * 0.75, 0.8);
  // Night air: dark enough that lamps, signs and windows carry the picture, tinted by the day's glow.
  look.fogLow = at(mix(glow, horizon, 0.3), 0.034 + 0.076 * theme.fogDensity, 0.72);
  look.fogHigh = at(mix(horizon, glow, 0.3), 0.018 + 0.066 * theme.fogDensity, 0.75);
  look.fogDensity = w.fog;
  look.groundFog = w.ground;
  look.wet = w.wet;
  look.rain = w.rain;
  look.exposure = 1;
  const windows = theme.windows.length > 0 ? theme.windows[0] : theme.white;
  look.slots[0] = [1, 1, 1];
  look.slots[1] = [1, 1, 1];
  look.slots[2] = [1, 1, 1];
  look.slots[3] = lin3(theme.primary);
  look.slots[4] = lin3(theme.secondary);
  look.slots[5] = lin3(theme.accent);
  look.slots[6] = lin3(theme.danger);
  look.slots[7] = mix([1, 0.58, 0.26], lin3(windows), 0.18);
}
