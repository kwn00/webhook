/**
 * Sky: the dome behind everything, one full-screen pass in SKY.
 *
 * Gradient from the palette's zenith to its horizon with the city's glow in
 * the haze colour, three sizes of stars, nebula veils, cloud bands, a striped
 * sun (warm palettes) or a cratered moon (cool ones), aurora on some clear
 * cool nights and a rare shooting star. The weather reshapes it: rain is a
 * heavy under-lit deck with lightning, fog a milky glow, snow a soft bright
 * overcast, clear a crisp starfield.
 *
 * Lightning belongs to this layer: it picks the strike times, writes
 * `f.env.lightning` (0..1, eased double flash), lights the scene through
 * `f.lights.global` and nudges the post flash. Strikes are a pure function of
 * `f.t` and the level seed (no state to restore): at most one per 12 s slot,
 * never closer than 8 s, and softer and bolt-less on `low`.
 *
 * The program is compiled per level: what the day does not need is compiled
 * out (see sky-shader.ts), so the per-pixel cost follows the weather.
 */
import { STREET_Y } from "@/game/constants";
import type { Level } from "@/game/level";
import { Blend } from "../core/context";
import type { Program } from "../core/shader";
import { Texture } from "../core/texture";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import { HORIZON_Z } from "../g3/city";
import type { GLTheme } from "../theme";
import type { Quality } from "../../../types";
import { type V3, WHITE3 as WHITE, airOf, luma3 as luma, mix3 as mix } from "./sky-air";
import { NOISE_SIZE, hash01, noisePixels } from "./sky-noise";
import { SKY_FS, SKY_VS } from "./sky-shader";

/** The sky plane: world-like units that barely scroll sideways and follow the far skyline vertically. */
const SKY_FX = 0.02;
const SKY_FY = 0.3;
const REF_Y = 1000;
/** Horizon line in sky-plane units (behind the far skyline's feet). */
const HORIZON = 1010;
/** Stars live in CSS px and drift a little against the camera: the deepest parallax of the picture. */
const STAR_FX = 0.012;
const STAR_FY = 0.03;
/** Camera x the sky is composed for (mid course): the sun/moon sits at its seeded spot there. */
const MID_X = 13000;

/** Lightning: one candidate strike per slot, between START and START + SPAN seconds into it (so strikes are >= 8 s apart). */
const SLOT = 12;
const STRIKE_START = 2;
const STRIKE_SPAN = 4;
const STRIKE_LIFE = 0.9;
/** Share of the lightning level that lights the cloud deck (the bolt itself keeps its full brightness). */
const SHEET = 0.72;
/** Shooting stars: one candidate per slot. */
const METEOR_SLOT = 7;
const METEOR_LIFE = 0.75;

/** Palettes whose night has a sun on the horizon; the others get a moon. */
const SUN_PALETTES = new Set(["synth", "sunset", "crimson"]);

function smooth01(x: number): number {
  const t = x < 0 ? 0 : x > 1 ? 1 : x;
  return t * t * (3 - 2 * t);
}

/** A flash pulse: eased rise over `rise` seconds from `at`, exponential decay with time constant `tau`. */
/** Time of slot `slot`'s lightning strike, or -1 when that slot stays dark. */
function strikeAt(seed: number, slot: number): number {
  return hash01(seed ^ 0x77, slot) < 0.85 ? slot * SLOT + STRIKE_START + STRIKE_SPAN * hash01(seed ^ 0x51, slot) : -1;
}

/** The first strike at or after time `t` on a rain day with this level seed (for tools that want to look at one). */
export function nextStrike(seed: number, t: number): number {
  for (let slot = Math.floor(t / SLOT); ; slot++) {
    const at = strikeAt(seed >>> 0, slot);
    if (at >= t) return at;
  }
}

function pulse(age: number, at: number, rise: number, tau: number): number {
  const a = age - at;
  if (a <= 0) return 0;
  return a < rise ? smooth01(a / rise) : Math.exp(-(a - rise) / tau);
}

export class Sky implements Layer {
  private rc: RenderCtx | null = null;
  private program: Program | null = null;
  private noise: Texture | null = null;
  private quality: Quality = "high";
  private level: Level | null = null;
  private theme: GLTheme | null = null;

  private seed = 0;
  private rain = false;
  private clear = false;
  private low = false;
  /** Sun/moon: offset from the view centre as a share of the view width, sky-plane y, radius, solidity. */
  private bodyFrac = 0.2;
  private bodyY = 760;
  private bodyR = 100;
  private bodySolid = 1;
  private starAmount = 0;
  private gradientH = 520;
  /** Nominal width of the view in world units (from the canvas shape), for placing the sun/moon. */
  private viewW = 1530;
  /** Flash colour (lightning) for lights and post. */
  private flashR = 0.8;
  private flashG = 0.88;
  private flashB = 1;

  init(rc: RenderCtx): void {
    this.rc = rc;
    this.quality = rc.quality;
    this.noise = Texture.fromData(rc.st, NOISE_SIZE, NOISE_SIZE, noisePixels(), { wrap: "repeat", mipmaps: true });
    this.measure(rc);
  }

  setQuality(q: Quality): void {
    if (q === this.quality) return;
    this.quality = q;
    // The quality is compiled into the program: rebuild it for the level on screen.
    if (this.level && this.theme) this.setLevel(this.level, this.theme);
  }

  resize(rc: RenderCtx): void {
    this.measure(rc);
  }

  /** Estimate the world width of the view the game camera uses for this canvas shape (see CameraRig.baseZoom). */
  private measure(rc: RenderCtx): void {
    const w = Math.max(1, rc.sizes.cssW);
    const h = Math.max(1, rc.sizes.cssH);
    const zoom = h > w * 1.1 ? Math.min(h / 1500, w / 950) : Math.min(h / 860, w / 1350);
    this.viewW = w / Math.max(zoom, 1e-3);
  }

  setLevel(level: Level, theme: GLTheme): void {
    const rc = this.rc;
    if (!rc) return;
    this.level = level;
    this.theme = theme;
    this.program?.dispose();
    this.program = null;

    const seed = level.seed >>> 0;
    const h = (n: number) => hash01(seed, n);
    const weather = theme.weather;
    const low = this.quality === "low";
    const sun = SUN_PALETTES.has(theme.palette.id);
    const aurora = weather === "clear" && !sun && h(11) < 0.7;
    this.seed = seed;
    this.rain = weather === "rain";
    this.clear = weather === "clear";
    this.low = low;

    let p: Program;
    try {
      p = rc.programs.create("sky", SKY_VS, SKY_FS, {
        W_CLEAR: weather === "clear",
        W_RAIN: weather === "rain",
        W_FOG: weather === "fog",
        W_SNOW: weather === "snow",
        BODY_SUN: sun,
        BODY_MOON: !sun,
        AURORA: aurora,
        LOW: low,
      });
    } catch (e) {
      // A sky that cannot compile draws nothing (the scene clear colour shows) instead of taking the frame down.
      console.error(e);
      return;
    }
    this.program = p;
    p.sampler("uNoise", 0);

    const haze = theme.haze;
    const fog = theme.fog;
    const top = theme.skyTop;
    const bottom = theme.skyBottom;
    const set = (name: string, c: V3) => p.u3f(name, c[0], c[1], c[2]);

    // ---- air: gradient, horizon glow, clouds
    const air = airOf(theme);
    const cTop = air.zenith;
    const cBottom = air.horizon;
    const glow = air.glow;
    let glowP: [number, number, number, number];
    let cloudDark: V3;
    let cloudLit: V3;
    let cloudP: [number, number, number, number];
    let solid = 1;
    let scatter = 0.2;
    let halo = 0.3;
    this.starAmount = 0;
    this.gradientH = 250;
    if (weather === "clear") {
      glowP = [0.3, 60, 0.13, 240];
      cloudDark = mix(top, bottom, 0.5, 0.9);
      cloudLit = mix(bottom, haze, 0.45, 0.95);
      cloudP = [0.52, 0.3, 0.72, 0.0032];
      this.starAmount = 1;
    } else if (weather === "rain") {
      glowP = [0.26, 84, 0.14, 260];
      this.gradientH = 320;
      cloudDark = mix(top, bottom, 0.3, 0.95);
      cloudLit = mix(bottom, haze, 0.28, 1.05);
      cloudP = [0, 1, 0.92, 0.0065];
      solid = 0;
      scatter = 0.05;
      halo = 0;
    } else if (weather === "fog") {
      glowP = [0.26, 130, 0.3, 430];
      cloudDark = mix(top, fog, 0.35);
      cloudLit = mix(fog, WHITE, 0.14);
      cloudP = [0, 1, 0.55, 0.0045];
      solid = 0.3;
      scatter = 0.34;
      halo = 0.22;
      this.gradientH = 540;
    } else {
      const snow = mix(fog, WHITE, 0.3);
      glowP = [0.18, 120, 0.22, 480];
      cloudDark = mix(top, snow, 0.3);
      cloudLit = mix(snow, WHITE, 0.2);
      cloudP = [0, 1, 0.6, 0.0055];
      solid = 0.2;
      scatter = 0.22;
      halo = 0.14;
      this.gradientH = 580;
    }
    set("uTop", cTop);
    set("uBottom", cBottom);
    set("uBelow", mix(cBottom, fog, 0.55));
    set("uGlow", glow);
    p.u4f("uGlowP", glowP[0], glowP[1], glowP[2], glowP[3]);
    set("uCloudDark", cloudDark);
    set("uCloudLit", cloudLit);
    p.u4f("uCloudP", cloudP[0], cloudP[1], cloudP[2], cloudP[3]);
    set("uNebA", mix(haze, theme.secondary, 0.35, 0.085));
    set("uNebB", mix(theme.primary, bottom, 0.45, 0.07));

    // ---- sun / moon
    this.bodySolid = solid;
    this.bodyFrac = 0.1 + 0.2 * h(1);
    if (sun) {
      this.bodyR = 118 + 34 * h(2);
      this.bodyY = HORIZON - this.bodyR * (0.55 + 0.35 * h(3)) - 150;
      // Hottest at the top, sinking into the haze colour at the bottom; never the street's danger red.
      // The top takes the warmest bright colour of the palette (a cyan accent must not become a cyan sun).
      const warm = (c: { r: number; b: number }) => c.r - c.b;
      const cands = [theme.accent, theme.secondary, theme.primary];
      let hi = cands[0];
      for (const c of cands) if (warm(c) + 1.5 * luma(c) > warm(hi) + 1.5 * luma(hi)) hi = c;
      const lowC = mix(haze, theme.secondary, luma(theme.secondary) > luma(haze) ? 0.45 : 0.2);
      set("uSun0", mix(hi, WHITE, 0.12));
      set("uSun1", mix(hi, lowC, 0.5));
      set("uSun2", lowC);
      p.u4f("uSunP", -0.12 + 0.2 * h(4), 5.2 + 2.2 * h(5), 0.62, 1.12);
      set("uBodyGlow", mix(lowC, hi, 0.35));
      // A sun lights the air around it, but the sky stays a night sky: the wide scatter is kept low so the upper
      // half of the frame does not turn into one bright field of the haze colour.
      p.u4f("uBodyP", scatter * 0.62, halo * 0.9, 0, 46);
    } else {
      this.bodyR = 62 + 30 * h(2);
      this.bodyY = HORIZON - 250 - 110 * h(3);
      set("uMoonCol", mix(WHITE, theme.primary, 0.2));
      // Phase: the lit limb points up and to one side; gibbous to crescent.
      const side = h(6) < 0.5 ? -1 : 1;
      const ph = 0.25 + 0.75 * h(7);
      const dx = side * (0.55 + 0.4 * h(8)) * (1 - ph * 0.5);
      const dy = -0.3 - 0.3 * h(9);
      const dz = ph - 0.35;
      const dl = Math.hypot(dx, dy, dz) || 1;
      p.u3f("uMoonDir", dx / dl, dy / dl, dz / dl);
      p.u4f("uMoonP", 1.28, 0.05, h(12), h(13));
      const craters = new Float32Array(15);
      for (let i = 0; i < 5; i++) {
        const a = h(20 + i) * Math.PI * 2;
        const r = Math.sqrt(h(30 + i)) * 0.72;
        craters[i * 3] = Math.cos(a) * r;
        craters[i * 3 + 1] = Math.sin(a) * r;
        craters[i * 3 + 2] = 0.09 + 0.2 * h(40 + i) * h(40 + i);
      }
      p.u3fv("uCrater", craters);
      set("uBodyGlow", mix(theme.primary, WHITE, 0.3));
      p.u4f("uBodyP", scatter * 0.8, halo, weather === "clear" ? 0.035 : 0, 40);
    }

    if (aurora) {
      set("uAur0", mix(theme.primary, theme.secondary, 0.25, 0.34));
      set("uAur1", mix(theme.secondary, theme.accent, 0.4, 0.24));
      p.u4f("uAurora", HORIZON - 255 - 80 * h(14), 40 + 26 * h(15), 0.8 + 0.4 * h(16), h(17) * 40);
    }

    // ---- lightning: a cold white with a breath of the day's primary
    const fc = mix(WHITE, theme.primary, 0.18);
    this.flashR = fc[0] * 0.92;
    this.flashG = fc[1] * 0.96;
    this.flashB = fc[2];
    if (weather === "rain") {
      p.u3f("uFlashCol", this.flashR, this.flashG, this.flashB);
      p.u4f("uFlash", 0, 0, 0, 0);
      p.u4f("uBolt", 0, HORIZON - 760, HORIZON - 30, 150);
    }
    if (weather === "clear") {
      p.u4f("uMeteor", 0, 0, 0, 0);
      p.u1f("uMeteorA", 0);
    }
  }

  /** Lightning envelope for this moment: writes `env.lightning`, lights the scene, sets the shader's flash. */
  update(f: FrameCtx): void {
    if (!this.rain) {
      f.env.lightning = 0;
      return;
    }
    const t = f.t;
    const slot = Math.floor(t / SLOT);
    const at = slot * SLOT + STRIKE_START + STRIKE_SPAN * hash01(this.seed ^ 0x51, slot);
    const age = t - at;
    let e = 0;
    if (age > 0 && age < STRIKE_LIFE && hash01(this.seed ^ 0x77, slot) < 0.85) {
      const power = 0.6 + 0.4 * hash01(this.seed ^ 0x99, slot);
      // Two eased pulses (the return stroke and its echo), then gone: two brightness changes in ~0.3 s, once per 8+ s.
      e = this.low ? 0.6 * pulse(age, 0, 0.06, 0.2) : Math.max(pulse(age, 0, 0.035, 0.075), 0.62 * pulse(age, 0.2, 0.04, 0.17));
      e *= power * (1 - smooth01((age - STRIKE_LIFE + 0.2) / 0.2));
    }
    f.env.lightning = e;
  }

  light(f: FrameCtx): void {
    const e = f.env.lightning;
    if (e <= 0.01) return;
    // The strike is told by the sky (the lit cloud deck, the bolt) and by lit surfaces answering it. No full-screen
    // flash on top: six systems react to one strike, and their sum has to stay comfortable to look at.
    f.lights.global(this.flashR * e * 0.24, this.flashG * e * 0.24, this.flashB * e * 0.24);
  }

  draw(f: FrameCtx, pass: Pass): void {
    const p = this.program;
    if (pass !== Pass.SKY || !p || !this.noise) return;
    const v = f.view;
    const z = v.zoom;
    const hw = (v.cssW * 0.5) / z;
    const hh = (v.cssH * 0.5) / z;
    const ex = v.camX * SKY_FX - (v.shakeX * SKY_FX) / z;
    // In the 3D city the sky begins where its ground ends: the glow and the sun stand on that line, not behind the ground.
    const line = f.world3 ? v.sy(f.world3.scene.cam.planeY(STREET_Y, HORIZON_Z)) / z : 0;
    const ey = f.world3 ? HORIZON + hh - line : REF_Y + (v.camY - REF_Y) * SKY_FY - (v.shakeY * SKY_FY) / z;
    const starX = v.camX * STAR_FX * z;
    const starY = v.camY * STAR_FY * z;

    f.st.setBlend(Blend.NONE);
    f.st.bindTexture(0, this.noise.handle);
    p.u4f("uRect", ex - hw, ey - hh, ex + hw, ey + hh);
    p.u4f("uCss", v.cssW, v.cssH, starX, starY);
    p.u4f("uSky", HORIZON, this.gradientH, this.starAmount, 1 / Math.max(v.density, 1e-3));
    const half = this.viewW * 0.5;
    const bx = MID_X * SKY_FX + Math.min(this.bodyFrac * this.viewW, half - this.bodyR - 40 - MID_X * SKY_FX);
    p.u4f("uBody", bx, this.bodyY, this.bodyR, this.bodySolid);

    if (this.rain) {
      const e = f.env.lightning;
      if (e > 0) {
        const slot = Math.floor(f.t / SLOT);
        const sx = ex + (hash01(this.seed ^ 0x33, slot) - 0.5) * hw * 1.7;
        const age = f.t - (slot * SLOT + STRIKE_START + STRIKE_SPAN * hash01(this.seed ^ 0x51, slot));
        // The channel itself shows on about half the strikes, and only while a pulse is fresh.
        const bolt = hash01(this.seed ^ 0xb1, slot) < 0.55 ? Math.max(pulse(age, 0, 0.02, 0.05), 0.5 * pulse(age, 0.2, 0.02, 0.06)) : 0;
        p.u4f("uFlash", e * SHEET, sx, bolt, hash01(this.seed ^ 0xc7, slot));
      } else {
        p.u4f("uFlash", 0, 0, 0, 0);
      }
    } else if (this.clear && !this.low) {
      const slot = Math.floor(f.t / METEOR_SLOT);
      const age = f.t - (slot * METEOR_SLOT + 1 + 4 * hash01(this.seed ^ 0x1d, slot));
      if (age > 0 && age < METEOR_LIFE && hash01(this.seed ^ 0x2f, slot) < 0.5) {
        const u = age / METEOR_LIFE;
        const dir = hash01(this.seed ^ 0x41, slot) < 0.5 ? -1 : 1;
        const x0 = v.cssW * (0.2 + 0.6 * hash01(this.seed ^ 0x43, slot)) + starX;
        const y0 = v.cssH * (0.05 + 0.25 * hash01(this.seed ^ 0x47, slot)) + starY;
        const travel = 150 + 170 * u;
        const len = 90 * Math.sin(Math.PI * Math.min(1, u * 1.4));
        const dx = dir * 0.9;
        const dy = 0.44;
        const hx = x0 + dx * travel * u * 1.6;
        const hy = y0 + dy * travel * u * 1.6;
        p.u4f("uMeteor", hx, hy, hx - dx * len, hy - dy * len);
        p.u1f("uMeteorA", Math.sin(Math.PI * u));
      } else {
        p.u1f("uMeteorA", 0);
      }
    }
    p.use();
    f.st.drawFullscreen();
  }

  dispose(): void {
    this.program?.dispose();
    this.noise?.dispose();
    this.program = null;
    this.noise = null;
    this.rc = null;
    this.level = null;
    this.theme = null;
  }
}
