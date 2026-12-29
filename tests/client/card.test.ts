import { describe, expect, it } from "vitest";
import { planQr } from "@/client/card/qr";
import { ringOf } from "@/client/card/ring";
import { STREET_Y } from "@/game/constants";
import { getLevel } from "@/game/generator";

describe("the course as a ring", () => {
  const level = getLevel("2026-12-24");
  const ring = ringOf(level, 500, 400, 100, 200);
  const length = level.finishX - level.start.x;
  const place = (share: number, height = 0): { angle: number; radius: number } => {
    const [x, y] = ring.at(level.start.x + length * share, STREET_Y - height);
    // 0 at the top, clockwise.
    const angle = Math.atan2(x - 500, 400 - y);
    return { angle: angle < 0 ? angle + 2 * Math.PI : angle, radius: Math.hypot(x - 500, y - 400) };
  };

  it("starts and ends at the top and runs clockwise", () => {
    const angles = [0, 0.25, 0.5, 0.75, 1].map((s) => place(s).angle);
    expect(angles).toEqual([...angles].sort((a, b) => a - b));
    expect(angles[0]).toBeLessThan(0.15);
    expect(angles[2]).toBeCloseTo(Math.PI, 1);
    expect(angles[4]).toBeGreaterThan(2 * Math.PI - 0.15);
  });

  it("has the street inside and keeps every height in the picture", () => {
    expect(place(0.3).radius).toBeCloseTo(100);
    const radii = [0, 400, 850, 900, 2000, 20_000].map((h) => place(0.3, h).radius);
    expect(radii).toEqual([...radii].sort((a, b) => a - b));
    expect(new Set(radii.slice(0, 5)).size).toBe(5);
    expect(radii.at(-1)).toBeLessThanOrEqual(200);
  });
});

describe("the QR code", () => {
  const city = "https://webhook.example/c/2026-12-24";
  const address = (length: number): string => `${city}/R`.padEnd(length, "a");

  it("carries the run while its squares are large enough to scan", () => {
    expect(planQr(address(200), city)).toMatchObject({ run: true, square: 6 });
    expect(planQr(address(458), city)).toMatchObject({ run: true, square: 5 });
  });

  it("leads to the city otherwise", () => {
    const plain = planQr(null, city);
    expect(plain.run).toBe(false);
    expect(plain.square).toBeGreaterThan(6);
    expect(planQr(address(459), city)).toEqual(plain);
    expect(planQr(address(6000), city)).toEqual(plain);
  });
});
