import { describe, expect, it } from "vitest";
import {
  FIRST_DAY,
  SUBMIT_GRACE_MS,
  addDays,
  dayKeyAt,
  dayNumber,
  dayStartMs,
  isSubmittableDay,
  isValidDayKey,
  msUntilReset,
  todayKey,
} from "@/game/day";
import { Rng } from "@/game/rng";

const DAY_MS = 86_400_000;
const at = (iso: string): number => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`bad timestamp ${iso}`);
  return ms;
};

describe("KST day keys", () => {
  it("rolls over at 15:00 UTC (00:00 KST)", () => {
    expect(dayKeyAt(at("2026-12-18T14:59:59.999Z"))).toBe("2026-12-18");
    expect(dayKeyAt(at("2026-12-18T15:00:00.000Z"))).toBe("2026-12-19");
    expect(todayKey(at("2026-12-18T14:59:59.999Z"))).toBe("2026-12-18");
    expect(todayKey(at("2026-12-18T15:00:00Z"))).toBe("2026-12-19");
  });

  it("handles year and leap-day boundaries", () => {
    expect(dayKeyAt(at("2026-12-31T14:59:59.999Z"))).toBe("2026-12-31");
    expect(dayKeyAt(at("2026-12-31T15:00:00Z"))).toBe("2027-01-01");
    expect(dayKeyAt(at("2028-02-28T15:00:00Z"))).toBe("2028-02-29");
    expect(dayKeyAt(at("2028-02-29T15:00:00Z"))).toBe("2028-03-01");
    // Midnight UTC is already 09:00 KST of the same date.
    expect(dayKeyAt(at("2027-01-01T00:00:00Z"))).toBe("2027-01-01");
  });

  it("dayStartMs is the exact KST midnight and inverts dayKeyAt", () => {
    expect(dayStartMs("2026-12-19")).toBe(at("2026-12-18T15:00:00Z"));
    expect(dayStartMs("2027-01-01")).toBe(at("2026-12-31T15:00:00Z"));
    for (let i = -40; i < 400; i += 7) {
      const day = addDays(FIRST_DAY, i);
      expect(dayKeyAt(dayStartMs(day))).toBe(day);
      expect(dayKeyAt(dayStartMs(day) - 1)).toBe(addDays(day, -1));
      expect(dayKeyAt(dayStartMs(day) + DAY_MS - 1)).toBe(day);
    }
    expect(() => dayStartMs("2026-12-1")).toThrow();
    expect(() => dayStartMs("tomorrow")).toThrow();
  });
});

describe("isValidDayKey", () => {
  it.each([
    ["2026-12-19", true],
    ["2028-02-29", true],
    ["2000-02-29", true], // divisible by 400
    ["2000-01-01", true],
    ["2999-12-31", true],
    ["2027-02-29", false],
    ["2100-02-29", false], // divisible by 100, not 400
    ["2026-04-31", false],
    ["2026-13-01", false],
    ["2026-00-10", false],
    ["2026-12-00", false],
    ["2026-12-32", false],
    ["1999-12-31", false],
    ["3000-01-01", false],
    ["2026-1-01", false],
    ["26-12-19", false],
    ["2026/12/19", false],
    ["20261219", false],
    [" 2026-12-19", false],
    ["2026-12-19 ", false],
    ["2026-12-19\n", false],
    ["2026-12-19T00:00", false],
    ["+2026-12-19", false],
    ["２０２６-12-19", false], // full-width digits
    ["", false],
  ])("%j -> %s", (day, valid) => {
    expect(isValidDayKey(day)).toBe(valid);
  });
});

describe("addDays", () => {
  it.each([
    ["2026-12-31", 1, "2027-01-01"],
    ["2027-01-01", -1, "2026-12-31"],
    ["2027-01-31", 1, "2027-02-01"],
    ["2027-02-28", 1, "2027-03-01"],
    ["2028-02-28", 1, "2028-02-29"],
    ["2028-02-29", 1, "2028-03-01"],
    ["2028-03-01", -1, "2028-02-29"],
    ["2026-12-19", 0, "2026-12-19"],
    ["2026-12-19", 365, "2027-12-19"],
    ["2026-12-19", 366 + 365, "2028-12-19"],
    ["2026-12-19", -365, "2025-12-19"],
  ])("%s %+d -> %s", (day, delta, expected) => {
    expect(addDays(day, delta)).toBe(expected);
  });

  it("round-trips and always yields valid keys", () => {
    for (let n = -800; n <= 800; n += 13) {
      const d = addDays(FIRST_DAY, n);
      expect(isValidDayKey(d)).toBe(true);
      expect(addDays(d, -n)).toBe(FIRST_DAY);
    }
  });
});

describe("dayNumber", () => {
  it("counts courses from launch", () => {
    expect(dayNumber(FIRST_DAY)).toBe(1);
    expect(dayNumber(addDays(FIRST_DAY, 1))).toBe(2);
    expect(dayNumber("2027-01-01")).toBe(14);
    expect(dayNumber(addDays(FIRST_DAY, 1000))).toBe(1001);
    expect(dayNumber(addDays(FIRST_DAY, -1))).toBe(0);
  });
});

describe("msUntilReset", () => {
  it("is a full day exactly at the reset and 1 ms just before it", () => {
    expect(msUntilReset(at("2026-12-18T15:00:00Z"))).toBe(DAY_MS);
    expect(msUntilReset(at("2026-12-18T14:59:59.999Z"))).toBe(1);
    expect(msUntilReset(at("2026-12-19T03:00:00Z"))).toBe(12 * 3_600_000);
  });

  it("always points at the next KST midnight", () => {
    const rng = new Rng(2026);
    const base = at("2026-01-01T00:00:00Z");
    for (let i = 0; i < 2000; i++) {
      const now = base + Math.floor(rng.next() * 3 * 365 * DAY_MS);
      const ms = msUntilReset(now);
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThanOrEqual(DAY_MS);
      expect(dayKeyAt(now + ms)).toBe(addDays(todayKey(now), 1));
      expect(dayKeyAt(now + ms - 1)).toBe(todayKey(now));
    }
  });
});

describe("isSubmittableDay", () => {
  const reset = at("2026-12-19T15:00:00Z"); // 2026-12-20 00:00 KST

  it("accepts today's course at any time of the day", () => {
    expect(isSubmittableDay("2026-12-20", reset)).toBe(true);
    expect(isSubmittableDay("2026-12-20", reset + DAY_MS - 1)).toBe(true);
    expect(isSubmittableDay("2026-12-19", reset - 1)).toBe(true);
  });

  it("keeps yesterday open for exactly the 15 minute grace window", () => {
    expect(SUBMIT_GRACE_MS).toBe(15 * 60 * 1000);
    expect(isSubmittableDay("2026-12-19", reset)).toBe(true);
    expect(isSubmittableDay("2026-12-19", reset + 14 * 60_000)).toBe(true);
    expect(isSubmittableDay("2026-12-19", reset + SUBMIT_GRACE_MS)).toBe(true);
    expect(isSubmittableDay("2026-12-19", reset + SUBMIT_GRACE_MS + 1)).toBe(false);
    expect(isSubmittableDay("2026-12-19", reset + 3_600_000)).toBe(false);
  });

  it("rejects older, future and malformed days", () => {
    expect(isSubmittableDay("2026-12-18", reset)).toBe(false);
    expect(isSubmittableDay("2026-12-21", reset)).toBe(false);
    expect(isSubmittableDay("2026-12-21", reset + DAY_MS - 1)).toBe(false);
    expect(isSubmittableDay("2026-12-20 ", reset)).toBe(false);
    expect(isSubmittableDay("2026-02-30", reset)).toBe(false);
  });

  it("works across a year boundary", () => {
    const newYear = at("2026-12-31T15:00:00Z");
    expect(isSubmittableDay("2027-01-01", newYear)).toBe(true);
    expect(isSubmittableDay("2026-12-31", newYear + SUBMIT_GRACE_MS)).toBe(true);
    expect(isSubmittableDay("2026-12-31", newYear + SUBMIT_GRACE_MS + 1)).toBe(false);
  });
});
