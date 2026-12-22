/**
 * Weather: the air between the camera and the city.
 *
 *   rain   three depth layers of motion-blurred streaks (far ones behind the
 *          play plane, near ones out of focus in front of the lens), splashes
 *          and ripples where it meets the roofs in view, drips under
 *          billboards / bridges / roof corners, a mist band over the street
 *   snow   soft flakes at three depths that flutter and drift, plus a few big
 *          out-of-focus ones close to the lens
 *   fog    rolling banks behind the play plane (so roof edges, drones and the
 *          player stay crisp) and a thicker band hugging the street
 *   clear  sparse dust motes and a few embers that only show where light is
 *
 * Everything that falls is one static instance buffer drawn by one program:
 * an instance is a capsule whose head sits at a seeded spot of a screen tile,
 * scrolled by a per-group offset (9 groups = 3 depths x 3 speeds) and wrapped
 * with `mod`, so the CPU only integrates 9 offsets per frame. The capsule's
 * length is the group's velocity relative to the camera times a shutter time:
 * rain leans with the wind and smears sideways when the player is fast.
 * Instances sample the light buffer at their head, so rain and snow passing a
 * neon sign pick up its colour.
 *
 * Also owns `env.wind` (slow seeded gusts, stronger in rain and snow).
 *
 * Cost: rain/snow 5 draw calls (far + fog in BACK, mid in FX, mist + near in
 * FRONT), fog 5, clear 3; <= 1710 instances on high, <= 680 on low (1140 / 504
 * at 1280x720); fog is one blended quad clipped to where it has density, and
 * the mist in front thins out on the street line so the laser keeps its red.
 */
import { STREET_Y } from "@/game/constants";
import type { Level, Weather as WeatherKind } from "@/game/level";
import { Rng } from "@/game/rng";
import type { Quality } from "../../../types";
import { Blend } from "../core/context";
import { Mesh } from "../core/mesh";
import type { Program } from "../core/shader";
import { Texture } from "../core/texture";
import { type FrameCtx, type Layer, ParticleKind, Pass, type RenderCtx } from "../frame";
import { type GLTheme, mixHex } from "../theme";
import { tilingNoise } from "./weather-noise";

const GROUPS = 9;
/** Floats per instance: seed (4), shape (4), anim (4). */
const STRIDE = 12;
/** Texture unit of the noise texture (0 is the batch's, 7 the light buffer). */
const NOISE_UNIT = 1;
/** Screen tile margin in CSS px: instances wrap this far outside the view. */
const MARGIN = 150;
const MAX_STREAK = 104;
/** Streak length (CSS px) up to which rain keeps its full brightness; longer ones spread the same light thinner. */
const FULL_STREAK = 44;
/** Camera jumps larger than this in one frame are teleports (respawn, restart), not motion. */
const TELEPORT = 620;
const REF_AREA = 1280 * 720;

/** Per group: parallax, wind response, fall speed (world units/s), shutter (s). Groups 0-2 far, 3-5 mid, 6-8 near. */
const RAIN = new Float32Array([
  0.5, 0.5, 600, 0.03, 0.6, 0.55, 700, 0.03, 0.72, 0.6, 810, 0.03,
  0.95, 0.8, 1250, 0.033, 1.05, 0.9, 1400, 0.033, 1.16, 1, 1560, 0.033,
  1.5, 1.2, 2000, 0.038, 1.8, 1.35, 2350, 0.04, 2.2, 1.5, 2700, 0.042,
]);
/** Snow barely streaks: a short shutter, or flakes turn into dashes when the camera is fast. */
const SNOW = new Float32Array([
  0.5, 0.45, 62, 0.003, 0.6, 0.5, 76, 0.003, 0.72, 0.55, 92, 0.003,
  0.95, 0.8, 128, 0.0035, 1.05, 0.9, 150, 0.0035, 1.15, 1, 172, 0.0035,
  1.5, 1.2, 225, 0.0045, 1.8, 1.4, 265, 0.005, 2.5, 1.7, 320, 0.005,
]);
/** Motes barely fall; group 5 holds the embers, which rise. */
const MOTES = new Float32Array([
  0.6, 0.3, 7, 0.0012, 0.7, 0.35, -5, 0.0012, 0.8, 0.4, 10, 0.0012,
  0.95, 0.5, 9, 0.0012, 1.05, 0.55, -7, 0.0012, 1.1, 0.6, -44, 0.002,
  1.5, 0.7, 12, 0.002, 1.8, 0.8, -9, 0.002, 2.3, 0.9, 14, 0.002,
]);

/** Wind strength (world units/s) at the middle of a gust cycle. */
const WIND: Record<WeatherKind, number> = { clear: 26, rain: 290, fog: 34, snow: 115 };

/** Instances per depth layer at the reference area: [far, mid, near] on high, then on low. */
const COUNTS: Record<WeatherKind, readonly number[]> = {
  rain: [560, 430, 150, 250, 190, 64],
  snow: [400, 280, 96, 180, 130, 44],
  clear: [54, 46, 14, 26, 22, 6],
  fog: [30, 40, 14, 0, 20, 6],
};

/**
 * Fog set-ups, [back, front] per weather: span (world units above the street
 * where it starts), amount, veil (share that ignores the banks), parallax.
 * Amount 0 = not drawn.
 */
const FOG: Record<WeatherKind, readonly number[]> = {
  fog: [1500, 0.6, 0.42, 0.86, 430, 0.34, 0.3, 1.22],
  rain: [760, 0.3, 0.3, 0.86, 240, 0.2, 0.45, 1.22],
  snow: [620, 0.24, 0.3, 0.86, 260, 0.13, 0.4, 1.22],
  clear: [0, 0, 0, 0.86, 0, 0, 0, 1.22],
};

/** Fog noise scales, uv per world unit: A = broad banks, B = finer detail; stretched sideways so the fog lies in strata. */
const FOG_SCALE_AX = 1 / 1700;
const FOG_SCALE_AY = 1 / 620;
const FOG_SCALE_BX = 1 / 640;
const FOG_SCALE_BY = 1 / 300;

const PRECIP_VS = /* glsl */ `
#include <view>
#include <light>
layout(location = 0) in vec2 aCorner;
/** xy = spot in the screen tile (0..1), z = phase, w = variation. */
layout(location = 1) in vec4 aSeed;
/** x = group, y = radius (CSS px), z = alpha, w = softness (1 = soft cone, small = disc with a soft rim). */
layout(location = 2) in vec4 aShape;
/** x = flutter amplitude (CSS px), y = flutter rate (rad/s), z = twinkle depth, w = tint (0 = colour A, 1 = colour B). */
layout(location = 3) in vec4 aAnim;
/** Per group: xy = scroll offset (CSS px, wrapped to the tile), zw = streak vector (CSS px). */
uniform vec4 uGroup[${GROUPS}];
/** xy = tile size, zw = margin (CSS px). */
uniform vec4 uTile;
/** rgb, a = 1 additive / 0 alpha blended. */
uniform vec4 uColA;
uniform vec4 uColB;
/** x = own brightness, y = how much scene light it catches, z = alpha scale, w = radius scale. */
uniform vec4 uLook;
/** x = minimum radius (CSS px), y = soft streak ends 0/1, z = streak length that still has full brightness (0 = any). */
uniform vec4 uMisc;
out vec2 vLocal;
flat out vec4 vColor;
flat out vec3 vFx;
void main() {
  vec4 G = uGroup[int(aShape.x + 0.5)];
  float t = uClock.x;
  vec2 fl = aAnim.x * vec2(sin(t * aAnim.y + aSeed.z * 6.2832), 0.4 * cos(t * aAnim.y * 0.63 + aSeed.w * 6.2832));
  vec2 p = mod(aSeed.xy * uTile.xy + G.xy + fl, uTile.xy) - uTile.zw;
  vec2 s = G.zw * (0.7 + 0.6 * aSeed.w);
  float len = length(s);
  vec2 d = len > 1e-3 ? s / len : vec2(0.0, 1.0);
  float want = aShape.y * uLook.w;
  // Thinner than a pixel: keep the pixel and fade instead of aliasing.
  float r = max(want, uMisc.x);
  float hl = 0.5 * len / r;
  vec2 c = aCorner * 2.0 - 1.0;
  vLocal = vec2(c.x * (hl + 1.0), c.y);
  vFx = vec3(hl, aShape.w, uMisc.y);
  vec2 pos = p - s * 0.5 + d * (c.x * (0.5 * len + r)) + vec2(-d.y, d.x) * (c.y * r);
  vec3 L = sceneLightAt(screenToClip(p).xy * 0.5 + 0.5);
  // Tinted instances (embers) glow by themselves; the rest mostly shows where light reaches it.
  vec3 col = mix(uColA.rgb, uColB.rgb, aAnim.w) * (uLook.x + 0.9 * aAnim.w + uLook.y * max(L - uAmbient.rgb, 0.0));
  float tw = 1.0 - aAnim.z * (0.5 + 0.5 * sin(t * (1.1 + 2.7 * aSeed.w) + aSeed.z * 43.0));
  float a = aShape.z * uLook.z * tw * (want / r);
  // A longer streak is the same drop smeared further: it gets fainter, not bigger.
  if (uMisc.z > 0.0) a *= clamp(uMisc.z / max(len, 1.0), 0.4, 1.0);
  vColor = vec4(col * a, a * (1.0 - uColA.a));
  gl_Position = screenToClip(pos);
}
`;

const PRECIP_FS = /* glsl */ `
#include <scene_out>
in vec2 vLocal;
flat in vec4 vColor;
/** x = half length in radii, y = softness, z = soft ends. */
flat in vec3 vFx;
out vec4 fragColor;
void main() {
  float d = length(vec2(max(abs(vLocal.x) - vFx.x, 0.0), vLocal.y));
  float a = clamp((1.0 - d) / vFx.y, 0.0, 1.0);
  float along = vLocal.x / (vFx.x + 1.0);
  a *= 1.0 - vFx.z * along * along;
  fragColor = sceneOut(vColor * a);
}
`;

const FOG_VS = /* glsl */ `
#include <view>
layout(location = 0) in vec2 aCorner;
uniform vec4 uRect;
out vec2 vWorld;
void main() {
  vWorld = uRect.xy + aCorner * uRect.zw;
  gl_Position = worldToClip(vWorld);
}
`;

const FOG_FS = /* glsl */ `
#include <light>
#include <scene_out>
in vec2 vWorld;
out vec4 fragColor;
uniform sampler2D uNoise;
/** rgb, a = amount. */
uniform vec4 uFogCol;
/** x = world y where the fog starts, y = 1 / span, z = veil share, w = light scatter. */
uniform vec4 uProfile;
/** Noise uv per world unit: A in xy, B in zw. */
uniform vec4 uScale;
/** Noise offsets (parallax + drift): A in xy, B in zw. */
uniform vec4 uScroll;
/** x = bank threshold up high, y = at the street, z = extra brightness (lightning), w = world y below which it thins out again. */
uniform vec4 uBank;
/** x = how much of it stays on the street line itself (the mist in front must not wash out the laser), y = world y of that line. */
uniform vec4 uLine;
void main() {
  float h = clamp((vWorld.y - uProfile.x) * uProfile.y, 0.0, 1.0);
  float n = texture(uNoise, vWorld * uScale.xy + uScroll.xy).r;
  vec3 glow = vec3(0.0);
  if (uClock.w > 0.5) {
    n = n * 0.62 + texture(uNoise, vWorld * uScale.zw + uScroll.zw).r * 0.38;
    glow = max(sceneLight() - uAmbient.rgb, 0.0) * uProfile.w;
  }
  float lo = mix(uBank.x, uBank.y, h);
  float bank = smoothstep(lo, lo + 0.42, n);
  float a = uFogCol.a * (uProfile.z * sqrt(h) + (1.0 - uProfile.z) * bank * h * (2.0 - h));
  a *= 1.0 - 0.75 * smoothstep(uBank.w, uBank.w + 220.0, vWorld.y);
  a *= mix(uLine.x, 1.0, smoothstep(0.0, 250.0, uLine.y - vWorld.y));
  vec3 col = uFogCol.rgb * (0.8 + 0.36 * n + uBank.z) + glow;
  fragColor = sceneOut(vec4(col * a, a));
}
`;

function wrap(v: number, period: number): number {
  return v - Math.floor(v / period) * period;
}

export class Weather implements Layer {
  private rc: RenderCtx | null = null;
  private precip: Program | null = null;
  private fogProg: Program | null = null;
  private noise: Texture | null = null;
  private quad: Mesh | null = null;
  private mesh: Mesh | null = null;

  private kind: WeatherKind = "clear";
  private quality: Quality = "high";
  private level: Level | null = null;
  private cssW = 0;
  private cssH = 0;
  private tileW = 1;
  private tileH = 1;
  /** First instance and count of the far / mid / near layer. */
  private readonly first = new Int32Array(3);
  private readonly count = new Int32Array(3);
  private groups: Float32Array = MOTES;
  /** Uniform data: per group scroll offset xy + streak vector xy. */
  private readonly groupData = new Float32Array(GROUPS * 4);
  private uniformsDirty = true;

  private colA = 0xffffff;
  private colB = 0xffffff;
  private splashColor = 0xffffff;
  private additive = 1;
  private ownLight = 1;
  private catchLight = 1;
  private softEnds = 0;
  private fogColor = 0xffffff;

  private lastCamX = NaN;
  private lastCamY = NaN;
  private camVx = 0;
  private camVy = 0;
  private windDir = 1;
  private windPhase = 0;
  private wind = 0;
  /** Fog drift, in noise uv (kept wrapped). */
  private driftA = 0;
  private driftB = 0;
  private driftY = 0;

  private splashAcc = 0;
  /** Drip points sorted by x: x, y, period, phase. */
  private drips = new Float32Array(0);
  private dripCount = 0;

  init(rc: RenderCtx): void {
    this.rc = rc;
    this.quality = rc.quality;
    this.precip = rc.programs.create("weather-precip", PRECIP_VS, PRECIP_FS);
    this.fogProg = rc.programs.create("weather-fog", FOG_VS, FOG_FS);
    this.fogProg.sampler("uNoise", NOISE_UNIT);
    this.noise = Texture.fromData(rc.st, 256, 256, tilingNoise(256, 0x7ea7), { format: "r8", wrap: "repeat", mipmaps: true });
    this.quad = new Mesh(rc.st, {});
    this.cssW = rc.sizes.cssW;
    this.cssH = rc.sizes.cssH;
  }

  setLevel(level: Level, theme: GLTheme): void {
    this.level = level;
    this.kind = level.weather;
    const rng = new Rng(level.seed ^ 0x57494e44);
    this.windDir = rng.chance(0.5) ? 1 : -1;
    this.windPhase = rng.range(0, 600);
    const pale = mixHex(theme.haze.hex, 0xffffff, 0.72);
    if (this.kind === "rain") {
      this.groups = RAIN;
      this.colA = pale;
      this.colB = 0xffffff;
      this.additive = 1;
      this.ownLight = 0.85;
      this.catchLight = 1.5;
      this.softEnds = 1;
    } else if (this.kind === "snow") {
      this.groups = SNOW;
      this.colA = mixHex(theme.haze.hex, 0xffffff, 0.9);
      this.colB = 0xffffff;
      this.additive = 0;
      this.ownLight = 0.8;
      this.catchLight = 0.9;
      this.softEnds = 0;
    } else {
      this.groups = MOTES;
      this.colA = pale;
      // Embers take the colour of the day's window light.
      this.colB = mixHex(theme.windows[0].hex, 0xffb46a, 0.5);
      this.additive = 1;
      this.ownLight = 0.26;
      this.catchLight = 2.4;
      this.softEnds = 0;
    }
    this.splashColor = mixHex(theme.haze.hex, 0xffffff, 0.8);
    this.fogColor = theme.fog.hex;
    this.lastCamX = NaN;
    this.camVx = this.camVy = 0;
    this.splashAcc = 0;
    this.buildDrips(level);
    this.build();
  }

  setQuality(q: Quality): void {
    if (q === this.quality) return;
    this.quality = q;
    this.build();
  }

  resize(rc: RenderCtx): void {
    // Resolution-scale steps also land here: only a new CSS size needs a new tile.
    if (rc.sizes.cssW === this.cssW && rc.sizes.cssH === this.cssH) return;
    this.cssW = rc.sizes.cssW;
    this.cssH = rc.sizes.cssH;
    this.build();
  }

  /** The instance buffer for this weather, quality and screen size. */
  private build(): void {
    const rc = this.rc;
    if (!rc || !this.level) return;
    this.tileW = this.cssW + 2 * MARGIN;
    this.tileH = this.cssH + 2 * MARGIN;
    const kind = this.kind;
    const high = this.quality === "high";
    const base = COUNTS[kind];
    // Same density on any screen: instances are spread over the tile, counts follow its area.
    const area = Math.max(0.45, Math.min(high ? 1.5 : 1.35, (this.tileW * this.tileH) / REF_AREA / 1.75));
    let total = 0;
    for (let l = 0; l < 3; l++) {
      this.count[l] = Math.round(base[(high ? 0 : 3) + l] * area);
      this.first[l] = total;
      total += this.count[l];
    }
    this.mesh?.dispose();
    this.mesh = null;
    if (total === 0) return;
    const rng = new Rng(this.level.seed ^ 0x0dd5ea5e);
    const data = new Float32Array(total * STRIDE);
    let o = 0;
    for (let l = 0; l < 3; l++) {
      for (let i = 0; i < this.count[l]; i++) {
        let group = l * 3 + (i % 3);
        const depth = (group % 3) / 2;
        let radius = 1;
        let alpha = 1;
        let soft = 1;
        let flutter = 0;
        let rate = 0;
        let twinkle = 0;
        let tint = 0;
        if (kind === "rain") {
          radius = l === 0 ? 0.42 + 0.1 * depth : l === 1 ? 0.6 + 0.14 * depth : 1.25 + 0.6 * depth;
          alpha = l === 0 ? 0.2 + 0.07 * depth : l === 1 ? 0.36 + 0.1 * depth : 0.19 - 0.04 * depth;
          // Most drops are faint; a few catch the light.
          const lucky = rng.next();
          alpha *= 0.5 + 1.05 * lucky * lucky;
        } else if (kind === "snow") {
          // The last few near instances are the big out-of-focus flakes on the fastest group.
          const bokeh = l === 2 && i >= this.count[2] - (high ? 9 : 4);
          if (bokeh) {
            group = 8;
            radius = rng.range(11, 24);
            alpha = rng.range(0.09, 0.15);
            soft = 0.4;
            flutter = rng.range(14, 30);
            rate = rng.range(0.5, 1);
          } else {
            radius = l === 0 ? rng.range(0.9, 1.5) : l === 1 ? rng.range(1.5, 2.5) : rng.range(2.8, 4.6);
            alpha = l === 0 ? rng.range(0.34, 0.5) : l === 1 ? rng.range(0.62, 0.86) : rng.range(0.34, 0.5);
            soft = l === 2 ? 1 : 0.75;
            flutter = (l === 0 ? 7 : l === 1 ? 13 : 22) * rng.range(0.6, 1.4);
            rate = rng.range(0.9, 2.2);
          }
        } else {
          const ember = l === 1 && i % 3 === 2;
          group = ember ? 5 : l === 1 ? 3 + (i % 2) : group;
          radius = l === 0 ? rng.range(0.7, 1.1) : l === 1 ? rng.range(0.9, 1.5) : rng.range(3, 6.5);
          alpha = l === 2 ? rng.range(0.1, 0.18) : ember ? rng.range(0.6, 0.95) : rng.range(0.5, 0.9);
          soft = l === 2 ? 0.55 : 1;
          flutter = rng.range(5, 16) * (l === 2 ? 2 : 1);
          rate = rng.range(0.3, 0.9);
          twinkle = ember ? 0.5 : l === 2 ? 0.3 : 0.85;
          tint = ember ? 1 : 0;
        }
        data[o] = rng.next();
        data[o + 1] = rng.next();
        data[o + 2] = rng.next();
        data[o + 3] = rng.next();
        data[o + 4] = group;
        data[o + 5] = radius;
        data[o + 6] = alpha;
        data[o + 7] = soft;
        data[o + 8] = flutter;
        data[o + 9] = rate;
        data[o + 10] = twinkle;
        data[o + 11] = tint;
        o += STRIDE;
      }
    }
    this.mesh = new Mesh(rc.st, {
      instances: {
        data,
        stride: STRIDE * 4,
        attribs: [
          { loc: 1, size: 4, offset: 0 },
          { loc: 2, size: 4, offset: 16 },
          { loc: 3, size: 4, offset: 32 },
        ],
      },
    });
  }

  /** Where water gathers and falls on rain days: under floating structures and off roof corners. */
  private buildDrips(level: Level): void {
    this.dripCount = 0;
    if (level.weather !== "rain") return;
    const rng = new Rng(level.seed ^ 0xd21b5);
    const pts: number[] = [];
    for (let i = 0; i < level.solids.length; i++) {
      const s = level.solids[i];
      if (s.kind === "building" || s.kind === "tower") {
        // Run-off at both roof corners.
        pts.push(s.x - 1.5, s.y + 5, rng.range(0.22, 0.5), rng.next(), s.x + s.w + 1.5, s.y + 5, rng.range(0.22, 0.5), rng.next());
      } else {
        const n = Math.max(1, Math.min(6, Math.round(s.w / 85)));
        for (let k = 0; k < n; k++) pts.push(s.x + ((k + rng.range(0.2, 0.8)) / n) * s.w, s.y + s.h + 1, rng.range(0.45, 1.5), rng.next());
      }
    }
    const n = pts.length / 4;
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => pts[a * 4] - pts[b * 4]);
    if (this.drips.length < n * 4) this.drips = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 4; k++) this.drips[i * 4 + k] = pts[order[i] * 4 + k];
    }
    this.dripCount = n;
  }

  /** World y of the highest solid top at x (what the rain hits first), or NaN over a gap. */
  private topAt(level: Level, x: number): number {
    const n = level.buckets.length;
    const b = Math.floor((x - level.bucketMinX) / level.bucketSize);
    if (n === 0 || b < 0 || b >= n) return NaN;
    const list = level.buckets[b];
    const solids = level.solids;
    let top = NaN;
    for (let i = 0; i < list.length; i++) {
      const s = solids[list[i]];
      if (x >= s.x && x <= s.x + s.w && !(s.y >= top)) top = s.y;
    }
    return top;
  }

  update(f: FrameCtx): void {
    const v = f.view;
    const dt = f.dt;
    const t = f.t;
    this.uniformsDirty = true;

    // Wind: three slow sines make gusts that never quite repeat; the day's seed picks direction and phase.
    const p = t + this.windPhase;
    const gust = 0.5 + 0.5 * (0.58 * Math.sin(p * 0.21) + 0.3 * Math.sin(p * 0.57 + 1.3) + 0.12 * Math.sin(p * 1.71 + 4.1));
    const wind = this.windDir * WIND[this.kind] * (0.45 + 1.1 * gust);
    this.wind = wind;
    f.env.wind = wind;

    // Camera motion since the last frame.
    let dx = 0;
    let dy = 0;
    if (this.lastCamX === this.lastCamX) {
      dx = v.camX - this.lastCamX;
      dy = v.camY - this.lastCamY;
      if (Math.abs(dx) > TELEPORT || Math.abs(dy) > TELEPORT) dx = dy = 0;
    }
    this.lastCamX = v.camX;
    this.lastCamY = v.camY;
    if (dt > 1e-4) {
      const k = Math.min(1, dt * 16);
      this.camVx += (dx / dt - this.camVx) * k;
      this.camVy += (dy / dt - this.camVy) * k;
    }

    const z = v.zoom;
    const cfg = this.groups;
    const g = this.groupData;
    const tw = this.tileW;
    const th = this.tileH;
    for (let i = 0; i < GROUPS; i++) {
      const o = i * 4;
      const par = cfg[o];
      const wx = wind * cfg[o + 1];
      const fall = cfg[o + 2];
      g[o] = wrap(g[o] + (wx * dt - dx * par) * z, tw);
      g[o + 1] = wrap(g[o + 1] + (fall * dt - dy * par) * z, th);
      // Streak = what a shutter of this length sees of the motion relative to the camera.
      let sx = (wx - this.camVx * par) * z * cfg[o + 3];
      let sy = (fall - this.camVy * par) * z * cfg[o + 3];
      const len = Math.sqrt(sx * sx + sy * sy);
      if (len > MAX_STREAK) {
        sx *= MAX_STREAK / len;
        sy *= MAX_STREAK / len;
      }
      g[o + 2] = sx;
      g[o + 3] = sy;
    }

    // Fog rolls with the wind (noise uv, wrapped so it never loses precision).
    this.driftA = wrap(this.driftA + (wind * 0.5 + this.windDir * 14) * dt * FOG_SCALE_AX, 1);
    this.driftB = wrap(this.driftB + (wind * 0.9 + this.windDir * 30) * dt * FOG_SCALE_BX, 1);
    this.driftY = wrap(this.driftY + dt * 0.004, 1);

    if (this.kind === "rain") this.splash(f);
  }

  /** Rain meeting the city: ripples and droplets on the roofs in view, drips under whatever hangs in the air. */
  private splash(f: FrameCtx): void {
    const v = f.view;
    const level = f.level;
    const sink = f.particles;
    const high = this.quality === "high";
    const color = this.splashColor;
    const wind = this.wind;
    const w = v.x1 - v.x0;

    this.splashAcc += (high ? 0.13 : 0.05) * w * f.dt;
    if (this.splashAcc > 24) this.splashAcc = 24;
    while (this.splashAcc >= 1) {
      this.splashAcc -= 1;
      const x = v.x0 + Math.random() * w;
      const top = this.topAt(level, x);
      if (!(top > v.y0 - 6 && top < v.y1 + 6)) continue;
      sink.emit(ParticleKind.RIPPLE, x, top, 0, 0, 0.32 + Math.random() * 0.2, 7 + Math.random() * 8, color, 1.3);
      sink.emit(ParticleKind.DROPLET, x, top - 1.5, wind * 0.12 + (Math.random() - 0.5) * 130, -(140 + Math.random() * 150), 0.26 + Math.random() * 0.16, 2.8, color, 1.8);
      if (high && Math.random() < 0.55) {
        sink.emit(ParticleKind.DROPLET, x, top - 1.5, wind * 0.12 + (Math.random() - 0.5) * 180, -(80 + Math.random() * 120), 0.2 + Math.random() * 0.14, 2, color, 1.5);
      }
    }

    // Drips: every point lets go once per period.
    const d = this.drips;
    const n = this.dripCount;
    let lo = 0;
    let hi = n;
    const x0 = v.x0 - 20;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (d[mid * 4] < x0) lo = mid + 1;
      else hi = mid;
    }
    const slow = high ? 1 : 2.2;
    for (let i = lo; i < n; i++) {
      const o = i * 4;
      const x = d[o];
      if (x > v.x1 + 20) break;
      const y = d[o + 1];
      if (y < v.y0 - 30 || y > v.y1) continue;
      const period = d[o + 2] * slow;
      const ph = d[o + 3];
      if (Math.floor(f.t / period + ph) !== Math.floor((f.t - f.dt) / period + ph)) {
        sink.emit(ParticleKind.DROPLET, x, y, wind * 0.06, 40 + Math.random() * 30, 0.9, 2.8, color, 1.4);
      }
    }
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass === Pass.BACK) {
      this.drawPrecip(f, 0);
      this.drawFog(f, 0);
    } else if (pass === Pass.FX) {
      this.drawPrecip(f, 1);
    } else if (pass === Pass.FRONT) {
      this.drawFog(f, 1);
      this.drawPrecip(f, 2);
    }
  }

  private drawPrecip(f: FrameCtx, layer: number): void {
    const prog = this.precip;
    const mesh = this.mesh;
    const n = this.count[layer];
    if (!prog || !mesh || n <= 0) return;
    if (this.uniformsDirty) {
      this.uniformsDirty = false;
      const flash = f.env.lightning;
      const a = this.colA;
      const b = this.colB;
      prog.u4fv("uGroup", this.groupData);
      prog.u4f("uTile", this.tileW, this.tileH, MARGIN, MARGIN);
      prog.u4f("uColA", ((a >> 16) & 255) / 255, ((a >> 8) & 255) / 255, (a & 255) / 255, this.additive);
      prog.u4f("uColB", ((b >> 16) & 255) / 255, ((b >> 8) & 255) / 255, (b & 255) / 255, 1);
      // Lightning: every drop glints for an instant.
      const rain = this.kind === "rain";
      const size = Math.max(0.72, Math.min(1.3, Math.sqrt(this.cssH / 720)));
      // A glint, not a white-out: the drops brighten a little, they do not turn into a wall of white streaks.
      prog.u4f("uLook", this.ownLight + (rain ? 0.55 : 0.3) * flash, this.catchLight, 1 + (rain ? 0.3 : 0.15) * flash, size);
      prog.u4f("uMisc", 0.62 / f.view.dpr, this.softEnds, rain ? FULL_STREAK * size : 0, 0);
    }
    f.st.setBlend(Blend.PREMULT);
    prog.use();
    mesh.drawInstanced(n, this.first[layer]);
  }

  private drawFog(f: FrameCtx, which: number): void {
    const prog = this.fogProg;
    const quad = this.quad;
    const noise = this.noise;
    if (!prog || !quad || !noise) return;
    const cfg = FOG[this.kind];
    const o = which * 4;
    const span = cfg[o];
    // The 3D scene has its own depth fog: only drifting wisps are left to do here, and they lie in front of everything.
    const solid = f.world3 ? (which === 0 ? 0.2 : 0.7) : 1;
    const amount = cfg[o + 1] * solid * (this.quality === "high" ? 1 : 0.85);
    if (!(amount > 0)) return;
    const v = f.view;
    const top = STREET_Y - span;
    const y0 = Math.max(v.y0 - 4, top);
    const y1 = v.y1 + 4;
    if (y1 <= y0) return;
    const par = cfg[o + 3];
    const c = this.fogColor;
    const flash = f.env.lightning;
    // The pattern lives on a parallax plane: at a fixed pixel it scrolls by camera * par.
    const kx = -v.camX * (1 - par);
    const ky = -v.camY * (1 - par);
    const front = which === 1;
    const sax = front ? FOG_SCALE_AX * 1.7 : FOG_SCALE_AX;
    const say = front ? FOG_SCALE_AY * 1.5 : FOG_SCALE_AY;
    const sbx = front ? FOG_SCALE_BX * 1.7 : FOG_SCALE_BX;
    const sby = front ? FOG_SCALE_BY * 1.5 : FOG_SCALE_BY;
    const k = front ? 1.7 : 1;
    prog.u4f("uRect", v.x0 - 8, y0, v.x1 - v.x0 + 16, y1 - y0);
    prog.u4f("uFogCol", ((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255, amount);
    prog.u4f("uProfile", top, 1 / span, cfg[o + 2], front ? 0.5 : 0.34);
    prog.u4f("uScale", sax, say, sbx, sby);
    prog.u4f("uScroll", wrap(kx * sax - this.driftA * k + (front ? 0.37 : 0), 1), wrap(ky * say + this.driftY, 1), wrap(kx * sbx - this.driftB * k, 1), wrap(ky * sby - this.driftY * 2.3, 1));
    prog.u4f("uBank", front ? 0.5 : 0.56, front ? 0.22 : 0.16, 0.26 * flash, front ? STREET_Y + 40 : STREET_Y + 400);
    // Both layers thin out over the street: pale fog lit red from below reads as pink, and the danger red must stay red.
    prog.u4f("uLine", front ? 0.14 : 0.45, STREET_Y - 4, 0, 0);
    f.st.bindTexture(NOISE_UNIT, noise.handle);
    f.st.setBlend(Blend.PREMULT);
    quad.draw();
  }

  dispose(): void {
    this.mesh?.dispose();
    this.quad?.dispose();
    this.noise?.dispose();
    this.precip?.dispose();
    this.fogProg?.dispose();
    this.mesh = null;
    this.quad = null;
    this.noise = null;
    this.precip = null;
    this.fogProg = null;
    this.rc = null;
    this.level = null;
  }
}
