import { describe, expect, it } from "vitest";
import { BATCH_FS, BATCH_VS, CHUNKS, FULLSCREEN_VS } from "@/client/render/gl/core/chunks";
import { buildSource, resolveIncludes } from "@/client/render/gl/core/shader";

describe("gl shader sources", () => {
  it("expands includes once, at their first mention", () => {
    const chunks = { a: "A;\n#include <b>\n", b: "B;\n", c: "#include <a>\n#include <b>\nC;\n" };
    const out = resolveIncludes("#include <c>\n#include <a>\nmain;\n", chunks);
    expect(out.match(/A;/g)).toHaveLength(1);
    expect(out.match(/B;/g)).toHaveLength(1);
    expect(out.match(/C;/g)).toHaveLength(1);
    expect(out).not.toContain("#include");
    expect(out.indexOf("A;")).toBeLessThan(out.indexOf("B;"));
    expect(out.indexOf("B;")).toBeLessThan(out.indexOf("C;"));
    expect(out.indexOf("C;")).toBeLessThan(out.indexOf("main;"));
  });

  it("tolerates indentation and survives include cycles", () => {
    const chunks = { a: "A;\n  #include <b>\n", b: "B;\n\t#include <a>\n" };
    const out = resolveIncludes("   #include   <a>   \n", chunks);
    expect(out.match(/A;/g)).toHaveLength(1);
    expect(out.match(/B;/g)).toHaveLength(1);
  });

  it("rejects unknown chunks by name", () => {
    expect(() => resolveIncludes("#include <nope>\n")).toThrow(/nope/);
  });

  it("leaves text that only looks like an include alone", () => {
    const src = "// see #include <frame> above\nfloat x;\n";
    expect(resolveIncludes(src)).toBe(src);
  });

  it("resolves every built-in chunk and shader", () => {
    for (const name of Object.keys(CHUNKS)) {
      expect(resolveIncludes(`#include <${name}>\n`)).not.toContain("#include");
    }
    for (const src of [BATCH_VS, BATCH_FS, FULLSCREEN_VS]) expect(resolveIncludes(src)).not.toContain("#include");
    // The frame block is shared by several chunks but must be declared once.
    const all = resolveIncludes(Object.keys(CHUNKS).map((n) => `#include <${n}>`).join("\n") + "\n");
    expect(all.match(/uniform Frame/g)).toHaveLength(1);
    expect(all.match(/vec3 toneCurve/g)).toHaveLength(1);
  });

  it("builds a complete stage source", () => {
    const hdr = buildSource("FRAGMENT", "#include <tone>\nvoid main(){}\n", true, { QUALITY: 2, FANCY: true, OFF: false });
    expect(hdr.startsWith("#version 300 es\n")).toBe(true);
    expect(hdr).toContain("#define FRAGMENT\n");
    expect(hdr).toContain("#define HDR\n");
    expect(hdr).toContain("#define LIGHT_RANGE 1.0\n");
    expect(hdr).toContain("#define QUALITY 2\n");
    expect(hdr).toContain("#define FANCY\n");
    expect(hdr).not.toContain("OFF");
    expect(hdr).toContain("precision highp float;");
    // Defines come before the precision statements and the body.
    expect(hdr.indexOf("#define FANCY")).toBeLessThan(hdr.indexOf("precision highp float;"));
    expect(hdr.indexOf("precision highp float;")).toBeLessThan(hdr.indexOf("toneCurve"));

    const ldr = buildSource("VERTEX", "void main(){}\n", false);
    expect(ldr).toContain("#define VERTEX\n");
    expect(ldr).not.toContain("#define HDR");
    expect(ldr).toContain("#define LIGHT_RANGE 2.0\n");
  });
});
