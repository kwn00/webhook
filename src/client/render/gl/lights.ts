/**
 * Scene lighting: a per-frame list of lights rendered additively into a
 * low-resolution light buffer that lit surfaces sample by screen position.
 *
 *   light(f) {                                    // Layer.light, once per frame
 *     f.lights.point(drone.x, drone.y, 220, f.theme.secondary, 1.4);
 *     f.lights.box(sign.x, sign.y, sign.w / 2, 0, 160, f.theme.primary, 0.8);
 *   }
 *
 * The buffer starts at the ambient colour (plus `global`, e.g. lightning) and
 * every light adds `colour * intensity * falloff`, falloff being a smooth
 * quadratic that reaches zero `radius` away from the light's centre (point)
 * or from its box (signs, roof edges, the street: a box with a huge half
 * width is a horizontal band). A lit surface shows `albedo * buffer`; with
 * the theme's `*Lit` albedos, intensity 1 roughly triples the unlit
 * brightness at the centre. Positions are play-plane world units.
 *
 * Adding is allocation-free and culled to the view; lights beyond the
 * capacity are dropped (`dropped` counts them).
 */
import { type GLState, LIGHT_UNIT, Blend } from "./core/context";
import { Mesh } from "./core/mesh";
import type { Program, Programs } from "./core/shader";
import { LIGHT_RANGE_LDR } from "./core/shader";
import { RenderTarget } from "./core/texture";
import type { Quality } from "../../types";
import type { Rgb } from "./theme";
import type { View } from "./view";

export const MAX_LIGHTS = 256;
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

const VS = /* glsl */ `
#include <view>
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aBox;
layout(location = 2) in vec4 aLight;
out vec2 vLocal;
flat out vec2 vHalf;
flat out vec4 vLight;
void main() {
  vec2 local = (aCorner * 2.0 - 1.0) * (aBox.zw + aLight.a);
  vLocal = local;
  vHalf = aBox.zw;
  vLight = aLight;
  gl_Position = worldToClip(aBox.xy + local);
}
`;

const FS = /* glsl */ `
#include <dither>
in vec2 vLocal;
flat in vec2 vHalf;
flat in vec4 vLight;
out vec4 fragColor;
void main() {
  float d = length(max(abs(vLocal) - vHalf, 0.0));
  float g = max(1.0 - d / vLight.a, 0.0);
  vec3 c = vLight.rgb * (g * g) / LIGHT_RANGE;
#ifndef HDR
  // 8-bit accumulation: dither so the falloff does not band.
  c = max(dither8(c, gl_FragCoord.xy, 1.0), 0.0);
#endif
  fragColor = vec4(c, 1.0);
}
`;

export class Lights extends LightList {
  private readonly target: RenderTarget;
  private readonly program: Program;
  private readonly mesh: Mesh;
  /** Light buffer size = scene size / divisor. */
  private divisor = 4;
  private sceneW = 1;
  private sceneH = 1;

  constructor(
    private readonly st: GLState,
    programs: Programs,
  ) {
    super();
    this.target = new RenderTarget(st, 1, 1, st.caps.hdr ? "rgba16f" : "rgba8");
    this.program = programs.create("light", VS, FS);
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
    this.target.resize(Math.ceil(sceneW / this.divisor), Math.ceil(sceneH / this.divisor));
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
    // Unbind first: the buffer must not be sampled while it is the draw target.
    st.bindTexture(LIGHT_UNIT, null);
    this.target.bind();
    st.clear((ambient.r + this.globalR) * k, (ambient.g + this.globalG) * k, (ambient.b + this.globalB) * k, 1);
    if (this.count > 0) {
      this.mesh.setInstances(this.data, this.count);
      st.setBlend(Blend.ADD);
      this.program.use();
      this.mesh.drawInstanced(this.count);
    }
    st.stats.lights = this.count;
    st.bindTexture(LIGHT_UNIT, this.target.tex.handle);
  }

  dispose(): void {
    this.st.bindTexture(LIGHT_UNIT, null);
    this.target.dispose();
    this.program.dispose();
    this.mesh.dispose();
  }
}
