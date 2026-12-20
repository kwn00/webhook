/**
 * The colour of the air for a day: what the sky dome shows at the zenith and
 * at the horizon once the weather has had its say. The sky paints with these
 * and the backdrop fades its distant planes towards them, so the two always
 * agree (atmospheric perspective needs the same "infinitely far" colour on
 * both sides).
 */
import type { GLTheme, Rgb } from "../theme";

export type V3 = [number, number, number];

export const WHITE3: V3 = [1, 1, 1];
export const BLACK3: V3 = [0, 0, 0];

function v3(c: Rgb | V3): V3 {
  return Array.isArray(c) ? c : [c.r, c.g, c.b];
}

/** Blend a -> b by t, then scale by k. */
export function mix3(a: Rgb | V3, b: Rgb | V3, t: number, k = 1): V3 {
  const x = v3(a);
  const y = v3(b);
  return [(x[0] + (y[0] - x[0]) * t) * k, (x[1] + (y[1] - x[1]) * t) * k, (x[2] + (y[2] - x[2]) * t) * k];
}

export function luma3(c: Rgb | V3): number {
  const v = v3(c);
  return v[0] * 0.2126 + v[1] * 0.7152 + v[2] * 0.0722;
}

/** 0xRRGGBB of a float colour (clamped). */
export function hex3(c: V3): number {
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return (ch(c[0]) << 16) | (ch(c[1]) << 8) | ch(c[2]);
}

export interface Air {
  /** Sky colour straight up. */
  zenith: V3;
  /** Sky colour at the horizon, before the city's glow is added. */
  horizon: V3;
  /** The glow the city throws into the air near the horizon. */
  glow: V3;
}

export function airOf(theme: GLTheme): Air {
  const top = theme.skyTop;
  const bottom = theme.skyBottom;
  const haze = theme.haze;
  const fog = theme.fog;
  switch (theme.weather) {
    case "rain":
      return { zenith: mix3(top, BLACK3, 0.25), horizon: mix3(bottom, haze, 0.06), glow: mix3(haze, bottom, 0.3) };
    case "fog": {
      // Milky, not neon: the fog takes a third of its colour out and stays dark enough for drones and rings to pop.
      const l = luma3(fog);
      const milk = mix3(fog, [l, l, l], 0.32);
      return { zenith: mix3(top, milk, 0.44, 0.86), horizon: mix3(bottom, milk, 0.76, 0.84), glow: mix3(haze, milk, 0.6, 0.8) };
    }
    case "snow": {
      const snow = mix3(fog, WHITE3, 0.3);
      return { zenith: mix3(top, snow, 0.34), horizon: mix3(bottom, snow, 0.62), glow: mix3(haze, WHITE3, 0.35) };
    }
    default:
      return { zenith: mix3(top, BLACK3, 0.1), horizon: mix3(bottom, haze, 0.1), glow: mix3(haze, bottom, 0.25) };
  }
}
