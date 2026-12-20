/**
 * Foreground (stub): nothing yet. This layer owns what sits in front of the
 * play plane in the FRONT pass: sparse blurred silhouettes on parallax planes
 * above 1 (cables, antennas), rain close to the lens, speed lines.
 *
 * Start from `f.view.plane(out, 1.3)` for the plane transform and keep it
 * sparse and dark: nothing here may be mistaken for a platform or hide the
 * player (docs/RENDERER.md, "Readability contract").
 */
import type { Layer } from "../frame";

export class Foreground implements Layer {
  init(): void {}

  draw(): void {}

  dispose(): void {}
}
