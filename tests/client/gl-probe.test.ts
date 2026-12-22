/** Which renderer "auto" picks: WebGL only where a GPU stands behind it. */
import { afterEach, describe, expect, it, vi } from "vitest";

/** A WebGL2 context as far as the probe looks at it. */
function context(name: string, unmasked: boolean): Record<string, unknown> {
  const gl: Record<string, unknown> = {
    RENDERER: 1,
    MAX_TEXTURE_SIZE: 2,
    LINK_STATUS: 3,
    getExtension: (n: string) => (n === "WEBGL_debug_renderer_info" && unmasked ? { UNMASKED_RENDERER_WEBGL: 4 } : null),
    getParameter: (p: number) => (p === 2 ? 8192 : p === 4 ? name : p === 1 ? (unmasked ? "WebKit WebGL" : name) : 0),
    getProgramParameter: () => true,
  };
  for (const f of ["createShader", "createProgram"]) gl[f] = () => ({});
  for (const f of ["shaderSource", "compileShader", "attachShader", "linkProgram"]) gl[f] = () => {};
  return gl;
}

async function usable(getContext: (kind: string, opts?: { failIfMajorPerformanceCaveat?: boolean }) => unknown): Promise<boolean> {
  vi.resetModules();
  vi.stubGlobal("document", { createElement: () => ({ getContext }) });
  return (await import("@/client/render")).webglUsable();
}

afterEach(() => vi.unstubAllGlobals());

describe("webglUsable", () => {
  it.each(["ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)", "Apple GPU", "Adreno (TM) 740", "Mali-G78", "ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)"])("takes %s", async (name) => {
    expect(await usable(() => context(name, true))).toBe(true);
  });

  it.each([
    "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
    "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)",
    "llvmpipe (LLVM 15.0.7, 256 bits)",
    "Apple Software Renderer",
  ])("leaves %s to Canvas 2D", async (name) => {
    expect(await usable(() => context(name, true))).toBe(false);
    // A browser that has dropped the debug extension reports the name directly.
    expect(await usable(() => context(name, false))).toBe(false);
  });

  it("leaves a context the browser expects to be slow to Canvas 2D", async () => {
    expect(await usable((_, opts) => (opts?.failIfMajorPerformanceCaveat ? null : context("Some GPU", true)))).toBe(false);
  });
});
