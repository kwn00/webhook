import { MAX_SPEED } from "@/game/constants";

/**
 * Did a body get from one frame to the next by other means than flying: respawn, restart, the start or the loop of a
 * demo run? Then nothing that follows it (trail, scarf, rope) may stretch from the old place to the new one.
 * `dt` is the time between the two frames in seconds; the slack covers a frame that was drawn late.
 */
export function teleported(dx: number, dy: number, dt: number): boolean {
  const reach = 90 + 1.5 * MAX_SPEED * dt;
  return dx * dx + dy * dy > reach * reach;
}
