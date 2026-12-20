import { describe, expect, it } from "vitest";
import { DANGER, DEFAULT_PALETTE, buildGLTheme, litAlbedo, mixHex, parseColor, rgb } from "@/client/render/gl/theme";
import { PALETTES } from "@/game/generator";
import type { Weather } from "@/game/level";

const WEATHERS: Weather[] = ["clear", "rain", "fog", "snow"];

describe("gl theme colours", () => {
  it("parses hex colours", () => {
    expect(parseColor("#ff2448")).toBe(0xff2448);
    expect(parseColor("00F0ff")).toBe(0x00f0ff);
    expect(parseColor(" #abc ")).toBe(0xaabbcc);
    expect(parseColor("#12345678")).toBe(0x123456);
    expect(parseColor("")).toBe(0xffffff);
    expect(parseColor("rgb(1,2,3)")).toBe(0xffffff);
    expect(parseColor("#12")).toBe(0xffffff);
  });

  it("converts to float triples and back", () => {
    const c = rgb(0x336699);
    expect(c.hex).toBe(0x336699);
    expect(c.r).toBeCloseTo(0x33 / 255, 9);
    expect(c.g).toBeCloseTo(0x66 / 255, 9);
    expect(c.b).toBeCloseTo(0x99 / 255, 9);
    expect(Array.from(c.v)).toEqual([Math.fround(c.r), Math.fround(c.g), Math.fround(c.b)]);
    expect(rgb(0x1ff0000).hex).toBe(0xff0000);
  });

  it("mixes linearly and clamps t", () => {
    expect(mixHex(0x000000, 0xffffff, 0.5)).toBe(0x808080);
    expect(mixHex(0x102030, 0x405060, 0)).toBe(0x102030);
    expect(mixHex(0x102030, 0x405060, 1)).toBe(0x405060);
    expect(mixHex(0x102030, 0x405060, 7)).toBe(0x405060);
    expect(mixHex(0xff0000, 0x0000ff, 0.25)).toBe(0xbf0040);
  });

  it("builds a theme from every palette and weather", () => {
    for (const p of [...PALETTES, DEFAULT_PALETTE]) {
      for (const w of WEATHERS) {
        const th = buildGLTheme(p, w);
        expect(th.primary.hex).toBe(parseColor(p.primary));
        expect(th.secondary.hex).toBe(parseColor(p.secondary));
        expect(th.accent.hex).toBe(parseColor(p.accent));
        expect(th.skyTop.hex).toBe(parseColor(p.skyTop));
        expect(th.danger.hex).toBe(DANGER);
        expect(th.danger.hex).toBe(0xff2448);
        expect(th.windows.length).toBeGreaterThanOrEqual(1);
        expect(th.windows.length).toBeLessThanOrEqual(3);
        expect(th.fogDensity).toBeGreaterThan(0);
        expect(th.fogDensity).toBeLessThanOrEqual(1);
        for (const c of [th.ambient, th.fog, th.buildingLit, th.metalLit, th.primaryHot]) {
          for (const ch of [c.r, c.g, c.b]) {
            expect(ch).toBeGreaterThanOrEqual(0);
            expect(ch).toBeLessThanOrEqual(1);
          }
        }
        // Dim, never black: lit surfaces must stay visible where no light reaches.
        const amb = Math.max(th.ambient.r, th.ambient.g, th.ambient.b);
        expect(amb).toBeGreaterThan(0.25);
        expect(amb).toBeLessThan(0.6);
      }
    }
  });

  it("makes hot variants brighter than their base", () => {
    const th = buildGLTheme(PALETTES[0], "clear");
    for (const [base, hot] of [
      [th.primary, th.primaryHot],
      [th.secondary, th.secondaryHot],
      [th.accent, th.accentHot],
      [th.danger, th.dangerHot],
    ]) {
      expect(hot.r).toBeGreaterThanOrEqual(base.r);
      expect(hot.g).toBeGreaterThanOrEqual(base.g);
      expect(hot.b).toBeGreaterThanOrEqual(base.b);
      expect(hot.r + hot.g + hot.b).toBeGreaterThan(base.r + base.g + base.b);
    }
  });

  it("derives lit albedos that reproduce the palette colour under ambient light", () => {
    for (const p of PALETTES) {
      for (const w of WEATHERS) {
        const th = buildGLTheme(p, w);
        for (const [flat, lit] of [
          [th.building, th.buildingLit],
          [th.buildingTop, th.buildingTopLit],
          [th.decor, th.decorLit],
        ]) {
          // albedo * ambient, within 8-bit rounding of the albedo.
          expect(lit.r * th.ambient.r).toBeCloseTo(flat.r, 2);
          expect(lit.g * th.ambient.g).toBeCloseTo(flat.g, 2);
          expect(lit.b * th.ambient.b).toBeCloseTo(flat.b, 2);
        }
        expect(litAlbedo(th.building, th.ambient).hex).toBe(th.buildingLit.hex);
      }
    }
  });

  it("uses a thicker, lighter fog on fog days", () => {
    const clear = buildGLTheme(PALETTES[1], "clear");
    const fog = buildGLTheme(PALETTES[1], "fog");
    expect(fog.fogDensity).toBeGreaterThan(clear.fogDensity);
    expect(fog.fog.r + fog.fog.g + fog.fog.b).toBeGreaterThan(clear.fog.r + clear.fog.g + clear.fog.b);
  });
});
