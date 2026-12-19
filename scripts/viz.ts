// Debug: render a level slice + bot trajectory to PNG via Playwright.
import { generateLevel } from "../src/game/generator";
import { planBot as playBot } from "../src/game/bot";
import { simulateRun } from "../src/game/replay";
import { writeFileSync } from "fs";
const day = process.argv[2] ?? "2026-12-21";
const cx = Number(process.argv[3] ?? 2000);
const out = process.argv[4] ?? "viz.png";
const W = Number(process.argv[5] ?? 2400);
const lv = generateLevel(day);
const r = playBot(lv);
const { trajectory } = simulateRun(lv, r.events, { trajectory: true, maxTicks: 12000 });
const x0 = cx - W / 2, x1 = cx + W / 2, y0 = 100, y1 = 1600;
let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${y1 - y0}" viewBox="${x0} ${y0} ${W} ${y1 - y0}" style="background:#111">`;
svg += `<line x1="${x0}" y1="1500" x2="${x1}" y2="1500" stroke="red" stroke-width="3"/>`;
for (const s of lv.solids) svg += `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" fill="${s.kind === "building" ? "#334" : s.kind === "tower" ? "#446" : "#a63"}" stroke="#88f"/>`;
for (const a of lv.anchors) svg += `<circle cx="${a.x}" cy="${a.y}" r="14" fill="#0ff"/><circle cx="${a.x}" cy="${a.y}" r="580" fill="none" stroke="#0ff2"/>`;
for (const g of lv.rings) svg += `<circle cx="${g.x}" cy="${g.y}" r="58" fill="none" stroke="#ff0" stroke-width="4"/>`;
for (const c of lv.checkpoints) svg += `<line x1="${c.x}" y1="0" x2="${c.x}" y2="1500" stroke="#0f0" stroke-width="4"/>`;
svg += `<line x1="${lv.finishX}" y1="0" x2="${lv.finishX}" y2="1500" stroke="#fff" stroke-width="6"/>`;
if (trajectory) {
  const d = trajectory.data; let p = "";
  for (let i = 0; i <= trajectory.ticks; i += 2) { const x = d[i*4], y = d[i*4+1]; if (x > x0 - 200 && x < x1 + 200) p += `${p ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)} `; }
  svg += `<path d="${p}" fill="none" stroke="#f0f" stroke-width="3"/>`;
  for (let i = 0; i <= trajectory.ticks; i += 30) { const hx = d[i*4+2]; if (!isNaN(hx)) { const x = d[i*4], y = d[i*4+1]; if (x > x0 && x < x1) svg += `<line x1="${x}" y1="${y}" x2="${hx}" y2="${d[i*4+3]}" stroke="#fff4"/>`; } }
}
svg += `</svg>`;
const html = `<html><body style="margin:0">${svg}</body></html>`;
writeFileSync("viz.html", html);
(async () => {
  // @ts-expect-error -- playwright comes from the global install (NODE_PATH), not package.json
  const { chromium } = await import("playwright"); const b = await chromium.launch(); const pg = await b.newPage({ viewport: { width: W, height: y1 - y0 } }); await pg.setContent(html); await pg.screenshot({ path: out }); await b.close(); console.log("bot", r.finished, r.finishMs, "lastX", r.lastX); })();
