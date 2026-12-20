/**
 * Generator tuning: run a bot over consecutive daily courses.
 *
 *   npx tsx scripts/bot-sweep.ts [days=40] [plan|simple|precise] [startDay=2026-12-19]
 *
 * plan    = planBot (expert par; must finish every course)
 * simple  = playBot, the novice one-button proxy (auto-aim, sloppy timing, respawns when stuck)
 * precise = playBot with perfectly repeatable timing and no respawns
 *
 * Every run's inputs are also round-tripped through the wire format and replayed
 * (what the server validator does); "replay mismatches" must stay 0.
 */
import { generateLevel } from "../src/game/generator";
import { playBot, planBot } from "../src/game/bot";
import { addDays } from "../src/game/day";
import { simulateRun, encodeInputs, decodeInputs } from "../src/game/replay";
import { INPUT_RESPAWN } from "../src/game/sim";

const n = Number(process.argv[2] ?? 40);
const mode = process.argv[3] ?? "plan";
const startDay = process.argv[4] ?? "2026-12-19";
if (!["plan", "simple", "precise"].includes(mode)) throw new Error(`unknown mode ${mode}`);

let mismatch = 0;
let totalFalls = 0;
let respawns = 0;
const times: number[] = [];
const fails: string[] = [];
const t0 = Date.now();
for (let i = 0; i < n; i++) {
  const day = addDays(startDay, i);
  const lv = generateLevel(day);
  const r = mode === "plan" ? planBot(lv) : playBot(lv, { precise: mode === "precise" });
  const dec = decodeInputs(encodeInputs(r.events));
  if (!dec) mismatch++;
  else {
    const rep = simulateRun(lv, dec);
    if (rep.result.finishMs !== r.finishMs || rep.result.finished !== r.finished) mismatch++;
  }
  const asked = r.events.filter((e) => e.code === INPUT_RESPAWN).length;
  respawns += asked;
  totalFalls += r.falls - asked;
  if (r.finished) times.push(r.finishMs);
  else fails.push(`${day}(falls=${r.falls},x=${Math.round(r.lastX)})`);
  if (i < 8)
    console.log(
      day, lv.name, lv.palette.id, lv.weather,
      "solids", lv.solids.length, "anchors", lv.anchors.length, "rings", lv.rings.length, "finishX", lv.finishX,
      "->", r.finished ? (r.finishMs / 1000).toFixed(2) + "s" : "DNF", "falls", r.falls, "events", r.events.length,
    );
}
times.sort((a, b) => a - b);
const pct = (p: number) => (times.length ? (times[Math.min(times.length - 1, Math.floor(times.length * p))] / 1000).toFixed(2) + "s" : "-");
console.log(
  `${mode}: finished ${times.length}/${n} (${((100 * times.length) / n).toFixed(1)}%), ` +
    `min ${pct(0)} median ${pct(0.5)} p90 ${pct(0.9)} max ${pct(1)}, ` +
    `falls ${totalFalls}, stuck respawns ${respawns}, replay mismatches ${mismatch}, ${Date.now() - t0}ms`,
);
if (fails.length) console.log("fails:", fails.slice(0, 20).join(" "));
