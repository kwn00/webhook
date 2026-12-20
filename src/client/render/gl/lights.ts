/**
 * Scene lighting: a per-frame list of lights rendered additively into a
 * low-resolution light buffer that lit surfaces sample by screen position.
 *
 *   light(f) {                                    // Layer.light, once per frame
 *     f.lights.point(drone.x, drone.y, 220, f.theme.secondary, 1.4);
 *     f.lights.box(sign.x, sign.y, sign.w / 2, 0, 160, f.theme.primary, 0.8);
 *   }
 *
 * The buffer starts at the ambient colour (plus `global`, plus the frame's
 * lightning) and every light adds `colour * intensity * falloff`. The falloff
 * is 1 at the light and reaches zero, with zero slope, `radius` away from the
 * light's centre (point) or from its box (signs, roof edges, the street: a
 * box with a huge half width is a horizontal band):
 *
 *   x = distance / radius;  falloff = (1 - x^2)^2 / (1 + k x^2)
 *
 * a round core and a long soft tail instead of a cone. `k` is 4 for a point
 * (light from a point thins out fast) and falls to 1.5 for a box that is long
 * compared with its radius (a neon tube or a roof edge washes a wall much
 * further than a bulb does), so a sign lights the facade under it as a band
 * and not as a row of spots.
 *
 * A lit surface shows `albedo * buffer`; with the theme's `*Lit` albedos,
 * intensity 1 roughly triples the unlit brightness at the centre. Positions
 * are play-plane world units.
 *
 * Lightning: `Post` publishes the frame's lightning level (`lights-link.ts`)
 * and the buffer is cleared that much brighter in a cool white, so every lit
 * surface flashes with the sky. A layer may also call `global()` itself; the
 * two do not stack (the larger wins).
 *
 * Adding is allocation-free and culled to the view; lights beyond the
 * capacity are dropped (`dropped` counts them).
 *
 * Two draw calls: the instanced lights into the accumulation target, then a
 * resolve into the buffer surfaces sample (see RESOLVE_FS). Both targets are
 * 1/4 of the scene resolution (1/6 on 'low').
 */
import { FULLSCREEN_VS } from "./core/chunks";
import { type GLState, LIGHT_UNIT, Blend } from "./core/context";
import { Mesh } from "./core/mesh";
import type { Program, Programs } from "./core/shader";
import { LIGHT_RANGE_LDR } from "./core/shader";
import { RenderTarget } from "./core/texture";
import type { Quality } from "../../types";
import { LIGHTNING_B, LIGHTNING_G, LIGHTNING_R, type LensLink, lensLink } from "./lights-link";
import { TRI_DITHER } from "./post-shaders";
import type { Rgb } from "./theme";
import type { View } from "./view";

export const MAX_LIGHTS = 256;
/** Light added to the whole scene at full lightning (about 1.5x the ambient on top of it: lit surfaces flash to roughly 2.5x without their light parts clipping). */
const LIGHTNING_GAIN = 0.55;
/** Floats per light: centre x, y, half width, half height, r, g, b (premultiplied by intensity), radius. */
const STRIDE = 8;

/** The light list without any GL: what layers talk to. */
export class LightList {
  readonly data = new Float32Array(MAX_LIGHTS * STRIDE);
  count = 0;
  /** Lights refused this frame because the list was full. */
  dropped = 0;
  /** Light added everywhere this frame (lightning, a global flash). */
  globalR = 0;
  globalG = 0;
  globalB = 0;
  private limit = MAX_LIGHTS;
  private x0 = -Infinity;
  private y0 = -Infinity;
  private x1 = Infinity;
  private y1 = Infinity;

  /** Start a frame: empty list, cull against the world rectangle x0..x1, y0..y1. */
  begin(x0: number, y0: number, x1: number, y1: number): void {
    this.count = 0;
    this.dropped = 0;
    this.globalR = this.globalG = this.globalB = 0;
    this.x0 = x0;
    this.y0 = y0;
    this.x1 = x1;
    this.y1 = y1;
  }

  /** At most `n` lights per frame (lower on 'low' quality). */
  setLimit(n: number): void {
    this.limit = Math.max(0, Math.min(MAX_LIGHTS, Math.floor(n)));
  }

  /** Point light. Returns false when it was culled or dropped. */
  add(x: number, y: number, radius: number, r: number, g: number, b: number, intensity: number): boolean {
    return this.addBox(x, y, 0, 0, radius, r, g, b, intensity);
  }

  /**
   * Box light: full strength inside the box (centre x, y, half sizes), fading
   * over `radius` outside it. halfW = halfH = 0 is a point light.
   */
  addBox(x: number, y: number, halfW: number, halfH: number, radius: number, r: number, g: number, b: number, intensity: number): boolean {
    if (!(radius > 0) || !(intensity > 0)) return false;
    const ex = halfW + radius;
    const ey = halfH + radius;
    if (x + ex < this.x0 || x - ex > this.x1 || y + ey < this.y0 || y - ey > this.y1) return false;
    if (this.count >= this.limit) {
      this.dropped++;
      return false;
    }
    const d = this.data;
    const o = this.count++ * STRIDE;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = halfW;
    d[o + 3] = halfH;
    d[o + 4] = r * intensity;
    d[o + 5] = g * intensity;
    d[o + 6] = b * intensity;
    d[o + 7] = radius;
    return true;
  }

  /** `add` with a theme colour. */
  point(x: number, y: number, radius: number, color: Rgb, intensity: number): boolean {
    return this.addBox(x, y, 0, 0, radius, color.r, color.g, color.b, intensity);
  }

  /** `addBox` with a theme colour. */
  box(x: number, y: number, halfW: number, halfH: number, radius: number, color: Rgb, intensity: number): boolean {
    return this.addBox(x, y, halfW, halfH, radius, color.r, color.g, color.b, intensity);
  }

  /** Add light to the whole scene for this frame (accumulates). */
  global(r: number, g: number, b: number): void {
    this.globalR += r;
    this.globalG += g;
    this.globalB += b;
  }
}

/** Falloff sharpness `k` (see the header) for a point, and for a box at least as long as its radius. */
const K_POINT = 4;
const K_LINE = 1.5;

const VS = /* glsl */ `
#include <view>
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aBox;
layout(location = 2) in vec4 aLight;
out vec2 vLocal;
flat out vec2 vHalf;
flat out vec4 vLight;
/** x = 1 / radius, y = falloff sharpness k */
flat out vec2 vShape;
void main() {
  vec2 local = (aCorner * 2.0 - 1.0) * (aBox.zw + aLight.a);
  vLocal = local;
  vHalf = aBox.zw;
  vLight = vec4(aLight.rgb / LIGHT_RANGE, aLight.a);
  float elong = clamp(max(aBox.z, aBox.w) / aLight.a, 0.0, 1.0);
  vShape = vec2(1.0 / aLight.a, mix(${K_POINT.toFixed(1)}, ${K_LINE.toFixed(1)}, elong));
  gl_Position = worldToClip(aBox.xy + local);
}
`;

const FS = /* glsl */ `
#include <dither>
${TRI_DITHER}
in vec2 vLocal;
flat in vec2 vHalf;
flat in vec4 vLight;
flat in vec2 vShape;
out vec4 fragColor;
void main() {
  vec2 q = max(abs(vLocal) - vHalf, 0.0);
  float x2 = min(dot(q, q) * vShape.x * vShape.x, 1.0);
  float w = 1.0 - x2;
  vec3 c = vLight.rgb * (w * w / (1.0 + vShape.y * x2));
#ifndef HDR
  // 8-bit accumulation: dither so the falloff does not band.
  c = max(c + triDither(gl_FragCoord.xy) / 255.0, 0.0);
#endif
  fragColor = vec4(c, 1.0);
}
`;

/**
 * Resolve: the accumulated lights go through a shoulder before surfaces see
 * them. Up to SHOULDER_KNEE the sum is untouched (one light of intensity 1
 * lights exactly as documented); above it the sum eases towards
 * SHOULDER_CAP, keeping its hue. Without this a drone, the player, a sign and
 * a roof edge meeting on one wall add up to a white, blooming patch, worst on
 * light albedos (metal, smoke).
 */
const SHOULDER_KNEE = 0.8;
const SHOULDER_CAP = 1.5;

const RESOLVE_FS = /* glsl */ `
#include <dither>
${TRI_DITHER}
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;
/** ambient + global light, already divided by LIGHT_RANGE */
uniform vec3 uBase;
void main() {
  vec3 light = max(texture(uSrc, vUv).rgb - uBase, 0.0) * LIGHT_RANGE;
  float m = max(light.r, max(light.g, light.b));
  float span = ${(SHOULDER_CAP - SHOULDER_KNEE).toFixed(2)};
  float s = m <= ${SHOULDER_KNEE.toFixed(2)} ? m : ${SHOULDER_KNEE.toFixed(2)} + span * (1.0 - exp(-(m - ${SHOULDER_KNEE.toFixed(2)}) / span));
  vec3 c = uBase + light * (s / max(m, 1e-4)) / LIGHT_RANGE;
#ifndef HDR
  c = max(c + triDither(gl_FragCoord.xy) / 255.0, 0.0);
#endif
  fragColor = vec4(c, 1.0);
}
`;

export class Lights extends LightList {
  private readonly target: RenderTarget;
  /** What surfaces sample: `target` through the shoulder. */
  private readonly resolved: RenderTarget;
  private readonly program: Program;
  private readonly resolve: Program;
  private readonly mesh: Mesh;
  /** Light buffer size = scene size / divisor. */
  private divisor = 4;
  private sceneW = 1;
  private sceneH = 1;
  private readonly link: LensLink;

  constructor(
    private readonly st: GLState,
    programs: Programs,
  ) {
    super();
    this.link = lensLink(st);
    const format = st.caps.hdr ? "rgba16f" : "rgba8";
    this.target = new RenderTarget(st, 1, 1, format);
    this.resolved = new RenderTarget(st, 1, 1, format);
    this.program = programs.create("light", VS, FS);
    this.resolve = programs.create("light-resolve", FULLSCREEN_VS, RESOLVE_FS);
    this.resolve.sampler("uSrc", 0);
    this.mesh = new Mesh(st, {
      instances: {
        stride: STRIDE * 4,
        capacity: MAX_LIGHTS,
        dynamic: true,
        attribs: [
          { loc: 1, size: 4, offset: 0 },
          { loc: 2, size: 4, offset: 16 },
        ],
      },
    });
  }

  resize(sceneW: number, sceneH: number): void {
    this.sceneW = sceneW;
    this.sceneH = sceneH;
    const w = Math.ceil(sceneW / this.divisor);
    const h = Math.ceil(sceneH / this.divisor);
    this.target.resize(w, h);
    this.resolved.resize(w, h);
  }

  setQuality(q: Quality): void {
    this.divisor = q === "high" ? 4 : 6;
    this.setLimit(q === "high" ? MAX_LIGHTS : 96);
    this.resize(this.sceneW, this.sceneH);
  }

  /** Start a frame, culling against the visible world rectangle (a light's reach counts, so lights just off screen still spill in). */
  beginFrame(view: View): void {
    this.begin(view.x0, view.y0, view.x1, view.y1);
  }

  /** Draw the list into the light buffer and leave it bound on the light unit. Needs the `Frame` block of this frame. */
  render(ambient: Rgb): void {
    const st = this.st;
    const k = st.caps.hdr ? 1 : 1 / LIGHT_RANGE_LDR;
    // Whole-scene light: what layers asked for, or the lightning flash, whichever is brighter.
    let gr = this.globalR;
    let gg = this.globalG;
    let gb = this.globalB;
    const own = 0.2126 * gr + 0.7152 * gg + 0.0722 * gb;
    const bolt = this.link.lightning * LIGHTNING_GAIN;
    const boltLuma = bolt * (0.2126 * LIGHTNING_R + 0.7152 * LIGHTNING_G + 0.0722 * LIGHTNING_B);
    if (boltLuma > own) {
      gr = bolt * LIGHTNING_R;
      gg = bolt * LIGHTNING_G;
      gb = bolt * LIGHTNING_B;
    }
    this.link.globalLuma = Math.max(own, boltLuma);
    // Unbind first: the buffer must not be sampled while it is the draw target.
    st.bindTexture(LIGHT_UNIT, null);
    this.target.bind();
    st.clear((ambient.r + gr) * k, (ambient.g + gg) * k, (ambient.b + gb) * k, 1);
    st.stats.lights = this.count;
    if (this.count === 0) {
      // Nothing but the base light: the cleared buffer is already the answer.
      st.bindTexture(LIGHT_UNIT, this.target.tex.handle);
      return;
    }
    this.mesh.setInstances(this.data, this.count);
    st.setBlend(Blend.ADD);
    this.program.use();
    this.mesh.drawInstanced(this.count);
    st.setBlend(Blend.NONE);
    this.resolved.bind();
    st.bindTexture(0, this.target.tex.handle);
    this.resolve.u3f("uBase", (ambient.r + gr) * k, (ambient.g + gg) * k, (ambient.b + gb) * k);
    st.drawFullscreen();
    st.bindTexture(0, null);
    st.bindTexture(LIGHT_UNIT, this.resolved.tex.handle);
  }

  dispose(): void {
    this.st.bindTexture(LIGHT_UNIT, null);
    this.target.dispose();
    this.resolved.dispose();
    this.program.dispose();
    this.resolve.dispose();
    this.mesh.dispose();
  }
}
