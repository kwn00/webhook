import { describe, expect, it } from "vitest";
import { COURSE_LENGTH, PLAYER_RADIUS, STREET_Y } from "@/game/constants";
import { addDays } from "@/game/day";
import { type CourseSection, INTRO_END, PALETTES, generateLevel, getLevel, seedForDay } from "@/game/generator";
import { type Level, type Solid, solidsInRange } from "@/game/level";
import { Rng, hashString } from "@/game/rng";
import { autoAimDirection, previewHook } from "@/game/sim";

const FROM = "2026-12-19";
const DAYS = Array.from({ length: 120 }, (_, i) => addDays(FROM, i));
/** Clearance the generator keeps between anchors/rings and any solid. */
const CLEARANCE = 40;
const SOLID_KINDS = ["building", "billboard", "bridge", "tower", "crane", "sign"];
const GROUNDED_KINDS = ["building", "tower"];

const isInt = (v: number) => Number.isInteger(v);

/** Signed box distance from a point to a solid (negative = inside), same metric as the generator. */
function boxGap(s: Solid, x: number, y: number): number {
  return Math.max(s.x - x, x - (s.x + s.w), s.y - y, y - (s.y + s.h));
}

/** Does the player's bounding box at (x, y) overlap the interior of a solid? */
function playerOverlaps(level: Level, x: number, y: number): Solid | undefined {
  const R = PLAYER_RADIUS;
  return level.solids.find((s) => x + R > s.x && x - R < s.x + s.w && y + R > s.y && y - R < s.y + s.h);
}

/** A grounded solid whose top is right under a player standing at (x, y). */
function roofUnder(level: Level, x: number, y: number): Solid | undefined {
  const feet = y + PLAYER_RADIUS;
  return level.solids.find((s) => GROUNDED_KINDS.includes(s.kind) && x >= s.x && x <= s.x + s.w && s.y - feet >= 0 && s.y - feet <= 2);
}

function sortedByX(list: { x: number }[]): boolean {
  return list.every((v, i) => i === 0 || list[i - 1].x <= v.x);
}

describe("generateLevel determinism", () => {
  it("the same day always yields a deep-equal level", () => {
    for (const day of ["2026-12-19", "2027-02-14", "2028-02-29"]) {
      const a = generateLevel(day);
      const b = generateLevel(day);
      expect(b).toEqual(a);
      expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    }
  });

  it("getLevel memoizes and matches generateLevel", () => {
    const day = "2027-01-01";
    expect(getLevel(day)).toBe(getLevel(day));
    expect(getLevel(day)).toEqual(generateLevel(day));
  });

  it("seeds from the day key", () => {
    expect(seedForDay(FROM)).toBe(hashString(`webhook:${FROM}`));
    expect(generateLevel(FROM).seed).toBe(seedForDay(FROM));
    expect(generateLevel(FROM).day).toBe(FROM);
  });

  it("different days produce different courses", () => {
    const seeds = new Set<number>();
    const layouts = new Set<string>();
    const looks = new Set<string>();
    for (const day of DAYS) {
      const lv = getLevel(day);
      seeds.add(lv.seed);
      layouts.add(JSON.stringify([lv.solids, lv.anchors, lv.rings]));
      looks.add(`${lv.palette.id}/${lv.weather}`);
    }
    expect(seeds.size).toBe(DAYS.length);
    expect(layouts.size).toBe(DAYS.length);
    // Look variety: 6 palettes x 4 weathers; 120 days should cover most combos.
    expect(looks.size).toBeGreaterThan(15);
  });
});

describe("daily look", () => {
  // From before the launch day, so the first real days have a day before them.
  const looks = Array.from({ length: 200 }, (_, i) => {
    const lv = generateLevel(addDays(FROM, i - 40));
    return { palette: lv.palette.id, weather: lv.weather, name: lv.name.split(" ")[0] };
  });

  it("never repeats the palette or the first name of the day before, nor the weather of the two days before", () => {
    for (let i = 1; i < looks.length; i++) {
      expect(looks[i].palette, `day ${i}`).not.toBe(looks[i - 1].palette);
      expect(looks[i].name, `day ${i}`).not.toBe(looks[i - 1].name);
      if (i > 1) expect(new Set(looks.slice(i - 2, i + 1).map((l) => l.weather)).size, `day ${i}`).toBeGreaterThan(1);
    }
  });

  it("shows every palette in every six days and keeps the weather mix", () => {
    for (let i = 4; i + 6 <= looks.length; i += 6) expect(new Set(looks.slice(i, i + 6).map((l) => l.palette)).size).toBe(PALETTES.length);
    const share = (w: string) => looks.filter((l) => l.weather === w).length / looks.length;
    expect([share("clear"), share("rain"), share("fog"), share("snow")]).toEqual([0.35, 0.4, 0.15, 0.1]);
  });

  it("is defined at both ends of the calendar", () => {
    for (const day of ["2000-01-01", "2999-12-31"]) {
      const lv = generateLevel(day);
      expect(PALETTES).toContain(lv.palette);
      expect(lv.name).toMatch(/^[A-Z]+ [A-Z]+ \d{2}$/);
      expect(["clear", "rain", "fog", "snow"]).toContain(lv.weather);
    }
  });
});

describe("course rhythm", () => {
  const courses = DAYS.map((day) => {
    const sections: CourseSection[] = [];
    return { day, level: generateLevel(day, sections), sections };
  });
  const roofs = (level: Level) => level.solids.filter((s) => GROUNDED_KINDS.includes(s.kind)).sort((a, b) => a.x - b.x);

  it("never places the same pattern three times in a row, and ends on a crane, a tower or a speed lane", () => {
    for (const { day, sections } of courses) {
      const names = sections.map((s) => s.name);
      names.forEach((n, i) => expect(i > 1 && n === names[i - 1] && n === names[i - 2], `${day} ${n} #${i}`).toBe(false));
      expect(["crane", "tower", "speedlane"], day).toContain(names[names.length - 1]);
    }
  });

  it("shows most patterns every day", () => {
    const seen = courses.map(({ sections }) => new Set(sections.map((s) => s.name)).size);
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(5);
    expect(seen.filter((n) => n === 7).length / seen.length).toBeGreaterThan(0.75);
  });

  it("keeps speed lanes away from the opening and from standstills, with a low roof under the early ones", () => {
    let early = 0;
    for (const { day, level, sections } of courses) {
      sections.forEach((s, i) => {
        if (s.name !== "speedlane") return;
        expect(s.x0, day).toBeGreaterThanOrEqual(COURSE_LENGTH * 0.2);
        // The section before ends where this one starts: no checkpoint roof in between.
        expect(s.x0, `${day} speed lane #${i} follows a standstill`).toBe(sections[i - 1].x1);
        if (s.x0 >= COURSE_LENGTH * 0.4) return;
        early++;
        const inside = roofs(level).filter((b) => b.x > s.x0 + 100 && b.x + b.w < s.x1 - 300);
        expect(inside, `${day} rescue roof`).toHaveLength(1);
        expect(inside[0].y).toBeGreaterThanOrEqual(1270);
      });
    }
    expect(early).toBeGreaterThan(5);
  });

  it("leaves no stretch longer than 4500 without a boost ring", () => {
    for (const { day, level } of courses) {
      const xs = [level.start.x, ...level.rings.map((g) => g.x), level.finishX];
      for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1], `${day} from ${xs[i - 1]}`).toBeLessThanOrEqual(4500);
    }
  });

  it("gives auto-aim a hook ahead wherever a player can stand still on a roof, up to the gate", () => {
    let spots = 0;
    const dead: string[] = [];
    for (const { day, level } of courses) {
      for (const b of roofs(level)) {
        for (const x of [b.x + 30, b.x + b.w * 0.5, b.x + b.w - 160, b.x + b.w - 30]) {
          const y = b.y - PLAYER_RADIUS;
          if (x < Math.max(b.x + 30, level.start.x) || x >= level.finishX || playerOverlaps(level, x, y)) continue;
          spots++;
          const [ux, uy] = autoAimDirection(level, x, y);
          const hit = previewHook(level, x, y, ux, uy);
          if (!hit || hit.x <= x) dead.push(`${day} x=${x}`);
        }
      }
    }
    expect(spots).toBeGreaterThan(10_000);
    expect(dead).toEqual([]);
  });

  it("opens with the gentle tutorial stretch", () => {
    for (const { level, sections } of courses) {
      expect(sections[0].x0).toBeGreaterThanOrEqual(INTRO_END);
      expect(level.solids.filter((s) => s.x < INTRO_END && s.kind !== "building" && s.x + s.w < sections[0].x0)).toEqual([]);
    }
  });
});

describe.each(DAYS)("course invariants %s", (day) => {
  const lv = getLevel(day);

  it("has a well-formed header", () => {
    expect(lv.name).toMatch(/^[A-Z]+ [A-Z]+ \d{2}$/);
    expect(PALETTES).toContain(lv.palette);
    expect(["clear", "rain", "fog", "snow"]).toContain(lv.weather);
  });

  it("uses integer coordinates everywhere", () => {
    for (const s of lv.solids) {
      expect([s.x, s.y, s.w, s.h].every(isInt), `solid ${JSON.stringify(s)}`).toBe(true);
      expect(s.w).toBeGreaterThan(0);
      expect(s.h).toBeGreaterThan(0);
      expect(SOLID_KINDS).toContain(s.kind);
      expect(isInt(s.style) && s.style >= 0 && s.style <= 0xffff).toBe(true);
    }
    for (const p of [...lv.anchors, ...lv.rings]) expect(isInt(p.x) && isInt(p.y), JSON.stringify(p)).toBe(true);
    for (const c of lv.checkpoints) expect([c.x, c.spawnX, c.spawnY].every(isInt)).toBe(true);
    expect(isInt(lv.finishX) && isInt(lv.start.x) && isInt(lv.start.y)).toBe(true);
  });

  it("keeps solids, anchors and rings sorted by x", () => {
    expect(sortedByX(lv.solids)).toBe(true);
    expect(sortedByX(lv.anchors)).toBe(true);
    expect(sortedByX(lv.rings)).toBe(true);
  });

  it("keeps anchors and rings out of solids, with clearance", () => {
    for (const a of lv.anchors) {
      for (const s of lv.solids) {
        expect(boxGap(s, a.x, a.y), `anchor (${a.x},${a.y}) vs ${s.kind} (${s.x},${s.y},${s.w},${s.h})`).toBeGreaterThanOrEqual(CLEARANCE);
      }
    }
    for (const g of lv.rings) {
      for (const s of lv.solids) {
        expect(boxGap(s, g.x, g.y), `ring (${g.x},${g.y}) vs ${s.kind} (${s.x},${s.y},${s.w},${s.h})`).toBeGreaterThanOrEqual(CLEARANCE);
      }
    }
  });

  it("keeps hook targets and rings above the street", () => {
    for (const a of lv.anchors) expect(a.y).toBeLessThan(STREET_Y - 300);
    for (const g of lv.rings) expect(g.y).toBeLessThanOrEqual(STREET_Y - 160);
  });

  it("places 3 checkpoints in order before the finish, each on a roof", () => {
    expect(lv.checkpoints).toHaveLength(3);
    let prev = lv.start.x;
    for (const c of lv.checkpoints) {
      expect(c.x).toBeGreaterThan(prev);
      prev = c.x;
      expect(c.spawnX).toBeGreaterThan(c.x);
      expect(playerOverlaps(lv, c.spawnX, c.spawnY)).toBeUndefined();
      expect(roofUnder(lv, c.spawnX, c.spawnY), `checkpoint spawn (${c.spawnX},${c.spawnY})`).toBeDefined();
      // The gate itself stands on the checkpoint roof.
      expect(roofUnder(lv, c.x, c.spawnY)).toBeDefined();
    }
    expect(lv.finishX).toBeGreaterThan(lv.checkpoints[2].x);
    expect(lv.finishX).toBeGreaterThan(COURSE_LENGTH - 1000);
    expect(lv.finishX).toBeLessThan(COURSE_LENGTH + 2500);
  });

  it("starts the player on the start roof without overlapping anything", () => {
    expect(playerOverlaps(lv, lv.start.x, lv.start.y)).toBeUndefined();
    expect(roofUnder(lv, lv.start.x, lv.start.y)).toBeDefined();
  });

  it("has a finish deck under the gate", () => {
    const deck = lv.solids.find((s) => GROUNDED_KINDS.includes(s.kind) && s.x < lv.finishX && s.x + s.w > lv.finishX);
    expect(deck).toBeDefined();
    expect(deck!.y).toBeLessThan(STREET_Y);
  });

  it("builds a spatial index that matches a brute-force scan", () => {
    expect(lv.bucketSize).toBe(256);
    expect(lv.bucketMinX).toBe(Math.min(...lv.solids.map((s) => s.x)));
    // Each solid is listed exactly in the buckets its x-extent touches.
    const expected = lv.buckets.map(() => [] as number[]);
    lv.solids.forEach((s, i) => {
      const b0 = Math.floor((s.x - lv.bucketMinX) / lv.bucketSize);
      const b1 = Math.floor((s.x + s.w - lv.bucketMinX) / lv.bucketSize);
      for (let b = b0; b <= b1; b++) expected[b].push(i);
    });
    expect(lv.buckets).toEqual(expected);

    const rng = new Rng(hashString(day));
    const out: number[] = [];
    for (let q = 0; q < 200; q++) {
      const x0 = rng.range(-1500, lv.finishX + 2000);
      const x1 = x0 + rng.range(0, 900);
      const got = new Set(solidsInRange(lv, x0, x1, out));
      for (const i of got) expect(i >= 0 && i < lv.solids.length).toBe(true);
      lv.solids.forEach((s, i) => {
        if (s.x <= x1 && s.x + s.w >= x0) expect(got.has(i), `solid ${i} overlaps [${x0}, ${x1}]`).toBe(true);
      });
    }
  });
});
