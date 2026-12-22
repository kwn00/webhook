/**
 * The street: the kill plane at STREET_Y and everything that sells it.
 *
 * Above the line a ground haze thickens towards it and turns red, with wisps
 * curling up out of it; right at the beam the haze covers what is behind it
 * instead of adding to it, so the red stays red on a pale foggy day too. On
 * the line a white-hot laser in the one danger red (nothing else in the game
 * uses it), energy running along it, holographic warning labels floating over
 * it. Below the line a wet road seen in perspective: it starts at the feet of
 * the play plane and comes towards the camera as it goes down the screen, so
 * deeper lanes are larger, faster, softer and scroll with more parallax. A
 * band of warning chevrons marches along its far edge; five lanes of traffic
 * slide over the asphalt as long-exposure light (a faint continuous trail,
 * blurred head- and tail-light streaks, each with its smear running down the
 * wet surface), and the laser's own reflection streaks into the dark. The post
 * pass mirrors the city into the same surface (`post.params.reflection`, by
 * how wet the day is).
 *
 * Everything gets hotter with `f.danger`: glow width, haze, the red band
 * light on the building bases, and a red rim creeping up the screen (FRONT).
 * A fall through the beam makes it ring: a flare on the spot and two pulses
 * racing apart along the line.
 *
 * Cost: one blended quad for haze + road (3 noise taps on high, 2 on low),
 * then ~20-110 batch quads that ride in the shared batch, only while the
 * street is in view. 2-3 draw calls.
 */
import { STREET_Y } from "@/game/constants";
import type { Level } from "@/game/level";
import type { FxEvent, Quality } from "../../../types";
import type { Region } from "../core/atlas";
import { Blend } from "../core/context";
import { Mesh } from "../core/mesh";
import type { Program } from "../core/shader";
import { Texture } from "../core/texture";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import { DANGER, type GLTheme, mixHex } from "../theme";
import { tilingNoise } from "./weather-noise";

/** Height of the ground haze above the line (world units). */
const HAZE_H = 480;
const NOISE_UNIT = 1;
/** Perspective of the road: scale and parallax grow by this per world unit below the line. */
const PERSP = 0.0056;
/** Chevron band on the road's far edge: offset below the line, height, period (world units), speed (periods/s). */
const CHEV_Y = 5;
const CHEV_H = 15;
const CHEV_P = 42;
const CHEV_SPEED = 1.3;
const HEADLIGHT = 0xfff0c8;
/** Seconds the laser keeps ringing after the player fell through it. */
const BREACH_TIME = 0.75;
const LABEL_STEP = 820;

/** Per lane: depth below the line, spacing, speed (lane units/s, sign = direction), streak length, width, colour (0 head, 1 tail). */
const LANES = new Float32Array([
  30, 132, 250, 34, 1.7, 1,
  47, 178, -360, 48, 2.2, 0,
  72, 246, 500, 70, 3.0, 1,
  108, 335, -690, 104, 4.2, 0,
  160, 470, 940, 160, 6.0, 1,
]);
const LANE_COUNT = 5;
const LANE_STRIDE = 6;

const VS = /* glsl */ `
#include <view>
layout(location = 0) in vec2 aCorner;
uniform vec4 uRect;
out vec2 vWorld;
void main() {
  vWorld = uRect.xy + aCorner * uRect.zw;
  gl_Position = worldToClip(vWorld);
}
`;

const FS = /* glsl */ `
#include <frame>
#include <scene_out>
in vec2 vWorld;
out vec4 fragColor;
uniform sampler2D uNoise;
uniform vec3 uHaze;
uniform vec3 uRoad;
uniform vec3 uDeep;
uniform vec3 uMark;
uniform vec3 uDanger;
/** 3D city: the courier's place and how far the haze gives way to him (he is already in the picture). */
uniform vec3 uHero;
/** x = laser pulse (around 1), y = danger 0..1, z = wetness 0..1, w = haze amount. */
uniform vec4 uAnim;
/** x = haze drift, y = haze rise, z = camera x (vanishing point), w = chevron phase. */
uniform vec4 uScroll;

void main() {
  float d = vWorld.y - ${STREET_Y.toFixed(1)};
  float pulse = uAnim.x;
  float danger = uAnim.y;
  if (d < 0.0) {
    // Ground haze: thicker and redder towards the line, wisps curling up out of it.
    float k = clamp(1.0 + d / ${HAZE_H.toFixed(1)}, 0.0, 1.0);
    float n = texture(uNoise, vec2(vWorld.x * 0.0011 + uScroll.x, vWorld.y * 0.0027 + uScroll.y)).r;
    float w = texture(uNoise, vec2(vWorld.x * 0.0031 - uScroll.x * 1.7, vWorld.y * 0.0043 + uScroll.y * 2.6)).r;
    float k2 = k * k;
    float body = k2 * (0.34 + 0.6 * n) * uAnim.w;
    float wisp = smoothstep(0.38, 0.86, n * 0.5 + w * 0.5);
    // A tight glow hugging the beam, and the wisps that carry its colour upwards.
    float k4 = k2 * k2;
    float red = k4 * k2 * k * (0.55 + 0.3 * pulse) + k2 * k * (0.1 + wisp * 0.62);
    red *= 0.7 + 1.6 * danger;
    // Close to the beam the haze stops adding to what is behind it and covers it instead: on a bright
    // foggy day red light over pale violet would read as pink, and this red must stay this red.
    float cover = k4 * k4 * k4;
    // The haze itself takes the beam's colour as it sinks towards it (it is lit from below), and the red wisps
    // cover part of what is behind them: red over a pale background stays red instead of adding up to pink.
    vec3 air = mix(uHaze, uDanger * 0.7, k2 * 0.75);
    vec3 col = air * body * 0.5 * (1.0 - cover) + uDanger * (red * 0.6 + cover * 0.16);
    float open = 1.0 - uHero.z * (1.0 - smoothstep(24.0, 80.0, distance(vWorld, uHero.xy)));
    fragColor = sceneOut(vec4(col, min(body * 0.46 * (1.0 - cover) + red * 0.34 + cover * 0.8, 0.94)) * open);
    return;
  }
  // The road, in perspective: the line is its far edge.
  float pf = 1.0 + d * ${PERSP.toFixed(4)};
  float xl = uScroll.z + (vWorld.x - uScroll.z) / pf;
  float gv = log(pf);
  float fall = exp(-d * 0.0105);
  float patches = texture(uNoise, vec2(xl * 0.0009, gv * 0.6)).r;
  // Streaks that run away from the viewer: what a wet road does to every light above it.
  float smear = texture(uNoise, vec2(xl * 0.0125, gv * 0.22 + 0.3)).r;
  float wet = uAnim.z;
  vec3 col = mix(uDeep, uRoad, fall * (0.4 + 0.6 * patches));
  if (uClock.w > 0.5) col *= 0.82 + 0.36 * texture(uNoise, vec2(xl * 0.012, gv * 7.0)).r;
  // Standing water picks up the colour of the air.
  col += uHaze * (fall * wet * 0.2 * smoothstep(0.45, 0.8, patches));
  float sheen = exp(-d * 0.03) * (0.12 + 0.88 * smear * smear) * (0.45 + 0.55 * wet);
  col += uDanger * sheen * (0.3 + 0.28 * pulse + 0.9 * danger);

  // Lane dashes between the traffic lanes, thinning with distance.
  float px = 1.0 / uCamera.w;
  float e = 1.5 * px / (150.0 * pf);
  float u = fract(xl / 150.0);
  float dash = smoothstep(0.0, e, u) * (1.0 - smoothstep(0.42, 0.42 + e, u));
  float m = (1.0 - smoothstep(0.8 * pf, 0.8 * pf + px, abs(d - 59.0))) * dash;
  m += (1.0 - smoothstep(1.0 * pf, 1.0 * pf + px, abs(d - 89.0))) * dash;
  m += (1.0 - smoothstep(1.3 * pf, 1.3 * pf + px, abs(d - 133.0))) * dash;
  col += uMark * m * (0.03 + 0.15 * fall) * (0.45 + 0.55 * patches);

  // Chevrons marching along the far edge.
  float cb = (d - ${CHEV_Y.toFixed(1)}) / ${CHEV_H.toFixed(1)};
  if (cb > 0.0 && cb < 1.0) {
    float vv = abs(cb * 2.0 - 1.0);
    float f = abs(fract(vWorld.x / ${CHEV_P.toFixed(1)} - uScroll.w + vv * 0.36) - 0.5) * 2.0;
    float aa = 2.0 * px / ${CHEV_P.toFixed(1)};
    float stripe = smoothstep(0.5 + aa, 0.5 - aa, f);
    float edge = smoothstep(0.0, 0.2, cb) * smoothstep(1.0, 0.8, cb);
    col += uDanger * stripe * edge * (0.62 + 0.3 * pulse + 1.5 * danger);
  }
  fragColor = sceneOut(vec4(col, 1.0));
}
`;

export class Street implements Layer {
  private rc: RenderCtx | null = null;
  private program: Program | null = null;
  private quad: Mesh | null = null;
  private noise: Texture | null = null;
  private quality: Quality = "high";
  private labels: Region[] = [];
  private wet = 0.12;
  private hazeAmount = 1;
  private hazeDrift = 0;
  private hazeRise = 0;
  private chevPhase = 0;
  private breachX = 0;
  private breachT = -100;
  private now = 0;

  init(rc: RenderCtx): void {
    this.rc = rc;
    this.quality = rc.quality;
    this.program = rc.programs.create("street", VS, FS);
    this.program.sampler("uNoise", NOISE_UNIT);
    this.noise = Texture.fromData(rc.st, 256, 256, tilingNoise(256, 0x57ee7), { format: "r8", wrap: "repeat", mipmaps: true });
    this.quad = new Mesh(rc.st, {});
  }

  setQuality(q: Quality): void {
    this.quality = q;
  }

  setLevel(level: Level, theme: GLTheme): void {
    const rc = this.rc;
    const prog = this.program;
    if (!rc || !prog) return;
    this.wet = rc.env.wetness;
    // Wet streets mirror the city: a faint sheen on a dry night, a real mirror in the rain.
    rc.post.params.reflection = 0.1 + 0.26 * this.wet;
    this.hazeAmount = level.weather === "clear" ? 0.85 : level.weather === "snow" ? 1 : 1.15;
    this.breachT = -100;

    const road = mixHex(mixHex(theme.building.hex, theme.edge.hex, 0.4), 0x000000, 0.25);
    const deep = mixHex(theme.abyss.hex, 0x000000, 0.72);
    const mark = mixHex(theme.haze.hex, 0xffffff, 0.6);
    prog.u3fv("uHaze", theme.haze.v);
    prog.u3f("uRoad", ((road >> 16) & 255) / 255, ((road >> 8) & 255) / 255, (road & 255) / 255);
    prog.u3f("uDeep", ((deep >> 16) & 255) / 255, ((deep >> 8) & 255) / 255, (deep & 255) / 255);
    prog.u3f("uMark", ((mark >> 16) & 255) / 255, ((mark >> 8) & 255) / 255, (mark & 255) / 255);
    prog.u3fv("uDanger", theme.danger.v);

    // Holographic warnings (white: tinted and driven hot when drawn).
    const texts = ["위험  DANGER", "추락주의  KEEP OUT", "접근금지  NO ENTRY"];
    this.labels = texts.map((text) =>
      rc.atlas.add(
        196,
        28,
        (g, w, h) => {
          g.fillStyle = "#ffffff";
          g.strokeStyle = "#ffffff";
          // Warning triangle.
          g.lineWidth = 2;
          g.lineJoin = "round";
          g.beginPath();
          g.moveTo(14, 5);
          g.lineTo(25, 23);
          g.lineTo(3, 23);
          g.closePath();
          g.stroke();
          g.fillRect(13, 11, 2, 7);
          g.fillRect(13, 19.5, 2, 2);
          g.font = `800 15px "Pretendard", "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif`;
          g.textBaseline = "middle";
          g.textAlign = "left";
          g.fillText(text, 34, h * 0.5 + 1, w - 40);
          // Bracket ends and hologram scanlines.
          g.fillRect(0, 0, 1.5, h);
          g.fillRect(w - 1.5, 0, 1.5, h);
          g.globalCompositeOperation = "destination-out";
          g.fillStyle = "rgba(0,0,0,0.55)";
          for (let y = 1; y < h; y += 3) g.fillRect(0, y, w, 1);
          g.globalCompositeOperation = "source-over";
        },
        3,
      ),
    );
  }

  fx(ev: FxEvent, t: number): void {
    // A manual respawn is a "fall" in mid-air: only a real one goes through the beam.
    if (ev.type !== "fall" || ev.y < STREET_Y - 8) return;
    this.breachX = ev.x;
    this.breachT = t;
  }

  private pulse(t: number): number {
    return 1 + 0.13 * Math.sin(t * 3.4) + 0.035 * Math.sin(t * 23.7);
  }

  update(f: FrameCtx): void {
    const dt = f.dt;
    this.now = f.t;
    const wind = f.env.wind;
    this.hazeDrift = (this.hazeDrift + (wind * 0.4 + 9) * dt * 0.0011) % 1;
    this.hazeRise = (this.hazeRise + (0.012 + 0.03 * f.danger) * dt) % 1;
    this.chevPhase = (this.chevPhase + CHEV_SPEED * (1 + 1.5 * f.danger) * dt) % 1;
  }

  light(f: FrameCtx): void {
    const v = f.view;
    const dg = f.danger;
    // A box wider than the view is a band: the street glows red onto everything near it, from below.
    f.lights.box(v.camX, STREET_Y + 20, v.x1 - v.x0, 0, 330 + 150 * dg, f.theme.danger, (0.95 + 0.9 * dg) * this.pulse(f.t));
    const age = f.t - this.breachT;
    if (age >= 0 && age < BREACH_TIME) {
      const k = 1 - age / BREACH_TIME;
      f.lights.point(this.breachX, STREET_Y, 440, f.theme.danger, 1.9 * k * k);
    }
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass === Pass.FRONT) {
      this.drawWarning(f);
      return;
    }
    if (pass !== Pass.WORLD) return;
    const v = f.view;
    if (v.y1 < STREET_Y - HAZE_H) return;
    this.drawSurface(f);
    if (v.y1 > STREET_Y && !f.world3) this.drawTraffic(f);
    this.drawLaser(f);
  }

  /** Haze above the line and the road below it: one quad. */
  private drawSurface(f: FrameCtx): void {
    const prog = this.program;
    const quad = this.quad;
    const noise = this.noise;
    if (!prog || !quad || !noise) return;
    const v = f.view;
    const y0 = Math.max(v.y0 - 2, STREET_Y - HAZE_H);
    // The 3D scene has its own road: only the haze over the line is left to draw.
    const y1 = f.world3 ? Math.min(v.y1 + 2, STREET_Y) : v.y1 + 2;
    if (y1 <= y0) return;
    prog.u4f("uRect", v.x0 - 8, y0, v.x1 - v.x0 + 16, y1 - y0);
    prog.u4f("uAnim", this.pulse(f.t), f.danger, this.wet, this.hazeAmount);
    const p = f.frame.player;
    prog.u3f("uHero", p.x, p.y, f.world3 && f.alive ? 0.8 : 0);
    prog.u4f("uScroll", this.hazeDrift, this.hazeRise, v.camX, this.chevPhase);
    f.st.bindTexture(NOISE_UNIT, noise.handle);
    f.st.setBlend(Blend.PREMULT);
    quad.draw();
  }

  /** Light streaks sliding along the lanes: a soft tail, a hot head and its long smear on the wet road. */
  private drawTraffic(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const t = f.t;
    const high = this.quality === "high";
    const hw = (v.x1 - v.x0) * 0.5;
    const wet = this.wet;
    const smear = 0.17 + 0.2 * wet;
    for (let l = 0; l < LANE_COUNT; l++) {
      const o = l * LANE_STRIDE;
      const depth = LANES[o];
      const y = STREET_Y + depth;
      const spacing = LANES[o + 1];
      const speed = LANES[o + 2];
      const pf = 1 + depth * PERSP;
      const width = LANES[o + 4];
      if (y - width * 4 > v.y1) continue;
      const dir = speed > 0 ? 1 : -1;
      const tail = LANES[o + 5] > 0.5;
      const color = tail ? DANGER : HEADLIGHT;
      const reach = LANES[o + 3] * 1.4;
      const shift = speed * t;
      // Lanes closer to the lens are further out of focus: wider, softer, dimmer.
      const focus = 1 / (1 + depth * 0.004);
      const drop = (15 + 20 * wet) * pf;
      // The long exposure of everything that already went by: a faint continuous trail down the lane.
      b.mode(1, 1, 0);
      b.glowLine(v.x0 - 10, y, v.x1 + 10, y, width * 4.5, color, (tail ? 0.2 : 0.1) * focus, 2);
      // The lane's own x: what the view covers at this depth.
      const n0 = Math.floor((v.camX - hw / pf - reach - shift) / spacing) - 1;
      const n1 = Math.floor((v.camX + hw / pf + reach - shift) / spacing) + 1;
      for (let n = n0; n <= n1; n++) {
        const h = Math.imul(n * 8 + l, 0x9e3779b1) >>> 0;
        if ((h & 7) < 2) continue;
        const lx = n * spacing + shift + ((h >>> 8) % 1000) * 0.00055 * spacing;
        const x = v.camX + (lx - v.camX) * pf;
        const len = LANES[o + 3] * (0.75 + ((h >>> 20) & 7) * 0.11) * pf;
        const bright = (0.62 + ((h >>> 24) & 3) * 0.12) * focus;
        b.mode(1.1, 1, 0);
        b.glowLine(x, y, x - dir * len, y, width * 4.2, color, (tail ? 0.5 : 0.36) * bright, 2.4);
        if (high) b.glowEllipse(x - dir * width, y + drop * 0.6, width * 1.7 + len * 0.04, drop, color, smear * bright, 1.6);
        b.mode(tail ? 2.2 : 2.6, 1, 0);
        b.glowEllipse(x - dir * width * 1.4, y, width * 3.2, width * 1.3, color, bright, 2.4);
      }
    }
  }

  private drawLaser(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const th = f.theme;
    const t = f.t;
    const dg = f.danger;
    const x = v.x0 - 10;
    const w = v.x1 - v.x0 + 20;
    const pulse = this.pulse(t);
    const red = th.danger.hex;

    // A wide breath of red over everything near the line, then the saturated tube, then the white-hot core.
    // The halos are only partly additive, so they stay red over a bright background too.
    b.mode(1, 0.6, 0);
    b.glowLine(x, STREET_Y, x + w, STREET_Y, 200 + 160 * dg, red, (0.22 + 0.24 * dg) * pulse, 2.4);
    b.mode(1.3, 0.5, 0);
    b.glowLine(x, STREET_Y, x + w, STREET_Y, 22 + 18 * dg, red, 0.8 * pulse, 1.7);

    // Energy running along the beam.
    b.mode(2.4, 1, 0);
    const step = 560;
    const run = (t * 760) % step;
    const thick = Math.max(2.6, v.px(3.2));
    for (let gx = Math.floor((v.x0 - 80) / step) * step + run; gx < v.x1 + 80; gx += step) {
      b.glowEllipse(gx, STREET_Y, 64, thick, red, 0.75, 2);
    }

    // Where the player went through, the beam rings: a flare on the spot and two pulses racing apart.
    const age = t - this.breachT;
    if (age >= 0 && age < BREACH_TIME) {
      const k = 1 - age / BREACH_TIME;
      const reach = age * 2600;
      b.mode(2.6, 1, 0);
      b.glowEllipse(this.breachX, STREET_Y, 60 + 230 * k, 5 + 20 * k * k, red, k, 2);
      b.glowEllipse(this.breachX - reach, STREET_Y, 110 + reach * 0.15, 5 + 13 * k, red, 0.85 * k, 2);
      b.glowEllipse(this.breachX + reach, STREET_Y, 110 + reach * 0.15, 5 + 13 * k, red, 0.85 * k, 2);
    }

    b.mode(2.8, 1, 0);
    b.line(x, STREET_Y, x + w, STREET_Y, Math.max(2, v.px(2.1)) * (1 + 0.6 * dg), red, 1);

    // Holographic warnings hovering over the beam.
    const labels = this.labels;
    if (labels.length === 0) return;
    b.mode(1.55, 1, 0);
    const scale = Math.max(1, v.px(0.62));
    for (let n = Math.floor((v.x0 - 200) / LABEL_STEP); n * LABEL_STEP < v.x1 + 200; n++) {
      const h = Math.imul(n, 0x85ebca6b) >>> 0;
      const lx = n * LABEL_STEP + 260 + (h % 300);
      const r = labels[(h >>> 12) % labels.length];
      // A slow breath, and now and then a dropout like a tired projector.
      const flick = (Math.imul(n + Math.floor(t * 11), 0xc2b2ae35) >>> 0) % 23 === 0 ? 0.25 : 1;
      const a = (0.5 + 0.16 * Math.sin(t * 1.7 + n * 1.9) + 0.4 * dg) * flick;
      b.stamp(r, lx, STREET_Y - 22 * scale - 14, 0.5, 0.5, scale, red, a);
    }
  }

  /** The screen itself warns when the fall is about to kill: red rising from the bottom edge and the corners. */
  private drawWarning(f: FrameCtx): void {
    const dg = f.danger;
    if (dg <= 0.01) return;
    const b = f.batch;
    const v = f.view;
    const red = f.theme.danger.hex;
    const a = dg * (0.85 + 0.15 * Math.sin(f.t * 19));
    b.setView(v.screen);
    b.mode(1, 1, 0);
    b.gradient(0, v.cssH * 0.52, v.cssW, v.cssH * 0.48, red, 0, red, 0.36 * a);
    b.gradientH(0, 0, v.cssW * 0.14, v.cssH, red, 0.18 * a, red, 0);
    b.gradientH(v.cssW * 0.86, 0, v.cssW * 0.14, v.cssH, red, 0, red, 0.18 * a);
  }

  dispose(): void {
    this.quad?.dispose();
    this.noise?.dispose();
    this.program?.dispose();
    this.quad = null;
    this.noise = null;
    this.program = null;
    this.labels = [];
    this.rc = null;
  }
}
