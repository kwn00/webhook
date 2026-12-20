/**
 * Backdrop (stub): one plain skyline band on a parallax plane, FAR pass.
 *
 * Shows the static-geometry recipe: boxes generated once per level (seeded
 * from `level.seed`, so a day always looks the same), uploaded as an instance
 * buffer, and drawn with a small custom program on a `view.plane` transform:
 * one draw call, no per-frame JS work.
 */
import { BUILDING_BOTTOM, COURSE_LENGTH } from "@/game/constants";
import type { Level } from "@/game/level";
import { Rng } from "@/game/rng";
import { Blend } from "../core/context";
import { Mesh } from "../core/mesh";
import type { Program } from "../core/shader";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import type { GLTheme } from "../theme";

/** Horizontal / vertical scroll relative to the play plane, and the camera height at which plane y equals world y. */
const PARALLAX_X = 0.3;
const PARALLAX_Y = 0.85;
const REF_Y = 1000;
/** Plane units beyond both ends of the course (covers the widest screens at the lowest zoom). */
const MARGIN = 2200;
/** Floats per instance: x, y, w, h, shade. */
const STRIDE = 5;

const VS = /* glsl */ `
#include <view>
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aRect;
layout(location = 2) in float aShade;
uniform vec4 uView;
out vec2 vCorner;
out float vShade;
void main() {
  vCorner = aCorner;
  vShade = aShade;
  gl_Position = toClip(aRect.xy + aCorner * aRect.zw, uView);
}
`;

const FS = /* glsl */ `
#include <scene_out>
in vec2 vCorner;
in float vShade;
out vec4 fragColor;
uniform vec3 uBody;
uniform vec3 uRim;
void main() {
  // Lighter towards the roof, each box its own shade.
  vec3 c = mix(uBody, uRim, (1.0 - vCorner.y) * 0.35 + vShade * 0.25);
  fragColor = sceneOut(vec4(c, 1.0));
}
`;

export class Backdrop implements Layer {
  private rc: RenderCtx | null = null;
  private program: Program | null = null;
  private mesh: Mesh | null = null;
  private readonly viewT = new Float32Array(4);

  init(rc: RenderCtx): void {
    this.rc = rc;
    this.program = rc.programs.create("backdrop", VS, FS);
  }

  setLevel(level: Level, theme: GLTheme): void {
    const rc = this.rc;
    if (!rc || !this.program) return;
    const rng = new Rng(level.seed ^ 0x5ca1ab1e);
    const boxes: number[] = [];
    for (let x = -MARGIN; x < COURSE_LENGTH * PARALLAX_X + MARGIN; ) {
      const w = rng.range(70, 190);
      const top = rng.range(620, 1120);
      boxes.push(x, top, w, BUILDING_BOTTOM - top, rng.next());
      x += w + (rng.chance(0.3) ? rng.range(10, 60) : 0);
    }
    this.mesh?.dispose();
    this.mesh = new Mesh(rc.st, {
      instances: {
        data: new Float32Array(boxes),
        stride: STRIDE * 4,
        attribs: [
          { loc: 1, size: 4, offset: 0 },
          { loc: 2, size: 1, offset: 16 },
        ],
      },
    });
    this.program.u3fv("uBody", theme.layers[1].v);
    this.program.u3fv("uRim", theme.layerRims[1].v);
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass !== Pass.FAR || !this.program || !this.mesh) return;
    f.st.setBlend(Blend.NONE);
    this.program.u4fv("uView", f.view.plane(this.viewT, PARALLAX_X, PARALLAX_Y, 0, REF_Y));
    this.mesh.drawInstanced();
  }

  dispose(): void {
    this.mesh?.dispose();
    this.program?.dispose();
    this.mesh = null;
    this.program = null;
    this.rc = null;
  }
}
