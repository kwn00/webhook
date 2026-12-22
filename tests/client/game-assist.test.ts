import { describe, expect, it } from "vitest";
import { tapIsWasted } from "@/client/assist";
import { CameraRig } from "@/client/camera";
import { HOOK_RANGE } from "@/game/constants";
import { addDays } from "@/game/day";
import { generateLevel } from "@/game/generator";
import type { Level } from "@/game/level";
import { INPUT_PRESS, INPUT_PRESS_AUTO, createSim, step } from "@/game/sim";

/** Hold a first press for a second: how far does the player get? */
function firstPress(level: Level, dx: number, dy: number): number {
  const s = createSim(level);
  const auto = tapIsWasted(level, s, dx, dy);
  let best = s.x;
  for (let t = 0; t < 120; t++) {
    step(level, s, t > 0 ? null : [auto ? { tick: 0, code: INPUT_PRESS_AUTO, dx: 0, dy: 0 } : { tick: 0, code: INPUT_PRESS, dx, dy }]);
    best = Math.max(best, s.x);
  }
  return best - level.start.x;
}

describe("touch assist", () => {
  it.each([
    [844, 390],
    [390, 844],
  ])("the first tap gets the player going, wherever it lands on %dx%d", (w, h) => {
    const GRID = 7;
    const dead: string[] = [];
    for (let i = 0, day = "2026-12-19"; i < 40; i++, day = addDays(day, 1)) {
      const level = generateLevel(day);
      const rig = new CameraRig();
      rig.resize(w, h);
      rig.snap(level.start.x, level.start.y);
      for (let k = 0; k < GRID * GRID; k++) {
        const p = rig.screenToWorld((((k % GRID) + 0.5) / GRID) * w, ((Math.floor(k / GRID) + 0.5) / GRID) * h);
        const dx = Math.round(p.x - level.start.x);
        const dy = Math.round(p.y - level.start.y);
        if (firstPress(level, dx, dy) < 150) dead.push(`${day} ${dx},${dy}`);
      }
    }
    expect(dead).toEqual([]);
  });

  it("leaves a tap that catches something alone", () => {
    const level = generateLevel("2026-12-22");
    let aimed = 0;
    for (const a of level.anchors) {
      const s = { ...createSim(level), x: a.x - 200, y: a.y + 300, grounded: false };
      if (tapIsWasted(level, s, 200, -300)) continue;
      aimed++;
      // The same drone from the same place, but the hero is not there yet: nobody can aim during the respawn freeze.
      expect(tapIsWasted(level, { ...s, respawnTimer: 5 }, 200, -300)).toBe(true);
    }
    expect(aimed).toBeGreaterThan(level.anchors.length * 0.8);
  });

  it("does not shoot at the roof underfoot, behind the player, or into nothing", () => {
    const level = generateLevel("2026-12-22");
    const s = createSim(level);
    expect(tapIsWasted(level, s, 20, 200)).toBe(true);
    expect(tapIsWasted(level, s, -300, 40)).toBe(true);
    expect(tapIsWasted(level, { ...s, y: -HOOK_RANGE * 3 }, 100, -100)).toBe(true);
  });
});
