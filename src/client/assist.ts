/** Touch assist: a tap that would catch nothing useful becomes an auto-aim shot. Pure logic (no DOM). */
import type { Level } from "@/game/level";
import { type SimState, previewHook } from "@/game/sim";

/** From a roof, a hook on something below and closer than this (sideways) is the roof underfoot. */
const UNDERFOOT = 120;

/**
 * Would a manual shot at the offset (dx, dy) be wasted? It fires from exactly this state (nothing moves between
 * the press and its tick), so the preview is what the sim will do. A finger covers what it aims at and a touch
 * screen has no reticle, so most of a phone would otherwise be a dead zone for the first press.
 */
export function tapIsWasted(level: Level, s: Pick<SimState, "x" | "y" | "grounded" | "respawnTimer">, dx: number, dy: number): boolean {
  if (s.respawnTimer > 0) return true;
  if (s.grounded && dx < 0 && dy >= 0) return true;
  const l = Math.sqrt(dx * dx + dy * dy);
  const hit = previewHook(level, s.x, s.y, dx / l, dy / l);
  if (!hit) return true;
  return s.grounded && dy > 0 && hit.y >= s.y && Math.abs(hit.x - s.x) < UNDERFOOT;
}
