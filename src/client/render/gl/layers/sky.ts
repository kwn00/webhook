/**
 * Sky (stub): vertical gradient with a sprinkle of twinkling stars, as one
 * full-screen custom shader in the SKY pass.
 *
 * Shows: a custom program built from chunks, per-level uniforms, the `Frame`
 * block (uCamera, uClock, uTarget) and `st.drawFullscreen()`.
 */
import type { Level } from "@/game/level";
import { FULLSCREEN_VS } from "../core/chunks";
import { Blend } from "../core/context";
import type { Program } from "../core/shader";
import { type FrameCtx, type Layer, Pass, type RenderCtx } from "../frame";
import type { GLTheme } from "../theme";

const FS = /* glsl */ `
#include <view>
#include <noise>
#include <scene_out>
in vec2 vUv;
out vec4 fragColor;
uniform vec3 uTop;
uniform vec3 uBottom;
void main() {
  vec3 c = mix(uBottom, uTop, smoothstep(0.0, 1.0, vUv.y));
  // Stars on a CSS-px grid that drifts a little against the camera (deepest parallax).
  vec2 css = gl_FragCoord.xy / (uTarget.x * uScreen.x * 0.5) + uCamera.xy * vec2(0.012, -0.012) * uCamera.z;
  vec2 cell = floor(css / 28.0);
  float pick = hash21(cell);
  if (pick > 0.86) {
    vec2 at = (cell + 0.2 + 0.6 * hash22(cell + 3.7)) * 28.0;
    float twinkle = 0.6 + 0.4 * sin(uClock.x * (1.0 + 3.0 * pick) + pick * 40.0);
    float star = (1.0 - smoothstep(0.0, 1.5, length(css - at))) * twinkle;
    c += star * smoothstep(0.25, 0.8, vUv.y) * (0.35 + 0.5 * hash21(cell + 9.1));
  }
  fragColor = sceneOut(vec4(c, 1.0));
}
`;

export class Sky implements Layer {
  private program: Program | null = null;

  init(rc: RenderCtx): void {
    this.program = rc.programs.create("sky", FULLSCREEN_VS, FS);
  }

  setLevel(_level: Level, theme: GLTheme): void {
    const p = this.program;
    if (!p) return;
    p.u3fv("uTop", theme.skyTop.v);
    p.u3fv("uBottom", theme.skyBottom.v);
  }

  draw(f: FrameCtx, pass: Pass): void {
    if (pass !== Pass.SKY || !this.program) return;
    f.st.setBlend(Blend.NONE);
    this.program.use();
    f.st.drawFullscreen();
  }

  dispose(): void {
    this.program?.dispose();
    this.program = null;
  }
}
