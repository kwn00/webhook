/**
 * First-run coaching: which short prompt fits what the player is doing right
 * now. Pure logic (no DOM); the HUD shows it until the player has reached the
 * first checkpoint once.
 */
import type { SimState } from "@/game/sim";

/**
 * - `press`: on a roof or falling with nothing hooked: hold to throw the rope
 * - `hold`: hooked and swinging down: keep holding
 * - `release`: past the hook and rising: let go now
 * - `zip`: hooked a roof edge: keep holding, it pulls you up
 * - `fell`: waiting to respawn
 */
export type CoachStep = "press" | "hold" | "release" | "zip" | "fell";

type CoachView = Pick<SimState, "x" | "vx" | "vy" | "hooked" | "hookX" | "ropeLen" | "ledge" | "grounded" | "respawnTimer">;

/** Prompt for this moment, or null while the player is flying up after a release (nothing to do). */
export function coachStep(s: CoachView): CoachStep | null {
  if (s.respawnTimer > 0) return "fell";
  if (!s.hooked) return s.grounded || s.vy > 40 ? "press" : null;
  if (s.ledge >= 0) return "zip";
  // Past the hook by a good part of the rope and still rising: the release that carries furthest.
  const past = (s.x - s.hookX) * (s.vx >= 0 ? 1 : -1);
  return s.vx > 120 && s.vy < -60 && past > s.ropeLen * 0.22 ? "release" : "hold";
}
