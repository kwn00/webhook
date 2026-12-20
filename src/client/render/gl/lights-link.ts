/**
 * The one thing `Lights` and `Post` share: a tiny per-context record of the
 * frame's "whole scene" light, so a lightning flash can both light the surfaces
 * (light buffer) and lift the exposure (composite) without either class
 * knowing the other.
 *
 * It is keyed by the `GLState` both were built with, so every renderer (and
 * every rebuild after a context restore) gets its own record and nothing
 * outlives its context. Plain numbers only: no GPU objects live here.
 */
import type { GLState } from "./core/context";

export interface LensLink {
  /** 0..1 lightning level of this frame. Written by `Post.update` (from the environment), read by `Lights.render`. */
  lightning: number;
  /** Brightness of the global light term the light buffer was cleared with this frame (lightning included). Written by `Lights.render`, read by `Post.render`. */
  globalLuma: number;
}

const links = new WeakMap<GLState, LensLink>();

export function lensLink(st: GLState): LensLink {
  let l = links.get(st);
  if (!l) {
    l = { lightning: 0, globalLuma: 0 };
    links.set(st, l);
  }
  return l;
}

/** Colour of a lightning flash on lit surfaces (cool white), per unit of lightning. */
export const LIGHTNING_R = 0.62;
export const LIGHTNING_G = 0.74;
export const LIGHTNING_B = 0.95;
