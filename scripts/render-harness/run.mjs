#!/usr/bin/env node
/**
 * Renderer harness: bundles entry.ts with esbuild, drives it in headless
 * Chromium (Playwright) and writes screenshots + a render benchmark.
 *
 *   NODE_PATH=$(npm root -g) node scripts/render-harness/run.mjs [options]
 *
 * Options:
 *   --days 2026-12-19,2026-12-21    days to render (default: two days)
 *   --sizes 1280x720,844x390,390x844
 *   --points ledge,ring,finish+40,0.55,splash   moments: mark names, run fractions,
 *                                   "<mark>+<ticks>", "splash" (fake fall at the lowest point)
 *                                   or "zip" (forced ledge zip after the first ring)
 *   --quality high|low              screenshot quality (default high)
 *   --dpr <n>                       device pixel ratio (default 3 for sizes under 900x500, else 1);
 *                                   the renderer gets what the game gives it: <= 1 on low, <= 2 on high
 *   --bench                         also time 300 frames at 'high' and 'low' (every day and size)
 *   --profile                       also print per-layer raster cost at 'high' and 'low' (every day and size)
 *   --pace <seconds>                also play in real time (requestAnimationFrame) at 'high' and 'low'
 *                                   and report frame pacing (every day and size)
 *   --governor                      pace with ResolutionGovernor driving setResolutionScale (stats: second half)
 *   --throttle <rate>               CPU slowdown for bench/profile/pace (CDP Emulation.setCPUThrottlingRate)
 *   --reps <n>                      repeat bench/profile n times and keep the best (shared machines are noisy)
 *   --skip <layer.method,...>       turn renderer layer calls into no-ops (e.g. post.draw) to attribute cost
 *   --no-shots                      skip screenshots
 *   --out <dir>                     output directory (default: $TMPDIR/webhook-render-harness)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith("--") ? true : v;
}

const days = String(arg("days", "2026-12-19,2026-12-21")).split(",");
const sizes = String(arg("sizes", "1280x720,844x390,390x844"))
  .split(",")
  .map((s) => s.split("x").map(Number));
const points = String(arg("points", "0.04,zip,ring+3,low,splash,checkpoint2,0.62,finish+30")).split(",");
const quality = String(arg("quality", "high"));
const bench = Boolean(arg("bench", false));
const profile = Boolean(arg("profile", false));
const pace = Number(arg("pace", 0));
const governed = process.argv.includes("--governor");
const throttle = Number(arg("throttle", 1));
const dprArg = arg("dpr", null);
const shots = !process.argv.includes("--no-shots");
const out = path.resolve(String(arg("out", path.join(os.tmpdir(), "webhook-render-harness"))));
fs.mkdirSync(out, { recursive: true });

const bundle = path.join(out, "harness.js");
execFileSync("npx", ["esbuild", path.join(here, "entry.ts"), "--bundle", "--format=esm", "--target=es2020", `--outfile=${bundle}`, "--log-level=warning"], {
  cwd: root,
  stdio: "inherit",
});

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("playwright not found: run with NODE_PATH=$(npm root -g) or install it.");
  process.exit(1);
}

const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#000;overflow:hidden}canvas{display:block;width:100vw;height:100vh}</style></head><body><canvas id="c"></canvas></body></html>`;

const browser = await chromium.launch();
const reps = Math.max(1, Number(arg("reps", 1)));
const skip = String(arg("skip", ""));
const bcdp = await browser.newBrowserCDPSession();
/** CPU ms used so far by renderer processes: unlike wall time, not inflated by other load on the machine. */
async function rendererCpu() {
  const { processInfo } = await bcdp.send("SystemInfo.getProcessInfo");
  return processInfo.filter((p) => p.type === "renderer").reduce((a, p) => a + p.cpuTime, 0) * 1000;
}
try {
  for (const day of days) {
    for (const [w, h] of sizes) {
      const dpr = dprArg !== null ? Number(dprArg) : w < 900 || h < 500 ? 3 : 1;
      const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
      const page = await context.newPage();
      page.on("pageerror", (e) => console.error("[page]", e.message));
      await page.setContent(html);
      await page.addScriptTag({ path: bundle, type: "module" });
      await page.waitForFunction(() => "harness" in window);
      const info = await page.evaluate(([d, cw, ch, r, q]) => window.harness.setup(d, cw, ch, r, q), [day, w, h, dpr, quality]);
      if (skip) await page.evaluate((l) => window.harness.skip(l), skip);
      console.log(`${day} ${info.name} palette=${info.palette} weather=${info.weather} bot=${info.finishMs}ms marks=${JSON.stringify(info.marks)}`);
      for (const p of shots ? points : []) {
        // "<mark>" | "<fraction>" | "<mark>+<ticks>" | "splash" (fake fall at the "low" mark)
        const [name, plus] = p.split("+");
        const splash = name === "splash";
        const zip = name === "zip";
        const ref = splash ? "low" : zip ? "ring" : name;
        const base = ref in info.marks ? info.marks[ref] : /^[\d.]+$/.test(ref) ? Math.round(Number(ref) * info.ticks) : null;
        if (base === null) continue;
        await page.evaluate((t) => window.harness.seek(t), base + Number(plus ?? 0));
        if (splash) await page.evaluate(() => window.harness.splash());
        if (zip) await page.evaluate(() => window.harness.zip());
        const file = path.join(out, `${day}_${w}x${h}_${p}.png`);
        await page.screenshot({ path: file });
        console.log("  wrote", file);
      }
      const cdp = throttle > 1 && (bench || profile || pace) ? await context.newCDPSession(page) : null;
      if (cdp) await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
      const tag = `${w}x${h}@${dpr}${throttle > 1 ? ` ${throttle}x slower` : ""}`;
      if (bench) {
        for (const q of ["high", "low"]) {
          let r = null;
          let cpu = Infinity;
          for (let k = 0; k < reps; k++) {
            await page.evaluate((t) => window.harness.seek(t), Math.round(info.ticks * 0.3));
            const c0 = await rendererCpu();
            const rr = await page.evaluate(([n, qq]) => window.harness.bench(n, qq), [300, q]);
            // bench() renders 20 warm-up frames before the 300 timed ones.
            cpu = Math.min(cpu, ((await rendererCpu()) - c0) / 320);
            if (!r || rr.frameMs < r.frameMs) r = rr;
          }
          console.log(
            `  bench ${tag} ${q}: render() ${r.renderMs.toFixed(2)} ms, with raster ${r.frameMs.toFixed(2)} ms (p95 ${r.p95Ms.toFixed(2)}), ` +
              `renderer CPU ${cpu.toFixed(2)} ms/frame`,
          );
        }
      }
      if (profile) {
        for (const q of ["high", "low"]) {
          const r = {};
          for (let k = 0; k < reps; k++) {
            await page.evaluate((t) => window.harness.seek(t), Math.round(info.ticks * 0.3));
            const rr = await page.evaluate(([n, qq]) => window.harness.profile(n, qq), [120, q]);
            for (const [key, ms] of Object.entries(rr)) r[key] = Math.min(r[key] ?? Infinity, ms);
          }
          const rows = Object.entries(r).sort((a, b) => b[1] - a[1]);
          console.log(`  profile ${tag} ${q}: ` + rows.map(([k, ms]) => `${k} ${ms.toFixed(2)}`).join(", "));
        }
      }
      if (pace > 0) {
        for (const q of ["high", "low"]) {
          await page.evaluate((t) => window.harness.seek(t), 1);
          const r = await page.evaluate(([s, qq, gv]) => window.harness.pace(s, qq, gv), [pace, q, governed]);
          const f = (x) => x.toFixed(1);
          console.log(
            `  pace ${tag} ${q}: frame avg ${f(r.avgMs)} p50 ${f(r.p50Ms)} p95 ${f(r.p95Ms)} p99 ${f(r.p99Ms)} max ${f(r.maxMs)} ms, ` +
              `>25ms ${r.over25}/${r.frames}, >34ms ${r.over34}; render() ${r.renderMs.toFixed(2)} (p95 ${r.renderP95Ms.toFixed(2)}) ms` +
              (governed ? `; governor scale ${r.scale} [${r.scaleChanges.join(" ")}]` : ""),
          );
        }
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
