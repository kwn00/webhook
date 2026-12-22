/**
 * Debug: render a level slice + a bot trajectory to PNG via Playwright.
 *
 *   npx tsx scripts/viz.ts <day> [centerX|stuck] [out.png] [width] [simple|plan]
 *
 * `stuck` centers the view on the furthest point the bot reached (useful for DNFs).
 * Magenta = trajectory, white = rope every 30 ticks, green dots = auto-aim presses,
 * orange dots = releases, faint cyan circles = drone hook range, amber text = generator patterns.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { HOOK_RANGE, STREET_Y } from "../src/game/constants";
import { type CourseSection, generateLevel } from "../src/game/generator";
import { planBot, playBot } from "../src/game/bot";
import { simulateRun } from "../src/game/replay";
import { INPUT_PRESS_AUTO, INPUT_RELEASE } from "../src/game/sim";

const day = process.argv[2] ?? "2026-12-21";
const center = process.argv[3] ?? "2000";
const out = process.argv[4] ?? "viz.png";
const W = Number(process.argv[5] ?? 2400);
const mode = process.argv[6] ?? "plan";

const sections: CourseSection[] = [];
const lv = generateLevel(day, sections);
const r = mode === "simple" ? playBot(lv) : planBot(lv);
const { trajectory } = simulateRun(lv, r.events, { trajectory: true, maxTicks: r.ticks });

let maxX = lv.start.x;
if (trajectory) for (let i = 0; i <= trajectory.ticks; i++) maxX = Math.max(maxX, trajectory.data[i * 4]);
const cx = center === "stuck" ? Math.round(maxX) : Number(center);

const x0 = cx - W / 2,
  x1 = cx + W / 2,
  y0 = 100,
  y1 = 1600;
let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${y1 - y0}" viewBox="${x0} ${y0} ${W} ${y1 - y0}" style="background:#111">`;
svg += `<line x1="${x0}" y1="${STREET_Y}" x2="${x1}" y2="${STREET_Y}" stroke="red" stroke-width="3"/>`;
for (let gx = Math.ceil(x0 / 500) * 500; gx < x1; gx += 500)
  svg += `<text x="${gx + 4}" y="${y0 + 24}" fill="#888" font-size="20">${gx}</text><line x1="${gx}" y1="${y0}" x2="${gx}" y2="${y0 + 30}" stroke="#888"/>`;
for (const s of sections) svg += `<text x="${s.x0 + 4}" y="${y0 + 56}" fill="#fc6" font-size="22">${s.name}</text>`;
for (const s of lv.solids)
  svg += `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" fill="${s.kind === "building" ? "#334" : s.kind === "tower" ? "#446" : "#a63"}" stroke="#88f"/>`;
for (const a of lv.anchors)
  svg += `<circle cx="${a.x}" cy="${a.y}" r="14" fill="#0ff"/><circle cx="${a.x}" cy="${a.y}" r="${HOOK_RANGE}" fill="none" stroke="#0ff2"/>`;
for (const g of lv.rings) svg += `<circle cx="${g.x}" cy="${g.y}" r="58" fill="none" stroke="#ff0" stroke-width="4"/>`;
for (const c of lv.checkpoints) svg += `<line x1="${c.x}" y1="0" x2="${c.x}" y2="${STREET_Y}" stroke="#0f0" stroke-width="4"/>`;
svg += `<line x1="${lv.finishX}" y1="0" x2="${lv.finishX}" y2="${STREET_Y}" stroke="#fff" stroke-width="6"/>`;
if (trajectory) {
  const d = trajectory.data;
  let p = "";
  for (let i = 0; i <= trajectory.ticks; i += 2) {
    const x = d[i * 4],
      y = d[i * 4 + 1];
    if (x > x0 - 200 && x < x1 + 200) p += `${p ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)} `;
  }
  svg += `<path d="${p}" fill="none" stroke="#f0f" stroke-width="3"/>`;
  for (let i = 0; i <= trajectory.ticks; i += 30) {
    const hx = d[i * 4 + 2];
    if (!isNaN(hx)) {
      const x = d[i * 4],
        y = d[i * 4 + 1];
      if (x > x0 && x < x1) svg += `<line x1="${x}" y1="${y}" x2="${hx}" y2="${d[i * 4 + 3]}" stroke="#fff4"/>`;
    }
  }
  for (const e of r.events) {
    if (e.tick > trajectory.ticks) break;
    const x = d[e.tick * 4],
      y = d[e.tick * 4 + 1];
    if (x < x0 || x > x1) continue;
    const color = e.code === INPUT_RELEASE ? "#f90" : e.code === INPUT_PRESS_AUTO ? "#0f0" : "#08f";
    svg += `<circle cx="${x}" cy="${y}" r="6" fill="${color}"/>`;
  }
}
svg += `</svg>`;
const html = `<html><body style="margin:0">${svg}</body></html>`;
writeFileSync(join(dirname(out), "viz.html"), html);
type Chromium = {
  launch(): Promise<{
    newPage(o: { viewport: { width: number; height: number } }): Promise<{
      setContent(html: string): Promise<void>;
      screenshot(o: { path: string }): Promise<unknown>;
    }>;
    close(): Promise<void>;
  }>;
};
/** Resolve Playwright from the project, NODE_PATH, or the global npm root. */
function loadChromium(): Chromium {
  try {
    return (createRequire(resolve("package.json"))("playwright") as { chromium: Chromium }).chromium;
  } catch {
    const globalRoot = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    return (createRequire(join(globalRoot, "noop.js"))("playwright") as { chromium: Chromium }).chromium;
  }
}
(async () => {
  const chromium = loadChromium();
  const b = await chromium.launch();
  const pg = await b.newPage({ viewport: { width: W, height: y1 - y0 } });
  await pg.setContent(html);
  await pg.screenshot({ path: out });
  await b.close();
  console.log(`${mode} bot finished=${r.finished} ${r.finishMs} ms falls=${r.falls} lastX=${Math.round(r.lastX)} maxX=${Math.round(maxX)} -> ${out}`);
})();
