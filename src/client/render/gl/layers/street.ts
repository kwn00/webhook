/**
 * The street: the kill plane at STREET_Y and everything that sells it.
 *
 * Above the line a ground haze thickens towards it and turns red, with slow
 * plumes rising out of it. On the line a white-hot laser in the one danger
 * red (nothing else in the game uses it), energy running along it, holographic
 * warning labels floating over it. Below the line a wet road seen in
 * perspective: it starts at the feet of the play plane and comes towards the
 * camera as it goes down the screen, so deeper lanes are larger, faster and
 * scroll with more parallax. A band of chevrons marches along its far edge,
 * lane dashes and four lanes of blurred head- and tail-light streaks slide
 * over the asphalt, each with its smear on the wet surface, and the laser's
 * own reflection streaks down into the dark. The post pass mirrors the city
 * into the same surface (`post.params.reflection`, by how wet the day is).
 *
 * Everything gets hotter with `f.danger`: glow width, haze, the red band
 * light on the building bases, and a red rim creeping up the screen (FRONT).
 *
 * Cost: one blended quad for haze + road (3 noise taps on high, 2 on low),
 * then ~90 batch quads that ride in the shared batch. 2-3 draw calls.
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
const CHEV_Y = 4;
const CHEV_H = 12;
const CHEV_P = 34;
const CHEV_SPEED = 1.5;
const HEADLIGHT = 0xfff0c8;
/** Seconds the laser keeps ringing after the player fell through it. */
const BREACH_TIME = 0.75;
const LABEL_STEP = 820;

/** Per lane: depth below the line, spacing, speed (lane units/s, sign = direction), streak length, width, colour (0 head, 1 tail). */
const LANES = new Float32Array([
  24, 150, 300, 42, 2.1, 1,
  50, 215, -450, 62, 2.9, 0,
  90, 300, 650, 98, 4.3, 1,
  148, 430, -880, 152, 6.6, 0,
]);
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
/** x = laser pulse (around 1), y = danger 0..1, z = wetness 0..1, w = haze amount. */
uniform vec4 uAnim;
/** x = haze drift, y = haze rise, z = camera x (vanishing point), w = chevron phase. */
uniform vec4 uScroll;

void main() {
  float d = vWorld.y - ${STREET_Y.toFixed(1)};
  float pulse = uAnim.x;
  float danger = uAnim.y;
  if (d < 0.0) {
    // Ground haze: thicker and redder towards the line, plumes rising out of it.
    float k = clamp(1.0 + d / ${HAZE_H.toFixed(1)}, 0.0, 1.0);
    float n = texture(uNoise, vec2(vWorld.x * 0.0011 + uScroll.x, vWorld.y * 0.0031 + uScroll.y)).r;
    float plume = texture(uNoise, vec2(vWorld.x * 0.0037 - uScroll.x * 1.7, vWorld.y * 0.0011 + uScroll.y * 1.6)).r;
    float body = k * k * (0.3 + 0.62 * n) * uAnim.w;
    float k2 = k * k;
    float red = k2 * k2 * k * (0.5 + 0.5 * pulse) + k2 * k * smoothstep(0.42, 0.9, plume) * 0.55;
    red *= 0.75 + 1.5 * danger;
    vec3 col = uHaze * body * 0.62 + uDanger * red * 0.55;
    fragColor = sceneOut(vec4(col, body * 0.5 + red * 0.12));
    return;
  }
  // The road, in perspective: the line is its far edge.
  float pf = 1.0 + d * ${PERSP.toFixed(4)};
  float xl = uScroll.z + (vWorld.x - uScroll.z) / pf;
  float gv = log(pf);
  float fall = exp(-d * 0.0125);
  float patches = texture(uNoise, vec2(xl * 0.0009, gv * 0.6)).r;
  // Streaks that run away from the viewer: what a wet road does to every light above it.
  float smear = texture(uNoise, vec2(xl * 0.0125, gv * 0.22 + 0.3)).r;
  float wet = uAnim.z;
  vec3 col = mix(uDeep, uRoad, fall * (0.42 + 0.58 * patches));
  if (uClock.w > 0.5) col *= 0.82 + 0.36 * texture(uNoise, vec2(xl * 0.012, gv * 7.0)).r;
  float sheen = exp(-d * 0.027) * (0.16 + 0.84 * smear * smear) * (0.45 + 0.55 * wet);
  col += uDanger * sheen * (0.34 + 0.4 * pulse + 0.9 * danger);

  // Lane dashes between the traffic lanes and solid edge lines, thinning with distance.
  float px = 1.0 / uCamera.w;
  float e = 1.5 * px / (150.0 * pf);
  float u = fract(xl / 150.0);
  float dash = smoothstep(0.0, e, u) * (1.0 - smoothstep(0.42, 0.42 + e, u));
  float m = (1.0 - smoothstep(0.9 * pf, 0.9 * pf + px, abs(d - 37.0))) * dash;
  m += (1.0 - smoothstep(1.1 * pf, 1.1 * pf + px, abs(d - 69.0))) * dash;
  m += (1.0 - smoothstep(1.4 * pf, 1.4 * pf + px, abs(d - 118.0))) * dash;
  m += (1.0 - smoothstep(1.7 * pf, 1.7 * pf + px, abs(d - 186.0)));
  col += uMark * m * (0.1 + 0.3 * fall) * (0.6 + 0.4 * patches);

  // Chevrons marching along the far edge.
  float cb = (d - ${CHEV_Y.toFixed(1)}) / ${CHEV_H.toFixed(1)};
  if (cb > 0.0 && cb < 1.0) {
    float vv = abs(cb * 2.0 - 1.0);
    float f = abs(fract(vWorld.x / ${CHEV_P.toFixed(1)} - uScroll.w + vv * 0.36) - 0.5) * 2.0;
    float aa = 2.0 * px / ${CHEV_P.toFixed(1)};
    float stripe = smoothstep(0.5 + aa, 0.5 - aa, f);
    float edge = smoothstep(0.0, 0.2, cb) * smoothstep(1.0, 0.8, cb);
    col += uDanger * stripe * edge * (0.75 + 0.5 * pulse + 1.6 * danger);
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
    if (ev.type !== "fall") return;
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
      f.lights.point(this.breachX, STREET_Y, 520, f.theme.danger, 2.6 * k * k);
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
    if (v.y1 > STREET_Y) this.drawTraffic(f);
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
    prog.u4f("uRect", v.x0 - 8, y0, v.x1 - v.x0 + 16, v.y1 + 2 - y0);
    prog.u4f("uAnim", this.pulse(f.t), f.danger, this.wet, this.hazeAmount);
    prog.u4f("uScroll", this.hazeDrift, this.hazeRise, v.camX, this.chevPhase);
    f.st.bindTexture(NOISE_UNIT, noise.handle);
    f.st.setBlend(Blend.PREMULT);
    quad.draw();
  }

  /** Light streaks sliding along the lanes: a soft tail, a hot head and its smear on the wet road. */
  private drawTraffic(f: FrameCtx): void {
    const b = f.batch;
    const v = f.view;
    const t = f.t;
    const high = this.quality === "high";
    const hw = (v.x1 - v.x0) * 0.5;
    const smear = 0.16 + 0.2 * this.wet;
    for (let l = 0; l < 4; l++) {
      const o = l * LANE_STRIDE;
      const depth = LANES[o];
      const y = STREET_Y + depth;
      const spacing = LANES[o + 1];
      const speed = LANES[o + 2];
      const width = LANES[o + 4];
      if (y - width * 4 > v.y1) continue;
      const pf = 1 + depth * PERSP;
      const dir = speed > 0 ? 1 : -1;
      const color = LANES[o + 5] > 0.5 ? DANGER : HEADLIGHT;
      const reach = LANES[o + 3] * 1.4;
      const shift = speed * t;
      // The lane's own x: what the view covers at this depth.
      const n0 = Math.floor((v.camX - hw / pf - reach - shift) / spacing) - 1;
      const n1 = Math.floor((v.camX + hw / pf + reach - shift) / spacing) + 1;
      for (let n = n0; n <= n1; n++) {
        const h = Math.imul(n * 4 + l, 0x9e3779b1) >>> 0;
        if ((h & 7) === 0) continue;
        const lx = n * spacing + shift + ((h >>> 8) % 1000) * 0.00055 * spacing;
        const x = v.camX + (lx - v.camX) * pf;
        const len = LANES[o + 3] * (0.7 + ((h >>> 20) & 7) * 0.085) * pf;
        const bright = 0.7 + ((h >>> 24) & 3) * 0.1;
        b.mode(1.2, 1, 0);
        b.glowLine(x, y, x - dir * len, y, width * 3.2, color, 0.42 * bright, 2);
        if (high) b.glowEllipse(x - dir * len * 0.1, y + width * 3.4, width * 2.4 + len * 0.1, width * 6.5, color, smear * bright, 2.2);
        b.mode(3.4, 1, 0);
        b.glowLine(x, y, x - dir * len * 0.13, y, width * 1.5, color, bright, 2.6);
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

    b.mode(1.15, 1, 0);
    b.glowLine(x, STREET_Y, x + w, STREET_Y, 230 + 170 * dg, red, (0.36 + 0.3 * dg) * pulse, 2.3);
    b.mode(1.9, 1, 0);
    b.glowLine(x, STREET_Y, x + w, STREET_Y, 34 + 34 * dg, red, 0.8 * pulse, 2);

    // Energy running along the beam.
    b.mode(3, 1, 0);
    const step = 560;
    const run = (t * 760) % step;
    for (let gx = Math.floor((v.x0 - 80) / step) * step + run; gx < v.x1 + 80; gx += step) {
      b.glowEllipse(gx, STREET_Y, 74, v.px(5), red, 0.85, 2);
    }

    // Where the player went through, the beam rings: two pulses racing apart.
    const age = t - this.breachT;
    if (age >= 0 && age < BREACH_TIME) {
      const k = 1 - age / BREACH_TIME;
      const reach = age * 2600;
      b.mode(3.4, 1, 0);
      b.glow(this.breachX, STREET_Y, 60 + 200 * k, red, k * k, 2);
      b.glowEllipse(this.breachX - reach, STREET_Y, 150 + reach * 0.2, 9 + 26 * k, red, k, 2);
      b.glowEllipse(this.breachX + reach, STREET_Y, 150 + reach * 0.2, 9 + 26 * k, red, k, 2);
    }

    b.mode(4.4, 1, 0);
    b.line(x, STREET_Y, x + w, STREET_Y, v.px(2.4 + 1.6 * dg), red, 1);

    // Holographic warnings hovering over the beam.
    const labels = this.labels;
    if (labels.length === 0) return;
    b.mode(2.1, 1, 0);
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
    b.gradient(0, v.cssH * 0.52, v.cssW, v.cssH * 0.48, red, 0, red, 0.5 * a);
    b.gradientH(0, 0, v.cssW * 0.14, v.cssH, red, 0.22 * a, red, 0);
    b.gradientH(v.cssW * 0.86, 0, v.cssW * 0.14, v.cssH, red, 0, red, 0.22 * a);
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
