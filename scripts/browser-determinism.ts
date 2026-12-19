/**
 * Cross-runtime determinism check, Node against headless Chromium (Playwright).
 *
 * 1. planBot + replay for several days: course digests, the bot's full input
 *    log (planBot runs thousands of rollouts, so any divergence changes its
 *    choices), replayed finish time, final x/y/vx/vy, ghost trajectory and
 *    exact per-tick trace.
 * 2. Every course and run pinned in tests/golden.json (bot and fuzz runs, which
 *    cover falls, respawns and odd input sequences) is replayed in both
 *    runtimes and compared with each other and with the stored values.
 *
 * Usage: npx tsx scripts/browser-determinism.ts [YYYY-MM-DD ...]   (days for part 1)
 * Prints PASS/FAIL per check; exits with code 1 on any mismatch.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { type CrossRuntimeInput, type CrossRuntimeResults, GOLDEN_RUN_FIELDS, type GoldenFile, crossRuntimeResults } from "../tests/game/helpers";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_DAYS = ["2026-12-19", "2026-12-24", "2027-01-01", "2027-02-14", "2028-02-29"];

/** The slice of Playwright's API used here (it is not a project dependency, so no typings). */
interface Page {
  on(event: "pageerror", listener: (error: Error) => void): void;
  setContent(html: string): Promise<void>;
  addScriptTag(options: { content: string }): Promise<unknown>;
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
}
interface Browser {
  version(): string;
  newPage(): Promise<Page>;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(): Promise<Browser> };
}

type DeterminismGlobal = { __determinism: (input: CrossRuntimeInput) => CrossRuntimeResults };

/** Resolve Playwright from the project, NODE_PATH, or the global npm root. */
function loadPlaywright(): Playwright {
  const local = createRequire(path.join(ROOT, "package.json"));
  try {
    return local("playwright") as Playwright;
  } catch {
    const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    return createRequire(path.join(globalRoot, "noop.js"))("playwright") as Playwright;
  }
}

async function bundleForBrowser(): Promise<string> {
  const result = await build({
    stdin: {
      contents: [
        'import { crossRuntimeResults } from "./tests/game/helpers";',
        "(globalThis as unknown as { __determinism: unknown }).__determinism = crossRuntimeResults;",
      ].join("\n"),
      resolveDir: ROOT,
      sourcefile: "browser-determinism-entry.ts",
      loader: "ts",
    },
    tsconfig: path.join(ROOT, "tsconfig.json"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2020",
    write: false,
    logLevel: "error",
  });
  return result.outputFiles[0].text;
}

async function runInChromium(code: string, input: CrossRuntimeInput): Promise<{ results: CrossRuntimeResults; version: string }> {
  const browser = await loadPlaywright().chromium.launch();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setContent("<!doctype html><title>webhook determinism</title>");
    await page.addScriptTag({ content: code });
    const results = await page.evaluate((i) => (globalThis as unknown as DeterminismGlobal).__determinism(i), input);
    if (errors.length > 0) throw new Error(`page errors: ${errors.join("; ")}`);
    return { results, version: browser.version() };
  } finally {
    await browser.close();
  }
}

/** Names of the fields (or nested replay fields) that differ. */
function diffFields<T extends object>(a: T, b: T | undefined, keys: readonly (keyof T)[] = Object.keys(a) as (keyof T)[]): string[] {
  if (!b) return ["missing"];
  return keys.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map(String);
}

async function main(): Promise<void> {
  const days = process.argv.slice(2).length > 0 ? process.argv.slice(2) : DEFAULT_DAYS;
  const golden = JSON.parse(readFileSync(path.join(ROOT, "tests/golden.json"), "utf8")) as GoldenFile;
  const input: CrossRuntimeInput = {
    days,
    courseDays: golden.courses.map((c) => c.day),
    runs: golden.runs.map(({ day, label, inputs, maxTicks }) => ({ day, label, inputs, maxTicks })),
  };

  const t0 = performance.now();
  const node = crossRuntimeResults(input);
  const tNode = performance.now();
  const browser = await runInChromium(await bundleForBrowser(), input);
  const tBrowser = performance.now();
  const web = browser.results;

  console.log(`Node ${process.version} (V8 ${process.versions.v8}) vs Chromium ${browser.version}`);
  let checks = 0;
  let failed = 0;
  const report = (name: string, diff: string[], summary: string) => {
    checks++;
    if (diff.length > 0) failed++;
    console.log(`${diff.length === 0 ? "PASS" : "FAIL"} ${name}  ${summary}${diff.length ? `  differs: ${diff.join(", ")}` : ""}`);
  };

  node.bots.forEach((a, i) => {
    const b = web.bots[i];
    const diff = [...diffFields(a, b, ["day", "course", "inputs", "bot"]), ...diffFields(a.replay, b?.replay).map((k) => `replay.${k}`)];
    report(`bot ${a.day}`, diff, `finish ${a.replay.finishMs} ms, ${a.replay.ticks} ticks, ${a.inputs.split(",").length} input ints`);
    if (!a.replay.finished) console.log(`     warning: planBot did not finish ${a.day}`);
  });
  node.courses.forEach((a, i) => {
    const stored = golden.courses[i];
    report(`course ${a.day}`, [...diffFields(a, web.courses[i]).map((k) => `chromium.${k}`), ...diffFields(stored, a).map((k) => `golden.${k}`)], `geometry ${a.geometry}`);
  });
  node.runs.forEach((a, i) => {
    const stored = golden.runs[i];
    const diff = [
      ...diffFields(a, web.runs[i], GOLDEN_RUN_FIELDS).map((k) => `chromium.${k}`),
      ...diffFields(stored, a, GOLDEN_RUN_FIELDS).map((k) => `golden.${k}`),
    ];
    report(`golden ${a.day} ${a.label}`, diff, `${a.ticks} ticks, falls ${a.falls}, trace ${a.trace}`);
  });

  console.log(
    `${failed === 0 ? "PASS" : "FAIL"}: ${checks - failed}/${checks} checks identical ` +
      `(node ${Math.round(tNode - t0)} ms, bundle + chromium ${Math.round(tBrowser - tNode)} ms)`,
  );
  if (failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error("FAIL:", error);
  process.exitCode = 1;
});
