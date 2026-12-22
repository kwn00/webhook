#!/usr/bin/env node
/**
 * Renderer harness: bundles entry.ts with esbuild, drives it in headless
 * Chromium (Playwright) and writes screenshots + a render benchmark.
 *
 *   NODE_PATH=$(npm root -g) node scripts/render-harness/run.mjs [options]
 *
 * Options:
 *   --renderer gl|2d                renderer under test (default gl = WebGL2; 2d = the Canvas 2D fallback)
 *   --days 2026-12-19,2026-12-21    days to render (default: two days)
 *   --sizes 1280x720,844x390,390x844
 *   --points ledge,ring,finish+40,0.55,splash   moments: mark names, run fractions,
 *                                   "<mark>+<ticks>", "splash" (fake fall at the lowest point),
 *                                   "zip" (forced ledge zip after the first ring), "ready" (idle on the
 *                                   start roof before the first press), "title" (the same under the
 *                                   title screen's drifting camera), "storm" (the peak of a lightning
 *                                   strike on a rain day, at 30% of the run) or "demo" (a run at 40% with the
 *                                   phase "ready", as behind the title)
 *   --warm <frames>                 frames rendered before each shot (default 90; fewer = faster, colder fx)
 *   --quality high|low              screenshot quality (default high)
 *   --dpr <n>                       device pixel ratio (default 3 for sizes under 900x500, else 1);
 *                                   the renderer gets what the game gives it: <= 1 on low, <= 2 on high
 *   --zoom <factor>                 camera zoom multiplier for close-ups; centres the camera on the player
 *   --at <dx,dy>                    with --zoom: look at the player position plus this world offset
 *   --bench                         also time 300 frames at 'high' and 'low' (every day and size)
 *   --pace <seconds>                also play in real time (requestAnimationFrame) at 'high' and 'low'
 *                                   and report frame pacing (every day and size)
 *   --governor                      pace with ResolutionGovernor driving setResolutionScale (stats: second half)
 *   --throttle <rate>               CPU slowdown for bench/profile/pace (CDP Emulation.setCPUThrottlingRate)
 *   --reps <n>                      repeat bench/profile n times and keep the best (shared machines are noisy)
 *   --no-shots                      skip screenshots
 *   --probe                         next to every screenshot write <name>.json: where the player, drones, rings,
 *                                   collision rects and the street are on screen (CSS px), for readability measurements
 *   --out <dir>                     output directory (default: $TMPDIR/webhook-render-harness)
 * WebGL only:
 *   --ldr                           force the RGBA8 fallback path (no float render targets)
 *   --gldebug                       check gl.getError() after every pass (slow) and fail on any error
 *   --layers sky,props,...          draw only these layers (names: LAYER_NAMES in gl/renderer.ts)
 *   --post key=value,...            override numeric PostParams (gl/post.ts), e.g. bloomIntensity=1.2,vignette=0
 *   --context-loss [n]              lose and restore the WebGL context n times in a row (default 1), check the
 *                                   picture comes back each time
 *   --robust [day]                  quality switches, the 2D city and back, a resize storm, a level change to `day` (default: the next
 *                                   listed day) and back, the phases, a fall + respawn and a long run, checking
 *                                   for logged errors, a lost picture and GPU memory creep after each
 *   --frames <n>                    frames of the long run in --robust and of the --alloc sample (default 3000 / 1200)
 *   --alloc                         heap-sample 1200 steady-state frames and report what render() allocates
 * Canvas 2D only:
 *   --profile                       per-layer raster cost at 'high' and 'low' (every day and size)
 *   --skip <layer.method,...>       turn renderer layer calls into no-ops (e.g. post.draw) to attribute cost
 *
 * Exits with status 1 when the page logged an error (shader compile failure,
 * GL error in --gldebug, exception inside the renderer) or a check failed.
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

const flag = (name) => process.argv.includes(`--${name}`);

const kind = String(arg("renderer", "gl"));
if (kind !== "gl" && kind !== "2d") {
  console.error(`--renderer must be gl or 2d (got ${kind})`);
  process.exit(1);
}
const days = String(arg("days", "2026-12-19,2026-12-21")).split(",");
const sizes = String(arg("sizes", "1280x720,844x390,390x844"))
  .split(",")
  .map((s) => s.split("x").map(Number));
const points = String(arg("points", "0.04,zip,ring+3,low,splash,checkpoint2,0.62,finish+30")).split(",");
const quality = String(arg("quality", "high"));
const bench = flag("bench");
const profile = flag("profile");
const pace = Number(arg("pace", 0));
const governed = flag("governor");
const throttle = Number(arg("throttle", 1));
const dprArg = arg("dpr", null);
const shots = !flag("no-shots");
const contextLoss = flag("context-loss");
const contextLossRounds = Math.max(1, Number(arg("context-loss", 1)) || 1);
const robust = flag("robust");
const robustDay = arg("robust", true);
const framesArg = Number(arg("frames", 0)) || 0;
const alloc = flag("alloc");
const probe = flag("probe");
const [atX, atY] = String(arg("at", "0,0")).split(",").map(Number);
const layerList = arg("layers", null);
const config = {
  kind,
  ldr: flag("ldr"),
  debug: flag("gldebug"),
  flat: flag("flat"),
  layers: typeof layerList === "string" ? layerList.split(",") : null,
  zoom: Number(arg("zoom", 1)) || 1,
  atX: atX || 0,
  atY: atY || 0,
  warm: Math.max(0, Number(arg("warm", 90))),
  post: Object.fromEntries(
    String(arg("post", ""))
      .split(",")
      .filter(Boolean)
      .map((kv) => {
        const [k, v] = kv.split("=");
        return [k, Number(v)];
      }),
  ),
};
const tagName = kind === "gl" && config.ldr ? "gl-ldr" : kind;
const out = path.resolve(String(arg("out", path.join(os.tmpdir(), "webhook-render-harness"))));
fs.mkdirSync(out, { recursive: true });

const bundle = path.join(out, "harness.js");
execFileSync(
  "npx",
  ["esbuild", path.join(here, "entry.ts"), "--bundle", "--format=esm", "--target=es2020", `--tsconfig=${path.join(root, "tsconfig.json")}`, `--outfile=${bundle}`, "--log-level=warning"],
  { cwd: root, stdio: "inherit" },
);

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
let failures = 0;
/** CPU ms used so far by renderer processes: unlike wall time, not inflated by other load on the machine. */
async function rendererCpu() {
  const { processInfo } = await bcdp.send("SystemInfo.getProcessInfo");
  return processInfo.filter((p) => p.type === "renderer").reduce((a, p) => a + p.cpuTime, 0) * 1000;
}

/** Sum a sampling heap profile by function: [{ name, bytes }], biggest first. */
function allocators(head) {
  const by = new Map();
  const walk = (node) => {
    if (node.selfSize > 0) {
      const f = node.callFrame;
      const name = `${f.functionName || "(anonymous)"} @${f.lineNumber + 1}`;
      by.set(name, (by.get(name) ?? 0) + node.selfSize);
    }
    for (const c of node.children ?? []) walk(c);
  };
  walk(head);
  return [...by.entries()].map(([name, bytes]) => ({ name, bytes })).sort((a, b) => b.bytes - a.bytes);
}

try {
  for (const day of days) {
    for (const [w, h] of sizes) {
      const dpr = dprArg !== null ? Number(dprArg) : w < 900 || h < 500 ? 3 : 1;
      const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
      const page = await context.newPage();
      page.on("pageerror", (e) => {
        failures++;
        console.error("[page]", e.message);
      });
      // A page with a real origin, so the renderer can fetch /gfx (served straight from public/).
      await page.route("http://harness.test/**", (route) => {
        const file = new URL(route.request().url()).pathname;
        if (file === "/") return route.fulfill({ contentType: "text/html", body: html });
        const local = path.join(root, "public", path.normalize(file));
        return fs.existsSync(local) ? route.fulfill({ path: local }) : route.fulfill({ status: 404, body: "" });
      });
      await page.goto("http://harness.test/");
      await page.addScriptTag({ path: bundle, type: "module" });
      await page.waitForFunction(() => "harness" in window);
      const info = await page.evaluate(([d, cw, ch, r, q, c]) => window.harness.setup(d, cw, ch, r, q, c), [day, w, h, dpr, quality, config]);
      if (skip) await page.evaluate((l) => window.harness.skip(l), skip);
      console.log(
        `${day} ${info.name} palette=${info.palette} weather=${info.weather} bot=${info.finishMs}ms renderer=${info.renderer}` +
          (info.hdr === null ? "" : info.hdr ? " (HDR targets)" : " (RGBA8 fallback)") +
          ` ${info.pixels}px${info.gpu ? ` gpu="${info.gpu}"` : ""} marks=${JSON.stringify(info.marks)}`,
      );
      /** Report (and count) what the page logged since the last check. */
      const checkErrors = async (where) => {
        const errs = await page.evaluate(() => window.harness.takeErrors());
        for (const e of errs) console.error(`  [${where}] ${e}`);
        failures += errs.length;
      };
      await checkErrors("setup");
      for (const p of shots ? points : []) {
        // "<mark>" | "<fraction>" | "<mark>+<ticks>" | "splash" (fake fall at the "low" mark)
        const [name, plus] = p.split("+");
        const splash = name === "splash";
        const zip = name === "zip";
        const idle = name === "ready" || name === "title";
        const storm = name === "storm";
        const demo = name === "demo";
        const ref = splash ? "low" : zip ? "ring" : storm ? "0.3" : demo ? "0.4" : name;
        const base = idle ? 0 : ref in info.marks ? info.marks[ref] : /^[\d.]+$/.test(ref) ? Math.round(Number(ref) * info.ticks) : null;
        if (base === null) continue;
        await page.evaluate((on) => window.harness.demo(on), demo);
        if (idle) await page.evaluate((title) => window.harness.ready(title), name === "title");
        else await page.evaluate((t) => window.harness.seek(t), base + Number(plus ?? 0));
        if (splash) await page.evaluate(() => window.harness.splash());
        if (zip) await page.evaluate(() => window.harness.zip());
        if (storm) await page.evaluate(() => window.harness.storm());
        // A WebGL frame reaches the page only once it is presented: wait for the compositor.
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const file = path.join(out, `${day}_${w}x${h}_${p}_${tagName}.png`);
        await page.screenshot({ path: file });
        console.log("  wrote", file, JSON.stringify(await page.evaluate(() => window.harness.load())));
        if (probe) fs.writeFileSync(file.replace(/\.png$/, ".json"), JSON.stringify(await page.evaluate(() => window.harness.probe())));
        await checkErrors(p);
      }
      const cdp = (throttle > 1 && (bench || profile || pace)) || alloc ? await context.newCDPSession(page) : null;
      if (cdp && throttle > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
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
            if (!r || rr.renderMs < r.renderMs) r = rr;
          }
          if (r.gl) {
            const g = r.gl;
            console.log(
              `  bench ${tag} ${q}: JS ${r.renderMs.toFixed(2)} ms/frame (p95 ${r.renderP95Ms.toFixed(2)}), ` +
                `draw calls ${g.drawCalls.toFixed(1)}, quads ${g.quads.toFixed(0)}, instances ${g.instances.toFixed(0)}, lights ${g.lights.toFixed(1)}, ` +
                `textures ${g.textureMB.toFixed(1)} MB, targets ${g.targetMB.toFixed(1)} MB; ` +
                `with software-GPU sync ${r.frameMs.toFixed(2)} ms (not representative)`,
            );
          } else {
            console.log(
              `  bench ${tag} ${q}: render() ${r.renderMs.toFixed(2)} ms, with raster ${r.frameMs.toFixed(2)} ms (p95 ${r.p95Ms.toFixed(2)}), ` +
                `renderer CPU ${cpu.toFixed(2)} ms/frame`,
            );
          }
        }
        await checkErrors("bench");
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
        await checkErrors("pace");
      }
      if (alloc && cdp) {
        const FRAMES = framesArg || 1200;
        await page.evaluate(([t, q]) => (window.harness.setQuality(q), window.harness.seek(t)), [Math.round(info.ticks * 0.3), quality]);
        // Warm up first: caches fill and the JIT settles, which is not steady state.
        await page.evaluate(() => window.harness.steady(600));
        await cdp.send("HeapProfiler.enable");
        await cdp.send("HeapProfiler.collectGarbage");
        await cdp.send("HeapProfiler.startSampling", { samplingInterval: 128 });
        await page.evaluate((n) => window.harness.steady(n), FRAMES);
        const { profile: heap } = await cdp.send("HeapProfiler.stopSampling");
        // Everything outside the steady loop (Playwright's own evaluate plumbing) is noise.
        const inLoop = [];
        const find = (node, inside) => {
          const here = inside || node.callFrame.functionName === "steady";
          if (here) inLoop.push(node);
          else for (const c of node.children ?? []) find(c, false);
        };
        find(heap.head, false);
        const rows = inLoop.flatMap((n) => allocators(n));
        const total = rows.reduce((a, r) => a + r.bytes, 0);
        console.log(
          `  alloc ${tag} ${quality}: ${(total / FRAMES).toFixed(1)} sampled bytes/frame over ${FRAMES} steady frames` +
            (rows.length ? `; top: ${rows.slice(0, 6).map((r) => `${r.name} ${r.bytes}B`).join(", ")}` : " (nothing allocated)"),
        );
        await checkErrors("alloc");
      }
      if (robust) {
        const other = typeof robustDay === "string" ? robustDay : days[(days.indexOf(day) + 1) % days.length];
        const r = await page.evaluate(([d, n]) => window.harness.robust(d, n), [other, framesArg || 3000]);
        for (const line of r.lines) console.log(`  robust ${tag}: ${line}`);
        if (!r.ok) failures++;
        await checkErrors("robust");
      }
      if (contextLoss) {
        await page.evaluate((t) => window.harness.seek(t), Math.round(info.ticks * 0.3));
        let r = { ok: true, detail: "" };
        for (let round = 1; round <= contextLossRounds && r.ok; round++) {
          r = await page.evaluate(() => window.harness.contextLoss());
          console.log(`  context loss ${tag}${contextLossRounds > 1 ? ` #${round}` : ""}: ${r.ok ? "OK" : "FAILED"} - ${r.detail}`);
        }
        if (!r.ok) failures++;
        if (r.ok && shots) {
          await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))));
          const file = path.join(out, `${day}_${w}x${h}_restored_${tagName}.png`);
          await page.evaluate(() => window.harness.render());
          await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))));
          await page.screenshot({ path: file });
          console.log("  wrote", file);
        }
        await checkErrors("context loss");
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
if (failures > 0) {
  console.error(`${failures} error(s)`);
  process.exit(1);
}
