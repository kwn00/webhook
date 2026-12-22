import { beforeAll, describe, expect, it } from "vitest";
import { planBot } from "@/game/bot";
import { SIM_VERSION } from "@/game/constants";
import { SUBMIT_GRACE_MS, addDays, dayStartMs, todayKey } from "@/game/day";
import { getLevel } from "@/game/generator";
import { MAX_INPUT_STRING, decodeInputs, encodeInputs } from "@/game/replay";
import { validateSubmission } from "@/server/validate";

const DAY_MS = 24 * 60 * 60 * 1000;

interface Body {
  day: string;
  version: number;
  playerId: string;
  token: string;
  name: string;
  inputs: string;
  timeMs: number;
}

let now: number;
let today: string;
let valid: Body;
let botFalls: number;

beforeAll(() => {
  now = Date.now();
  today = todayKey(now);
  const bot = planBot(getLevel(today));
  expect(bot.finished).toBe(true);
  botFalls = bot.falls;
  valid = {
    day: today,
    version: SIM_VERSION,
    playerId: "3f1c2b8e-9a47-4d2e-8b6a-0c5d7e9f1a2b",
    token: "ab".repeat(32),
    name: "  Neon\u200b  Runner ",
    inputs: encodeInputs(bot.events),
    timeMs: bot.finishMs,
  };
});

const withBody = (patch: Partial<Record<keyof Body, unknown>>) => ({ ...valid, ...patch });

describe("validateSubmission", () => {
  it("accepts a real planBot run for today's course", () => {
    const r = validateSubmission(valid, now);
    expect(r).toEqual({
      ok: true,
      run: { ...valid, name: "Neon Runner", falls: botFalls },
    });
  });

  it("normalizes the player id to lowercase", () => {
    const r = validateSubmission(withBody({ playerId: valid.playerId.toUpperCase() }), now);
    expect(r.ok && r.run.playerId).toBe(valid.playerId);
  });

  it("rejects a tampered time as mismatch", () => {
    expect(validateSubmission(withBody({ timeMs: valid.timeMs - 1 }), now)).toEqual({ ok: false, error: "mismatch" });
    expect(validateSubmission(withBody({ timeMs: valid.timeMs + 1 }), now)).toEqual({ ok: false, error: "mismatch" });
  });

  it("rejects runs that do not reach the finish", () => {
    const events = decodeInputs(valid.inputs)!;
    const half = encodeInputs(events.slice(0, Math.floor(events.length / 2)));
    expect(validateSubmission(withBody({ inputs: half }), now)).toEqual({ ok: false, error: "invalid_run" });
  });

  it("rejects a run replayed on a different day's course", () => {
    const yesterday = addDays(today, -1);
    const inGrace = dayStartMs(today) + 60_000;
    const r = validateSubmission(withBody({ day: yesterday }), inGrace);
    expect(r.ok).toBe(false);
    expect(["invalid_run", "mismatch"]).toContain(!r.ok && r.error);
  });

  it("rejects other simulation versions", () => {
    expect(validateSubmission(withBody({ version: SIM_VERSION + 1 }), now)).toEqual({ ok: false, error: "version" });
    expect(validateSubmission(withBody({ version: 0 }), now)).toEqual({ ok: false, error: "version" });
  });

  it("only accepts today plus a short grace window for yesterday", () => {
    expect(validateSubmission(withBody({ day: addDays(today, -2) }), now)).toEqual({ ok: false, error: "day_closed" });
    expect(validateSubmission(withBody({ day: addDays(today, 1) }), now)).toEqual({ ok: false, error: "day_closed" });

    const tomorrowStart = dayStartMs(today) + DAY_MS;
    expect(validateSubmission(valid, tomorrowStart + SUBMIT_GRACE_MS - 1000).ok).toBe(true);
    expect(validateSubmission(valid, tomorrowStart + SUBMIT_GRACE_MS + 1000)).toEqual({ ok: false, error: "day_closed" });
  });

  it("rejects malformed inputs", () => {
    for (const inputs of ["", "abc", "0,9", "0,1,5", "1,,2", "0,2,", "-1,2", "0,1,99999,0", "9".repeat(20) + ",2"]) {
      expect(validateSubmission(withBody({ inputs }), now), inputs).toEqual({ ok: false, error: "invalid_run" });
    }
    const huge = "0,2," + "1,0,".repeat(MAX_INPUT_STRING / 4) + "1,2";
    expect(validateSubmission(withBody({ inputs: huge }), now)).toEqual({ ok: false, error: "invalid_run" });
  });

  it("rejects bad names", () => {
    for (const name of ["", "a", "   ", "\u200b\u200b\u200b", "\u3164\u3164", "x\u0000", "n".repeat(65)]) {
      expect(validateSubmission(withBody({ name }), now), JSON.stringify(name)).toEqual({ ok: false, error: "invalid_request" });
    }
  });

  it("rejects insults and names that pose as the operator", () => {
    for (const name of ["시1발", "ㅂㅅ", "f.u.c.k", "관리자"]) {
      expect(validateSubmission(withBody({ name }), now), name).toEqual({ ok: false, error: "bad_name" });
    }
    // Which name it was does not matter once the run cannot count anyway.
    expect(validateSubmission(withBody({ name: "ㅂㅅ", day: addDays(today, -2) }), now)).toEqual({ ok: false, error: "day_closed" });
  });

  it("rejects a valid run padded with inputs that change nothing", () => {
    const events = decodeInputs(valid.inputs)!;
    // A second release right after a release does nothing.
    const at = events.findIndex((e) => e.code === 0);
    const padded = (n: number) =>
      encodeInputs([...events.slice(0, at + 1), ...Array.from({ length: n }, () => ({ ...events[at] })), ...events.slice(at + 1)]);
    expect(validateSubmission(withBody({ inputs: padded(50) }), now).ok).toBe(true);
    const allowed = 100 + (30 * valid.timeMs) / 1000;
    expect(validateSubmission(withBody({ inputs: padded(Math.ceil(allowed)) }), now)).toEqual({ ok: false, error: "invalid_run" });
  });

  it("accepts Korean names and truncates long ones to 16 characters", () => {
    const ko = validateSubmission(withBody({ name: "네온 질주자" }), now);
    expect(ko.ok && ko.run.name).toBe("네온 질주자");
    const long = validateSubmission(withBody({ name: "가".repeat(20) }), now);
    expect(long.ok && long.run.name).toBe("가".repeat(16));
  });

  it("rejects malformed bodies", () => {
    const cases: unknown[] = [
      null,
      "x",
      [],
      {},
      withBody({ day: "2026-13-01" }),
      withBody({ day: 20261219 }),
      withBody({ version: "1" }),
      withBody({ version: 1.5 }),
      withBody({ playerId: "not-a-uuid" }),
      withBody({ token: "short" }),
      withBody({ token: "AB".repeat(32) }),
      withBody({ timeMs: 0 }),
      withBody({ timeMs: -5 }),
      withBody({ timeMs: 12.5 }),
      withBody({ timeMs: 180_001 }),
      withBody({ inputs: 5 }),
    ];
    for (const body of cases) {
      expect(validateSubmission(body, now), JSON.stringify(body)?.slice(0, 80)).toEqual({ ok: false, error: "invalid_request" });
    }
  });
});
