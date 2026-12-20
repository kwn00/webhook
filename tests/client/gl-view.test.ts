import { describe, expect, it } from "vitest";
import { View } from "@/client/render/gl/view";

function view(cssW = 1280, cssH = 720, pixelW = 1920, pixelH = 1080): View {
  const v = new View();
  v.setSize(cssW, cssH, pixelW, pixelH);
  return v;
}

/** Apply a view transform to a point: clip space, y up. */
function clip(t: Float32Array, x: number, y: number): [number, number] {
  return [x * t[0] + t[2], y * t[1] + t[3]];
}

/** CSS px -> clip space of a view. */
function cssToClip(v: View, sx: number, sy: number): [number, number] {
  return [(sx / v.cssW) * 2 - 1, 1 - (sy / v.cssH) * 2];
}

describe("gl View", () => {
  it("maps CSS px to clip space", () => {
    const v = view();
    expect(clip(v.screen, 0, 0)).toEqual([-1, 1]);
    const [x, y] = clip(v.screen, 1280, 720);
    expect(x).toBeCloseTo(1, 6);
    expect(y).toBeCloseTo(-1, 6);
    expect(clip(v.screen, 640, 360)[0]).toBeCloseTo(0, 6);
    expect(v.dpr).toBeCloseTo(1.5, 6);
  });

  it("puts the camera position at the screen centre (plus shake)", () => {
    const v = view();
    v.setCamera({ x: 5000, y: 900, zoom: 0.8, shakeX: 0, shakeY: 0 });
    const [cx, cy] = clip(v.world, 5000, 900);
    expect(cx).toBeCloseTo(0, 5);
    expect(cy).toBeCloseTo(0, 5);
    expect(v.sx(5000)).toBeCloseTo(640, 6);
    expect(v.sy(900)).toBeCloseTo(360, 6);

    v.setCamera({ x: 5000, y: 900, zoom: 0.8, shakeX: 12, shakeY: -7 });
    expect(v.sx(5000)).toBeCloseTo(652, 6);
    expect(v.sy(900)).toBeCloseTo(353, 6);
  });

  it("agrees between the world transform and sx/sy", () => {
    const v = view(844, 390, 1688, 780);
    v.setCamera({ x: 12345.5, y: 1010.25, zoom: 0.4537, shakeX: 3.5, shakeY: -2.25 });
    for (const [wx, wy] of [
      [12345.5, 1010.25],
      [11800, 700],
      [13100, 1500],
    ]) {
      const [cx, cy] = clip(v.world, wx, wy);
      const [ex, ey] = cssToClip(v, v.sx(wx), v.sy(wy));
      expect(cx).toBeCloseTo(ex, 4);
      expect(cy).toBeCloseTo(ey, 4);
    }
  });

  it("round-trips world <-> screen", () => {
    const v = view();
    v.setCamera({ x: 2222, y: 1234, zoom: 1.37, shakeX: -4, shakeY: 9 });
    for (const [wx, wy] of [
      [0, 0],
      [2222, 1234],
      [-700, 2200],
      [26000, 300],
    ]) {
      expect(v.wx(v.sx(wx))).toBeCloseTo(wx, 6);
      expect(v.wy(v.sy(wy))).toBeCloseTo(wy, 6);
    }
    expect(v.px(10) * v.zoom).toBeCloseTo(10, 9);
    expect(v.density).toBeCloseTo(1.37 * 1.5, 9);
  });

  it("reports the visible world rectangle, grown by the shake", () => {
    const v = view();
    v.setCamera({ x: 1000, y: 800, zoom: 2, shakeX: 0, shakeY: 0 });
    expect([v.x0, v.y0, v.x1, v.y1]).toEqual([680, 620, 1320, 980]);
    // The rectangle's corners are the screen's corners.
    expect(v.sx(v.x0)).toBeCloseTo(0, 6);
    expect(v.sy(v.y1)).toBeCloseTo(720, 6);
    v.setCamera({ x: 1000, y: 800, zoom: 2, shakeX: 10, shakeY: -6 });
    expect([v.x0, v.y0, v.x1, v.y1]).toEqual([675, 617, 1325, 983]);
    // Everything on screen is inside it whichever way the shake points.
    expect(v.wx(0)).toBeGreaterThanOrEqual(v.x0);
    expect(v.wx(1280)).toBeLessThanOrEqual(v.x1);
    expect(v.wy(0)).toBeGreaterThanOrEqual(v.y0);
    expect(v.wy(720)).toBeLessThanOrEqual(v.y1);
  });

  it("culls with overlaps() and near()", () => {
    const v = view();
    v.setCamera({ x: 1000, y: 800, zoom: 2, shakeX: 0, shakeY: 0 });
    expect(v.overlaps(700, 700, 50, 50)).toBe(true);
    expect(v.overlaps(600, 700, 50, 50)).toBe(false);
    expect(v.overlaps(600, 700, 50, 50, 40)).toBe(true);
    expect(v.overlaps(0, 0, 5000, 5000)).toBe(true);
    expect(v.near(670, 800, 5)).toBe(false);
    expect(v.near(670, 800, 15)).toBe(true);
    expect(v.near(1000, 990, 5)).toBe(false);
  });

  it("makes parallax plane 1 identical to the world transform", () => {
    const v = view();
    v.setCamera({ x: 4321, y: 987, zoom: 0.77, shakeX: 5, shakeY: 3 });
    const t = v.plane(new Float32Array(4), 1);
    expect(Array.from(t)).toEqual(Array.from(v.world));
    const r = v.planeRect(new Float32Array(4), 1);
    expect(r[0]).toBeCloseTo(v.x0, 3);
    expect(r[1]).toBeCloseTo(v.y0, 3);
    expect(r[2]).toBeCloseTo(v.x1, 3);
    expect(r[3]).toBeCloseTo(v.y1, 3);
  });

  it("scrolls a parallax plane at a fraction of the camera's motion", () => {
    const v = view();
    const t = new Float32Array(4);
    const at = (camX: number, camY: number) => {
      v.setCamera({ x: camX, y: camY, zoom: 1, shakeX: 0, shakeY: 0 });
      v.plane(t, 0.25, 0.5, 0, 1000);
      return clip(t, 300, 900);
    };
    const [x0, y0] = at(0, 1000);
    const [x1, y1] = at(4000, 1400);
    // 4000 world units of camera travel move the plane 1000 units = 1000 CSS px = 2000/1280 clip.
    expect(x0 - x1).toBeCloseTo((0.25 * 4000 * 2) / 1280, 5);
    // 400 down at factor 0.5 = 200 px = 400/720 clip (clip y is up, so the point rises).
    expect(y1 - y0).toBeCloseTo((0.5 * 400 * 2) / 720, 5);
    // At the reference height plane y equals world y: 900 is 100 px above the centre.
    expect(y0).toBeCloseTo((100 * 2) / 720, 5);
    // Factor 0 never scrolls.
    v.setCamera({ x: 0, y: 0, zoom: 1, shakeX: 0, shakeY: 0 });
    const still = Array.from(v.plane(new Float32Array(4), 0));
    v.setCamera({ x: 9999, y: 777, zoom: 1, shakeX: 0, shakeY: 0 });
    expect(Array.from(v.plane(new Float32Array(4), 0))).toEqual(still);
  });

  it("gives the visible rectangle of a parallax plane", () => {
    const v = view();
    v.setCamera({ x: 8000, y: 1200, zoom: 0.5, shakeX: 0, shakeY: 0 });
    const t = v.plane(new Float32Array(4), 0.3, 0.8, 100, 1000, 1.5);
    const r = v.planeRect(new Float32Array(4), 0.3, 0.8, 100, 1000, 1.5);
    // The rectangle's corners land on the clip-space corners.
    const [lx, ty] = clip(t, r[0], r[1]);
    const [rx, by] = clip(t, r[2], r[3]);
    expect(lx).toBeCloseTo(-1, 4);
    expect(ty).toBeCloseTo(1, 4);
    expect(rx).toBeCloseTo(1, 4);
    expect(by).toBeCloseTo(-1, 4);
    // Scale 1.5 at zoom 0.5: one plane unit is 0.75 CSS px.
    expect(r[2] - r[0]).toBeCloseTo(1280 / 0.75, 3);
  });

  it("survives a degenerate camera", () => {
    const v = view();
    v.setCamera({ x: NaN, y: Infinity, zoom: 0, shakeX: NaN, shakeY: 0 });
    for (const n of [...v.world, v.x0, v.y0, v.x1, v.y1]) expect(Number.isFinite(n)).toBe(true);
  });
});
