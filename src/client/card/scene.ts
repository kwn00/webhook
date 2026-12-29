/** The picture on the card: the day's city as a ring, and the run as a line of light around it. */
import { MEDAL_COLOR } from "@/client/medals";
import { type Theme, mix, rgba } from "@/client/render/theme";
import type { RunTrace } from "@/client/run-trace";
import { STREET_Y } from "@/game/constants";
import type { Level, Weather } from "@/game/level";
import type { Medal } from "@/game/pace";
import { Rng } from "@/game/rng";
import { type Ctx, canvas, release } from "./canvas";
import { type Ring, ringOf } from "./ring";

const TAU = Math.PI * 2;

/** Straight lines of the level become arcs: a corner every so many units. */
const ARC_STEP = 90;

/** Adds a level line at height `y` to the path. */
function along(c: Ctx, ring: Ring, x0: number, x1: number, y: number, join = false): void {
  const n = Math.max(1, Math.ceil(Math.abs(x1 - x0) / ARC_STEP));
  for (let i = 0; i <= n; i++) {
    const [px, py] = ring.at(x0 + ((x1 - x0) * i) / n, y);
    if (i > 0 || join) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
}

function box(c: Ctx, ring: Ring, x0: number, y0: number, x1: number, y1: number): void {
  c.beginPath();
  along(c, ring, x0, x1, y0);
  along(c, ring, x1, x0, y1, true);
  c.closePath();
}

function disc(c: Ctx, x: number, y: number, r: number): void {
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
}

export function drawSky(c: Ctx, w: number, h: number, th: Theme, weather: Weather, cx: number, cy: number): void {
  const sky = c.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, th.skyTop);
  sky.addColorStop(0.55, mix(th.skyTop, th.skyBottom, 0.75));
  sky.addColorStop(1, mix(th.skyTop, th.skyBottom, 0.25));
  c.fillStyle = sky;
  c.fillRect(0, 0, w, h);
  const r = Math.max(w, h) / 2;
  const glow = c.createRadialGradient(cx, cy, 0, cx, cy, r);
  const dense = weather === "fog" ? 1.6 : 1;
  glow.addColorStop(0, rgba(th.haze, 0.3 * dense));
  glow.addColorStop(0.6, rgba(th.haze, 0.1 * dense));
  glow.addColorStop(1, rgba(th.haze, 0));
  c.fillStyle = glow;
  c.fillRect(0, 0, w, h);
  drawWeather(c, w, h, th, weather);
}

function drawWeather(c: Ctx, w: number, h: number, th: Theme, weather: Weather): void {
  if (weather === "fog") return;
  const rng = new Rng(5);
  const n = Math.round((w * h) / 7000);
  c.save();
  if (weather === "rain") {
    c.beginPath();
    for (let i = 0; i < n; i++) {
      const x = rng.next() * w * 1.1;
      const y = rng.next() * h;
      const length = 14 + rng.next() * 42;
      c.moveTo(x, y);
      c.lineTo(x - length * 0.25, y + length);
    }
    c.strokeStyle = rgba(th.primaryHot, 0.1);
    c.lineWidth = 1.5;
    c.stroke();
  } else {
    const snow = weather === "snow";
    c.fillStyle = snow ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.28)";
    for (let i = 0; i < n; i++) {
      c.globalAlpha = 0.25 + rng.next() * 0.75;
      disc(c, rng.next() * w, rng.next() * h, snow ? 1 + rng.next() * 2.4 : 0.6 + rng.next());
      c.fill();
    }
  }
  c.restore();
}

/** Two rows of hazy towers that are not on the course: they make it a city. */
function drawSkyline(c: Ctx, ring: Ring, th: Theme, seed: number): void {
  for (const row of [
    { height: 1180, width: 300, haze: 0.2, windows: false },
    { height: 760, width: 190, haze: 0.1, windows: true },
  ]) {
    const rng = new Rng(seed + row.height);
    const far = mix(th.skyBottom, th.haze, row.haze);
    const fade = c.createRadialGradient(ring.cx, ring.cy, ring.inner, ring.cx, ring.cy, ring.outer * 1.06);
    fade.addColorStop(0, rgba(mix(far, th.haze, 0.25), 0.95));
    fade.addColorStop(0.45, rgba(far, 0.75));
    fade.addColorStop(1, rgba(far, 0.12));
    for (let x = ring.x0; x < ring.x1; ) {
      const right = Math.min(ring.x1, x + row.width * (0.6 + rng.next() * 1.1));
      const top = STREET_Y - row.height * (0.35 + rng.next() * rng.next() * 0.75);
      box(c, ring, x, top, right, STREET_Y);
      c.fillStyle = fade;
      c.fill();
      if (row.windows) {
        for (let wy = top + 50; wy < STREET_Y - 60; wy += 76) {
          for (let wx = x + 28; wx < right - 36; wx += 58) {
            if (!rng.chance(0.2)) continue;
            box(c, ring, wx, wy, wx + 24, wy + 28);
            c.fillStyle = rgba(rng.pick(th.windows), 0.12 + rng.next() * 0.16);
            c.fill();
          }
        }
      }
      x = right + (rng.chance(0.4) ? rng.next() * 160 : 0);
    }
  }
}

/** The solids of the level: bodies on the picture, neon edges on the light. */
function drawCity(c: Ctx, light: Ctx, ring: Ring, level: Level, th: Theme): void {
  const roof = mix(th.building, th.edge, 0.42);
  const foot = mix(th.building, "#000000", 0.35);
  for (const s of level.solids) {
    const x0 = Math.max(s.x, ring.x0);
    const x1 = Math.min(s.x + s.w, ring.x1);
    const bottom = Math.min(s.y + s.h, STREET_Y);
    if (x1 <= x0 || bottom <= s.y) continue;
    if (s.kind === "building" || s.kind === "tower") {
      const body = c.createLinearGradient(...ring.at((x0 + x1) / 2, s.y), ...ring.at((x0 + x1) / 2, bottom));
      body.addColorStop(0, roof);
      body.addColorStop(1, foot);
      box(c, ring, x0, s.y, x1, bottom);
      c.fillStyle = body;
      c.fill();
      const rng = new Rng(s.style);
      for (let wx = x0 + 26; wx < x1 - 40; wx += 46) {
        for (let wy = s.y + 44; wy < bottom - 30; wy += 58) {
          if (!rng.chance(0.34)) continue;
          c.fillStyle = rgba(mix(rng.pick(th.windows), "#ffffff", 0.15), 0.35 + rng.next() * 0.6);
          box(c, ring, wx, wy, wx + 24, wy + 28);
          c.fill();
        }
      }
      light.beginPath();
      along(light, ring, x0, x1, s.y);
      light.strokeStyle = rgba(th.primary, 0.8);
      light.lineWidth = Math.max(1.6, 9 * ring.scale);
      light.stroke();
    } else {
      const color = s.kind === "crane" ? th.accent : s.kind === "bridge" ? th.primary : th.secondary;
      box(c, ring, x0, s.y, x1, bottom);
      c.fillStyle = rgba(mix(th.building, color, 0.35), 0.95);
      c.fill();
      box(light, ring, x0, s.y, x1, bottom);
      light.strokeStyle = rgba(color, 0.7);
      light.lineWidth = Math.max(1.3, 7 * ring.scale);
      light.stroke();
    }
  }
}

/** Every few ticks a faint line from the player to the hook: a swing becomes a fan. */
function drawRopes(light: Ctx, ring: Ring, run: RunTrace, th: Theme, unit: number): void {
  light.beginPath();
  for (let i = 0; i < run.x.length; i += 4) {
    if (Number.isNaN(run.hookX[i])) continue;
    light.moveTo(...ring.at(run.x[i], run.y[i]));
    light.lineTo(...ring.at(run.hookX[i], run.hookY[i]));
  }
  light.strokeStyle = rgba(th.primaryHot, 0.13);
  light.lineWidth = 1.1 * unit;
  light.stroke();
}

function drawRings(light: Ctx, ring: Ring, level: Level, run: RunTrace, th: Theme, unit: number): void {
  const size = Math.max(7 * unit, 58 * ring.scale);
  level.rings.forEach((r, i) => {
    const used = run.rings[i] === 1;
    disc(light, ...ring.at(r.x, r.y), size * (used ? 1.15 : 0.8));
    light.strokeStyle = rgba(th.accent, used ? 1 : 0.35);
    light.lineWidth = used ? Math.max(2.5, size * 0.36) : 1.4;
    light.stroke();
  });
}

function drawGates(light: Ctx, ring: Ring, level: Level, th: Theme, unit: number): void {
  const width = 2.4 * unit;
  light.save();
  for (const { x, finish } of [...level.checkpoints.map((c) => ({ x: c.x, finish: false })), { x: level.finishX, finish: true }]) {
    light.beginPath();
    light.moveTo(...ring.at(x, STREET_Y - 880));
    light.lineTo(...ring.at(x, STREET_Y + 20));
    light.strokeStyle = finish ? "rgba(255,255,255,0.95)" : rgba(th.accent, 0.6);
    light.lineWidth = finish ? width * 1.6 : width;
    light.setLineDash(finish ? [] : [width * 4, width * 3]);
    light.stroke();
  }
  light.restore();
}

const SPEED_STEPS = 14;

/**
 * The line of the run, brighter and wider where it was fast. Fast and slow are measured against this very run: on a
 * common scale a good run would be white from end to end.
 */
function drawRun(light: Ctx, ring: Ring, run: RunTrace, th: Theme, unit: number): void {
  const moving = run.speed.filter((v) => v > 1).sort();
  const quantile = (q: number): number => moving[Math.floor(q * (moving.length - 1))] ?? 0;
  const slow = quantile(0.08);
  const range = Math.max(200, quantile(0.96) - slow);
  // The mean of the last tenth of a second, or the colour would flicker.
  const window = 12;
  const level = new Uint8Array(run.speed.length);
  let sum = 0;
  for (let i = 0; i < run.speed.length; i++) {
    sum += run.speed[i] - (i >= window ? run.speed[i - window] : 0);
    const share = (sum / Math.min(i + 1, window) - slow) / range;
    level[i] = Math.max(0, Math.min(SPEED_STEPS - 1, Math.floor(share * SPEED_STEPS)));
  }
  light.save();
  light.lineCap = light.lineJoin = "round";
  for (let i = 1; i < run.x.length; ) {
    if (run.cut[i]) {
      i++;
      continue;
    }
    const step = level[i];
    light.beginPath();
    light.moveTo(...ring.at(run.x[i - 1], run.y[i - 1]));
    for (; i < run.x.length && !run.cut[i] && level[i] === step; i++) light.lineTo(...ring.at(run.x[i], run.y[i]));
    const t = step / (SPEED_STEPS - 1);
    light.strokeStyle = t < 0.5 ? mix(mix(th.secondary, "#000000", 0.12), th.primary, t * 2) : mix(th.primary, "#ffffff", (t - 0.5) * 1.84);
    light.lineWidth = (3 + 4.5 * t) * unit;
    light.stroke();
  }
  light.restore();
}

/** A cross where the run fell. Drawn over the light, which would wash it out. */
function drawFalls(c: Ctx, ring: Ring, run: RunTrace, unit: number): void {
  const r = 13 * unit;
  c.save();
  c.lineCap = "round";
  for (const fall of run.falls) {
    const [x, y] = ring.at(fall.x, Math.min(fall.y, STREET_Y));
    c.beginPath();
    c.moveTo(x - r, y - r);
    c.lineTo(x + r, y + r);
    c.moveTo(x + r, y - r);
    c.lineTo(x - r, y + r);
    c.strokeStyle = "#12040a";
    c.lineWidth = r * 1.1;
    c.stroke();
    c.strokeStyle = "#ff2448";
    c.lineWidth = r * 0.55;
    c.stroke();
  }
  c.restore();
}

/** Inside the street, one arc per section in the colour of its medal. */
function drawSections(c: Ctx, ring: Ring, level: Level, sections: readonly (Medal | null)[], th: Theme, unit: number): void {
  const ends = [level.start.x, ...level.checkpoints.map((q) => q.x), level.finishX];
  const inside = STREET_Y + (22 * unit) / ring.rise;
  c.save();
  c.lineCap = "round";
  c.lineWidth = 9 * unit;
  sections.forEach((medal, i) => {
    const color = medal ? MEDAL_COLOR[medal] : mix(mix(th.skyTop, th.primary, 0.3), "#8a86a0", 0.25);
    c.beginPath();
    along(c, ring, ends[i] + 150, ends[i + 1] - 150, inside);
    c.shadowColor = color;
    c.shadowBlur = medal ? 16 * unit : 0;
    c.strokeStyle = color;
    c.stroke();
  });
  c.restore();
}

/** Adds the light with a glow: halved again and again, then added back up. (`ctx.filter` is missing in Safari.) */
function addLight(c: Ctx, light: Ctx): void {
  const steps: Ctx[] = [];
  let from = light.canvas;
  for (let i = 0; i < 4; i++) {
    const half = canvas(from.width / 2, from.height / 2);
    half.imageSmoothingQuality = "high";
    half.drawImage(from, 0, 0, half.canvas.width, half.canvas.height);
    steps.push(half);
    from = half.canvas;
  }
  for (let i = steps.length - 1; i > 0; i--) {
    const to = steps[i - 1];
    to.globalCompositeOperation = "lighter";
    to.globalAlpha = 0.85;
    to.drawImage(steps[i].canvas, 0, 0, to.canvas.width, to.canvas.height);
  }
  c.save();
  c.globalCompositeOperation = "lighter";
  c.imageSmoothingQuality = "high";
  c.globalAlpha = 0.8;
  c.drawImage(steps[0].canvas, 0, 0, light.canvas.width, light.canvas.height);
  c.globalAlpha = 1;
  c.drawImage(light.canvas, 0, 0);
  c.restore();
  release(...steps);
}

interface RingScene {
  level: Level;
  run: RunTrace;
  sections: readonly (Medal | null)[];
  theme: Theme;
}

/** `unit` scales line widths to the size of the picture. The disc inside the street stays free for text. */
export function drawRing(c: Ctx, scene: RingScene, cx: number, cy: number, inner: number, outer: number, unit: number): void {
  const { level, run, sections, theme: th } = scene;
  const ring = ringOf(level, cx, cy, inner, outer);
  drawSkyline(c, ring, th, level.seed);
  const ground = c.createRadialGradient(cx, cy, inner * 0.2, cx, cy, inner);
  ground.addColorStop(0, mix(th.skyTop, "#000000", 0.3));
  ground.addColorStop(0.8, mix(th.skyTop, "#000000", 0.45));
  ground.addColorStop(1, mix(th.skyTop, th.haze, 0.22));
  disc(c, cx, cy, inner + 1);
  c.fillStyle = ground;
  c.fill();
  const light = canvas(c.canvas.width, c.canvas.height);
  drawCity(c, light, ring, level, th);
  disc(light, cx, cy, inner);
  light.strokeStyle = rgba(th.haze, 0.6);
  light.lineWidth = 2.5 * unit;
  light.stroke();
  drawRopes(light, ring, run, th, unit);
  drawRings(light, ring, level, run, th, unit);
  drawGates(light, ring, level, th, unit);
  drawRun(light, ring, run, th, unit);
  addLight(c, light);
  release(light);
  drawFalls(c, ring, run, unit);
  drawSections(c, ring, level, sections, th, unit);
}
