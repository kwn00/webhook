import { describe, expect, it } from "vitest";
import { AIM_CLAMP } from "@/game/constants";
import { Rng } from "@/game/rng";
import { gridAim, gridIndex, snapAim } from "@/share/aim";

describe("aim grid", () => {
  it("keeps the direction to about a tenth of a degree", () => {
    const rng = new Rng(5);
    let worst = 0;
    let offGrid = 0;
    for (let i = 0; i < 200_000; i++) {
      const reach = i % 2 ? AIM_CLAMP : 60;
      const x = rng.int(-reach, reach);
      const y = rng.int(-reach, reach);
      if (x === 0 && y === 0) continue;
      const [gx, gy] = snapAim(x, y);
      if (gridIndex(gx, gy) === null) offGrid++;
      worst = Math.max(worst, Math.abs(Math.atan2(x * gy - y * gx, x * gx + y * gy)));
    }
    expect(offGrid).toBe(0);
    expect((worst * 180) / Math.PI).toBeLessThan(0.1125);
  });

  it("numbers every direction", () => {
    for (let i = 0; i < 2048; i++) {
      const [x, y] = gridAim(i);
      expect(gridAim(gridIndex(x, y)!)).toEqual([x, y]);
    }
    for (const [x, y] of [[0, 0], [255, 100], [256, 256], [257, 0], [256, 0.5]]) expect(gridIndex(x, y)).toBeNull();
  });

  it("handles the edges", () => {
    expect(snapAim(0, 0)).toEqual([0, 0]);
    expect(snapAim(1, 1)).toEqual([256, 255]);
    expect(snapAim(-300, 300)).toEqual([-256, 255]);
    expect(snapAim(3, -4000)).toEqual([0, -256]);
    // "-0" would not survive the input log.
    expect(Object.is(snapAim(-1, -4000)[0], 0)).toBe(true);
  });
});
