/** The whole course bent into a circle: start and finish at the top, clockwise, the street inside, the sky outside. */
import { STREET_Y } from "@/game/constants";
import type { Level } from "@/game/level";

export interface Ring {
  cx: number;
  cy: number;
  /** Radius of the street, and of the highest thing that can be drawn. */
  inner: number;
  outer: number;
  /** The stretch of the course it shows. */
  x0: number;
  x1: number;
  /** Pixels per unit along the course, at rooftop height. */
  scale: number;
  /** Pixels per unit of height. */
  rise: number;
  /** A point of the level on the picture. */
  at(x: number, y: number): [number, number];
}

/** What lies before the start and behind the finish. */
const MARGIN = 330;
/** Angle left open between the two ends. */
const GAP = 0.05;
/** Heights above the street in units: up to the knee they are true, above it they are squeezed under the ceiling. */
const KNEE = 850;
const CEILING = 1080;
const ROOFS = 450;

/** Never reaches CEILING, so no swing leaves the picture however high it goes. */
function squeeze(height: number): number {
  const room = CEILING - KNEE;
  return height > KNEE ? KNEE + room * (1 - Math.exp((KNEE - height) / room)) : height;
}

export function ringOf(level: Pick<Level, "start" | "finishX">, cx: number, cy: number, inner: number, outer: number): Ring {
  const x0 = level.start.x - MARGIN;
  const x1 = level.finishX + MARGIN;
  const span = 2 * Math.PI - GAP;
  const rise = (outer - inner) / CEILING;
  return {
    cx,
    cy,
    inner,
    outer,
    x0,
    x1,
    scale: (span * (inner + ROOFS * rise)) / (x1 - x0),
    rise,
    at(x, y) {
      const angle = -Math.PI / 2 + GAP / 2 + ((x - x0) / (x1 - x0)) * span;
      const r = inner + squeeze(STREET_Y - y) * rise;
      return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r];
    },
  };
}
