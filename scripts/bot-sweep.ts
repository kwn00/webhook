import { generateLevel } from "../src/game/generator";
import { playBot, planBot } from "../src/game/bot";
import { addDays } from "../src/game/day";
import { simulateRun, encodeInputs, decodeInputs } from "../src/game/replay";

const n = Number(process.argv[2] ?? 40);
const mode = process.argv[3] ?? "plan";
const startDay = process.argv[4] ?? "2026-12-19";
let fin = 0, totalMs = 0, totalFalls = 0, mismatch = 0;
const fails: string[] = [];
const t0 = Date.now();
for (let i = 0; i < n; i++) {
  const day = addDays(startDay, i);
  const lv = generateLevel(day);
  const r = mode === "plan" ? planBot(lv) : playBot(lv);
  const dec = decodeInputs(encodeInputs(r.events));
  if (dec) {
    const rep = simulateRun(lv, dec);
    if (rep.result.finishMs !== r.finishMs || rep.result.finished !== r.finished) mismatch++;
  }
  const st = (r as any).stuckX;
  if (r.finished) { fin++; totalMs += r.finishMs; totalFalls += r.falls; }
  else fails.push(`${day}(falls=${r.falls},x=${Math.round((r as any).lastX)})`);
  if (i < 8) console.log(day, lv.name, lv.palette.id, lv.weather, "solids", lv.solids.length, "anchors", lv.anchors.length, "rings", lv.rings.length, "finishX", lv.finishX, "->", r.finished ? (r.finishMs/1000).toFixed(2)+"s" : "DNF", "falls", r.falls, "events", r.events.length);
}
console.log(`finished ${fin}/${n}, avg ${(totalMs/Math.max(1,fin)/1000).toFixed(2)}s, avg falls ${(totalFalls/Math.max(1,fin)).toFixed(2)}, replay mismatches ${mismatch}, ${Date.now()-t0}ms`);
if (fails.length) console.log("fails:", fails.slice(0, 20).join(" "));
