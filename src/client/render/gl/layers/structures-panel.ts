/**
 * LED billboard panels of the Structures layer: one instanced program that
 * renders every panel's animated content (scrolling Korean / English ad
 * copy, sweeping gradients, an equaliser, chevrons that point down the
 * course), quantized to an LED grid with scanlines, refresh flicker and an
 * occasional glitch. The copy lives in one small R8 texture of tiling rows.
 */
import type { GLState } from "../core/context";
import { Texture } from "../core/texture";

/** Bytes per panel instance: rect (4 f32), colour + mode (4 u8), row / text height / seed / speed (4 f32). */
export const PANEL_STRIDE = 36;
export const PANEL_MODES = 4;

export function panelAttribs(gl: WebGL2RenderingContext) {
  return [
    { loc: 1, size: 4, offset: 0 },
    { loc: 2, size: 4, offset: 16, type: gl.UNSIGNED_BYTE, normalized: true },
    { loc: 3, size: 4, offset: 20 },
  ];
}

const ROWS = 8;
const ROW_PX = 64;
const ADS_W = 1024;

/** Ad copy, one tiling row each. */
export const AD_ROWS = [
  "웹훅 WEBHOOK // ",
  "SWING >> ZIP >> GO >> ",
  "24시 편의점 OPEN 24H · ",
  "네온시티 NEON CITY · ",
  "치킨 & 맥주 · CHICKEN & BEER · ",
  "노래방 KARAOKE · ",
  "PC방 · 오락실 ARCADE · ",
  "HOOK ∞ FAST ∞ ",
] as const;

const FONT = '"Pretendard Variable", Pretendard, "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", system-ui, sans-serif';

/** Paint the ad rows (white on black) and upload them as an R8 texture that repeats horizontally. */
export function createAdsTexture(st: GLState): Texture {
  const c = document.createElement("canvas");
  c.width = ADS_W;
  c.height = ROWS * ROW_PX;
  const g = c.getContext("2d", { willReadFrequently: true });
  const data = new Uint8Array(ADS_W * ROWS * ROW_PX);
  if (g) {
    g.fillStyle = "#000";
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = "#fff";
    g.textBaseline = "middle";
    g.font = `800 46px ${FONT}`;
    for (let r = 0; r < ROWS; r++) {
      const text = AD_ROWS[r];
      const w = Math.max(40, g.measureText(text).width);
      const n = Math.max(1, Math.round(ADS_W / w));
      const sx = ADS_W / (n * w);
      g.save();
      g.beginPath();
      g.rect(0, r * ROW_PX, ADS_W, ROW_PX);
      g.clip();
      g.translate(0, r * ROW_PX + ROW_PX * 0.53);
      g.scale(sx, 1);
      for (let i = 0; i < n; i++) g.fillText(text, i * w, 0);
      g.restore();
    }
    const px = g.getImageData(0, 0, c.width, c.height).data;
    for (let i = 0, o = 0; i < data.length; i++, o += 4) data[i] = px[o];
  }
  c.width = c.height = 0;
  return Texture.fromData(st, ADS_W, ROWS * ROW_PX, data, { format: "r8", wrap: "repeat", mipmaps: true });
}

export const PANEL_VS = /* glsl */ `
#include <frame>
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aRect;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec4 aParam;
uniform vec4 uView;
out vec2 vLocal;
flat out vec2 vSize;
flat out vec4 vColor;
flat out vec4 vParam;
void main() {
  vLocal = aCorner * aRect.zw;
  vSize = aRect.zw;
  vColor = aColor;
  vParam = aParam;
  gl_Position = vec4((aRect.xy + vLocal) * uView.xy + uView.zw, 0.0, 1.0);
}
`;

export const PANEL_FS = /* glsl */ `
#include <frame>
#include <noise>
#include <scene_out>
in vec2 vLocal;
flat in vec2 vSize;
flat in vec4 vColor;
flat in vec4 vParam;
uniform sampler2D uAds;
/** Second colour of the two-tone modes. */
uniform vec3 uAlt;
/** x = emissive gain, y = LED cell size in world units. */
uniform vec2 uLed;
out vec4 fragColor;

/** Coverage of the ad copy at p (world units from the text band's top-left). */
float adText(vec2 p, float textH, float row, float scroll) {
  float v = p.y / textH;
  if (v < 0.0 || v > 1.0) return 0.0;
  float u = p.x / (textH * ${(ADS_W / ROW_PX).toFixed(1)}) + scroll;
  float lod = log2(max(uLed.y / textH * ${ROW_PX.toFixed(1)}, 1.0));
  return textureLod(uAds, vec2(u, (row + 0.04 + v * 0.92) / ${ROWS.toFixed(1)}), lod).r;
}

void main() {
  float t = uClock.x;
  int mode = int(vColor.a * 255.0 + 0.5);
  float row = vParam.x;
  float seed = vParam.z;
  float speed = vParam.w;
  float cell = uLed.y;
  vec2 g = vLocal / cell;
  vec2 gi = floor(g);
  vec2 gf = fract(g) - 0.5;
  // Everything below is evaluated once per LED.
  vec2 q = (gi + 0.5) * cell;
  vec2 n = q / vSize;

  // Glitch: for a moment now and then, bands of rows tear sideways.
  float gph = t * 0.9 + seed * 17.0;
  float glitch = step(0.86, hash11(floor(gph) + seed * 91.0)) * step(fract(gph), 0.3);
  float gk = floor(t * 14.0);
  float torn = step(0.7, hash11(floor(gi.y / 3.0) * 1.7 + gk + seed * 5.0));
  q.x += glitch * torn * (hash11(gk + gi.y * 0.31) - 0.5) * 70.0;

  float textH = vSize.y * vParam.y;
  vec2 tp = vec2(q.x, q.y - (vSize.y - textH) * 0.5);
  float e = 0.0;
  float e2 = 0.0;
  float white = 0.0;
  if (mode == 0) {
    // Marquee between two running rules.
    e = adText(tp, textH, row, t * speed);
    float rule = step(abs(q.y - cell * 1.5), cell * 0.5) + step(abs(q.y - (vSize.y - cell * 1.5)), cell * 0.5);
    e2 = rule * step(0.5, fract(q.x / (cell * 8.0) - t * 1.4));
  } else if (mode == 1) {
    // Sweeping two-tone gradient with the copy in white.
    float d = fract((q.x + q.y * 0.8) / 170.0 - t * 0.2 + seed);
    float sweep = smoothstep(0.0, 0.5, d) * smoothstep(1.0, 0.5, d);
    e = 0.12 + 0.42 * sweep;
    e2 = 0.34 * (1.0 - sweep);
    white = adText(tp, textH, row, t * speed * 0.4);
  } else if (mode == 2) {
    // Equaliser behind the copy.
    float bw = cell * 3.0;
    float col = floor(q.x / bw);
    float bar = step(fract(q.x / bw), 0.67);
    float hgt = 0.2 + 0.7 * vnoise(vec2(col * 0.37 + seed * 9.0, t * 2.4 + col * 0.13));
    float level = 1.0 - n.y;
    e2 = bar * step(level, hgt) * (0.18 + 0.4 * level);
    e2 += bar * step(abs(level - hgt - 0.04), 0.035) * 0.8;
    e = adText(tp, textH, row, t * speed * 0.6);
    e2 *= 1.0 - e;
  } else {
    // Chevrons running down the course, the copy pulsing over them.
    float ch = fract((q.x - abs(q.y - vSize.y * 0.5) * 0.9) / (cell * 13.0) - t * 1.5);
    e2 = smoothstep(0.5, 0.56, ch) * smoothstep(1.0, 0.92, ch) * 0.36;
    e = 0.05;
    white = adText(tp, textH, row, seed) * (0.72 + 0.28 * sin(t * 3.0 + seed * 6.28));
    e2 *= 1.0 - white;
  }
  vec3 c = vColor.rgb * e + uAlt * e2;
  c = mix(c, vec3(1.0, 0.97, 0.94), white);

  // LED dots, melting into a flat tone when they get smaller than a few pixels.
  float pxCell = cell * uCamera.w;
  float dotm = smoothstep(0.5, 0.26, max(abs(gf.x), abs(gf.y)));
  float mask = mix(0.6, dotm, clamp((pxCell - 2.4) / 2.6, 0.0, 1.0));
  vec2 ed = min(vLocal, vSize - vLocal);
  float vig = 0.72 + 0.28 * smoothstep(0.0, 12.0, min(ed.x, ed.y));
  float scan = 1.0 + 0.25 * smoothstep(0.1, 0.0, abs(fract(vLocal.y / 190.0 - t * 0.3 + seed) - 0.5));
  float flick = 0.95 + 0.05 * sin(t * 47.0 + seed * 40.0);
  flick *= 1.0 - glitch * 0.3 * step(0.5, hash11(gk * 1.3 + seed));
  vec3 base = (vColor.rgb * 0.05 + 0.014) * (0.6 + 0.4 * mask);
  fragColor = sceneOut(vec4(base + c * (mask * uLed.x * vig * scan * flick), 1.0));
}
`;
