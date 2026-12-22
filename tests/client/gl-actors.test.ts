/** The courier follows the player view in every phase, and nothing stretches when it jumps. */
import { describe, expect, it } from "vitest";
import { MAX_SPEED } from "@/game/constants";
import type { GamePhase, PlayerView } from "@/client/types";
import type { FrameCtx } from "@/client/render/gl/frame";
import { Actors } from "@/client/render/gl/layers/actors";
import { DEFAULT_PALETTE, buildGLTheme } from "@/client/render/gl/theme";
import { teleported } from "@/client/render/motion";

const DT = 1 / 60;
const theme = buildGLTheme(DEFAULT_PALETTE, "clear");

function stage(): { actors: Actors; play: (p: Partial<PlayerView>, phase?: GamePhase, dt?: number) => void } {
  const actors = new Actors();
  let t = 10;
  const play = (p: Partial<PlayerView>, phase: GamePhase = "ready", dt = DT): void => {
    t += dt;
    const player: PlayerView = { x: 0, y: 0, vx: 0, vy: 0, speed: Math.hypot(p.vx ?? 0, p.vy ?? 0), grounded: false, hooked: false, hookX: 0, hookY: 0, ledge: false, respawning: false, finished: false, ...p };
    actors.update({ t, dt, env: { wind: 0 }, theme, particles: { emit() {} }, frame: { player, aim: null, ghosts: [], phase } } as unknown as FrameCtx);
  };
  return { actors, play };
}

/** Farthest scarf node from the player. */
function scarfReach(a: Actors, x: number, y: number): number {
  const s = a.player.scarf;
  let far = 0;
  for (let i = 0; i < s.n; i++) far = Math.max(far, Math.hypot(s.x[i] - x, s.y[i] - y));
  return far;
}

const trail = (a: Actors): number => (a as unknown as { trail: { count: number } }).trail.count;

describe("a run shown while the phase is ready", () => {
  it("poses the hero from the player view: swinging on the rope, not standing on the start roof", () => {
    for (const phase of ["ready", "loading", "running"] as const) {
      const { actors, play } = stage();
      for (let i = 0; i < 30; i++) play({ x: i * 20, y: 0, vx: 1200, hooked: true, hookX: i * 20 + 250, hookY: -250 }, phase);
      expect(actors.player.live).toBe(true);
      expect(actors.player.rope).toBeGreaterThan(0.9);
      // The body hangs along the rope: 45 degrees.
      expect(actors.player.rot).toBeCloseTo(Math.PI / 4, 1);
      expect(trail(actors)).toBe(30);
    }
  });

  it.each([
    ["the loop of a demo run", 26000, -900],
    ["a restart a few hundred units into the run", 330, 60],
    ["a respawn above the crash", 0, 300],
  ])("starts afresh after %s", (_, dx, dy) => {
    const { actors, play } = stage();
    // 40 frames of flight that end at (dx, dy), then the hero stands at the origin.
    for (let x = dx - 975; x <= dx; x += 25) play({ x, y: dy, vx: 1500, hooked: true, hookX: x + 200, hookY: dy - 200 });
    expect(trail(actors)).toBeGreaterThan(20);
    play({ x: 0, y: 0, grounded: true });
    expect(trail(actors)).toBe(1);
    expect(scarfReach(actors, 0, 0)).toBeLessThan(120);
    play({ x: 0, y: 0, grounded: true });
    expect(scarfReach(actors, 0, 0)).toBeLessThan(120);
    expect(actors.player.rope).toBe(0);
  });

  it("keeps the trail of a fast flight drawn at a low frame rate", () => {
    const { actors, play } = stage();
    for (let i = 0; i < 10; i++) play({ x: i * MAX_SPEED * 0.1, y: 0, vx: MAX_SPEED }, "running", 0.1);
    expect(trail(actors)).toBe(10);
  });
});

describe("teleported", () => {
  it("tells a jump from flight at any frame rate", () => {
    for (const dt of [1 / 144, 1 / 60, 1 / 30, 0.1]) expect(teleported(MAX_SPEED * dt, 0, dt)).toBe(false);
    expect(teleported(MAX_SPEED * (1 / 30), 0, 1 / 60)).toBe(false);
    expect(teleported(0, 300, 1 / 60)).toBe(true);
    expect(teleported(-2000, 0, 0.1)).toBe(true);
  });
});
