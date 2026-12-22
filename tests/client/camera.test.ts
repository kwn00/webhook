import { describe, expect, it } from "vitest";
import { CameraRig, respawnPan } from "@/client/camera";
import { RESPAWN_TICKS } from "@/game/constants";
import { INPUT_RESPAWN, createSim, step } from "@/game/sim";
import { playBot } from "@/game/bot";
import { generateLevel } from "@/game/generator";
import { InputFeeder } from "@/game/replay";

const SIZES = [
  [1280, 720],
  [844, 390],
  [390, 844],
] as const;

describe("camera", () => {
  it("shows the crash first and arrives as control returns", () => {
    expect(respawnPan(RESPAWN_TICKS, 0)).toBe(0);
    expect(respawnPan(RESPAWN_TICKS - 10, 1)).toBe(0);
    expect(respawnPan(RESPAWN_TICKS - 14, 0.5)).toBeGreaterThan(0);
    expect(respawnPan(1, 1)).toBe(1);
  });

  // 8 ticks a frame is 15 fps.
  it.each([1, 2, 4, 8])("has the hero in view when the respawn is over (%d ticks per frame)", (ticksPerFrame) => {
    const level = generateLevel("2026-12-22");
    const run = playBot(level);
    for (const [w, h] of SIZES) {
      // Give up at different places of a run, so the way back is short, long, or from high up.
      for (let at = 400; at < run.ticks - 200; at += 350) {
        const s = createSim(level);
        const feeder = new InputFeeder(run.events);
        const rig = new CameraRig();
        rig.resize(w, h);
        rig.snap(s.x, s.y);
        while (s.tick < at) {
          step(level, s, feeder.at(s.tick));
          rig.follow(s.x, s.y, s.vx, s.vy, 1 / 120);
        }
        if (s.respawnTimer > 0) continue;
        step(level, s, [{ tick: s.tick, code: INPUT_RESPAWN, dx: 0, dy: 0 }]);
        const dt = ticksPerFrame / 120;
        let last = { x: rig.cam.x, y: rig.cam.y };
        let far = 0;
        const start = { ...last };
        while (s.respawnTimer > 0) {
          const p = respawnPan(s.respawnTimer, 1);
          if (p > 0) rig.pan(s.safeX, s.safeY, p, dt);
          else rig.follow(s.x, s.y, s.vx, s.vy, dt);
          far = Math.max(far, Math.hypot(rig.cam.x - last.x, rig.cam.y - last.y));
          last = { x: rig.cam.x, y: rig.cam.y };
          for (let i = 0; i < ticksPerFrame && s.respawnTimer > 0; i++) step(level, s, null);
        }
        rig.follow(s.x, s.y, s.vx, s.vy, dt);
        const p = rig.worldToScreen(s.x, s.y);
        expect(p.x / w).toBeGreaterThan(0.2);
        expect(p.x / w).toBeLessThan(0.6);
        expect(p.y / h).toBeGreaterThan(0.3);
        expect(p.y / h).toBeLessThan(0.95);
        // Settled: the next moment does not move the picture under the finger that is about to press.
        const settled = rig.cam.x;
        for (let i = 0; i < 20; i++) rig.follow(s.safeX, s.safeY, 0, 0, 1 / 60);
        expect(Math.abs(rig.cam.x - settled)).toBeLessThan(2);
        // No whip: at 60 fps no frame covers more than a tenth of the way.
        const way = Math.hypot(settled - start.x, rig.cam.y - start.y);
        if (ticksPerFrame === 2 && way > 500) expect(far / way).toBeLessThan(0.1);
      }
    }
  });

  it("frames the hero beside the cards with an offset", () => {
    const rig = new CameraRig();
    rig.resize(1000, 600);
    rig.snap(0, 1000);
    const plain = rig.worldToScreen(0, 1000).x;
    rig.offsetX = -0.2;
    rig.snap(0, 1000);
    expect(rig.worldToScreen(0, 1000).x - plain).toBeCloseTo(200);
  });
});
