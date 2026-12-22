/**
 * Static check of the determinism contract (docs/ARCHITECTURE.md): code that
 * feeds the simulation, course generation or replay validation may only use
 * IEEE-754 + - * / and the Math functions that are exact on every engine.
 * Transcendentals (sin, pow, hypot, ...) and `**` are implementation-approximated,
 * so a browser and the server could disagree on a run's result.
 */
import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const GAME_DIR = new URL("../../src/game/", import.meta.url);
/** day.ts reads the wall clock to pick today's course. The generator only uses its calendar arithmetic (Date.UTC, exact everywhere). */
const OUTSIDE_SIM_PATH = new Set(["day.ts", "index.ts"]);
const EXACT_MATH = new Set(["sqrt", "abs", "min", "max", "floor", "round", "ceil", "imul"]);
/** Globals whose results depend on the host, the clock or the locale. */
const FORBIDDEN_GLOBALS = new Set(["Date", "performance", "crypto", "Intl"]);
const FORBIDDEN_METHODS = new Set(["localeCompare", "toLocaleString"]);

/** `x` in `a.x`, `{ x: 1 }` or a class/interface member named `x`: not a reference to a global. */
function isMemberName(node: ts.Identifier): boolean {
  const p = node.parent;
  return (
    (ts.isPropertyAccessExpression(p) ||
      ts.isPropertyAssignment(p) ||
      ts.isPropertySignature(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isMethodDeclaration(p)) &&
    p.name === node
  );
}

function violations(fileName: string, source: string): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const report = (node: ts.Node, what: string) => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    found.push(`${fileName}:${line + 1} ${what}`);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const member = isMemberName(node);
      if (node.text === "Math" && !member) {
        if (!ts.isPropertyAccessExpression(parent) || parent.expression !== node) report(node, "Math used as a value");
        else if (!EXACT_MATH.has(parent.name.text)) report(node, `Math.${parent.name.text}`);
      } else if (FORBIDDEN_GLOBALS.has(node.text) && !member) {
        report(node, node.text);
      } else if (FORBIDDEN_METHODS.has(node.text) && member && ts.isPropertyAccessExpression(parent)) {
        report(node, `.${node.text}()`);
      }
    } else if (node.kind === ts.SyntaxKind.AsteriskAsteriskToken || node.kind === ts.SyntaxKind.AsteriskAsteriskEqualsToken) {
      report(node, "** (Math.pow)");
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("determinism contract", () => {
  const files = readdirSync(GAME_DIR).filter((f) => f.endsWith(".ts") && !OUTSIDE_SIM_PATH.has(f));

  it("scans the whole deterministic core", () => {
    expect(files).toEqual(expect.arrayContaining(["constants.ts", "rng.ts", "level.ts", "generator.ts", "sim.ts", "replay.ts", "bot.ts"]));
  });

  it.each(files)("%s uses only exact arithmetic", (name) => {
    expect(violations(name, readFileSync(new URL(name, GAME_DIR), "utf8"))).toEqual([]);
  });

  it("the scanner flags every forbidden construct and ignores comments and strings", () => {
    const source = [
      "// Math.sin in a comment is fine",
      'const label = "Math.random()";',
      "const a = Math.sqrt(2) + Math.imul(3, 4);",
      "const b = Math.sin(a) + Math.hypot(a, a);",
      "const c = a ** 2;",
      "let d = 2; d **= 3;",
      "const m = Math; const r = m.random();",
      "const t = Date.now() + performance.now();",
      'const s = "b".localeCompare("a");',
      "const o = { Date: 1 }.Date;",
    ].join("\n");
    expect(violations("sample.ts", source)).toEqual([
      "sample.ts:4 Math.sin",
      "sample.ts:4 Math.hypot",
      "sample.ts:5 ** (Math.pow)",
      "sample.ts:6 ** (Math.pow)",
      "sample.ts:7 Math used as a value",
      "sample.ts:8 Date",
      "sample.ts:8 performance",
      "sample.ts:9 .localeCompare()",
    ]);
  });
});
