import { beforeAll, describe, expect, it } from "vitest";
import { planBot } from "@/game/bot";
import { AIM_CLAMP, MAX_EVENTS, MAX_RUN_TICKS, TICK_RATE } from "@/game/constants";
import { getLevel } from "@/game/generator";
import {
  InputFeeder,
  MAX_INPUT_STRING,
  decodeInputs,
  encodeInputs,
  formatDelta,
  formatTime,
  simulateRun,
} from "@/game/replay";
import { Rng } from "@/game/rng";
import { INPUT_PRESS, INPUT_PRESS_AUTO, INPUT_RELEASE, INPUT_RESPAWN, type InputEvent, createSim, step } from "@/game/sim";
import { ev, snapshot } from "./helpers";

function randomEvents(rng: Rng): InputEvent[] {
  const n = rng.int(0, 400);
  const out: InputEvent[] = [];
  let tick = rng.int(0, 200);
  for (let i = 0; i < n; i++) {
    tick += rng.chance(0.2) ? 0 : rng.int(1, 40);
    if (tick >= MAX_RUN_TICKS) break;
    const code = rng.pick([INPUT_RELEASE, INPUT_PRESS, INPUT_PRESS_AUTO, INPUT_RESPAWN] as const);
    out.push(code === INPUT_PRESS ? ev(tick, code, rng.int(-AIM_CLAMP, AIM_CLAMP), rng.int(-AIM_CLAMP, AIM_CLAMP)) : ev(tick, code));
  }
  return out;
}

describe("input wire format", () => {
  it("encodes relative ticks with aim offsets only on manual presses", () => {
    const events = [ev(5, INPUT_PRESS_AUTO), ev(5, INPUT_RELEASE), ev(12, INPUT_PRESS, -30, -400), ev(400, INPUT_RESPAWN)];
    expect(encodeInputs(events)).toBe("5,2,0,0,7,1,-30,-400,388,3");
    expect(decodeInputs("5,2,0,0,7,1,-30,-400,388,3")).toEqual(events);
  });

  it("round-trips the empty run", () => {
    expect(encodeInputs([])).toBe("");
    expect(decodeInputs("")).toEqual([]);
  });

  it("round-trips 300 fuzzed event lists", () => {
    const rng = new Rng(0xc0ffee);
    for (let i = 0; i < 300; i++) {
      const events = randomEvents(rng);
      const wire = encodeInputs(events);
      expect(wire).toMatch(/^(-?\d+(,-?\d+)*)?$/);
      expect(decodeInputs(wire)).toEqual(events);
    }
  });

  it("accepts the documented limits exactly", () => {
    expect(decodeInputs(`0,1,${AIM_CLAMP},${-AIM_CLAMP}`)).toEqual([ev(0, INPUT_PRESS, AIM_CLAMP, -AIM_CLAMP)]);
    expect(decodeInputs(`${MAX_RUN_TICKS - 1},2`)).toEqual([ev(MAX_RUN_TICKS - 1, INPUT_PRESS_AUTO)]);
    const maxEvents = Array.from({ length: MAX_EVENTS }, () => "1,2").join(",");
    expect(decodeInputs(maxEvents)).toHaveLength(MAX_EVENTS);
  });

  it("MAX_INPUT_STRING never rejects a legitimate run", () => {
    // Longest canonical encoding: MAX_EVENTS manual presses with maximal aim offsets.
    const events = Array.from({ length: MAX_EVENTS }, (_, i) => ev(3 * i + 3, INPUT_PRESS, -AIM_CLAMP, -AIM_CLAMP));
    const wire = encodeInputs(events);
    expect(wire.length).toBeLessThan(MAX_INPUT_STRING);
    expect(decodeInputs(wire)).toEqual(events);
  });

  // A run has exactly one wire encoding, so ghosts can't be padded with zeros.
  it("rejects non-canonical integers (leading zeros, -0)", () => {
    for (const wire of ["00,2", "0,02", "-0,2", "0,1,-0,5", "0,1,007,5", `${"0".repeat(1000)}1,2`]) {
      expect(decodeInputs(wire), wire).toBeNull();
    }
  });

  describe("decodeInputs rejects malformed input", () => {
    it.each([
      ["empty piece in the middle", "1,,2"],
      ["leading comma", ",1,2"],
      ["trailing comma", "1,2,"],
      ["lone comma", ","],
      ["float dt", "1.5,2"],
      ["float code", "1,2.0"],
      ["exponent", "1e3,2"],
      ["hex", "0x10,2"],
      ["negative first dt", "-1,2"],
      ["negative later dt", "5,2,-1,0"],
      ["unknown code 4", "0,4"],
      ["unknown code 9", "3,9"],
      ["negative code", "0,-1"],
      ["dt without code", "5"],
      ["dangling dt after an event", "0,2,5"],
      ["truncated manual press (no aim)", "0,1"],
      ["truncated manual press (dx only)", "0,1,5"],
      ["aim dx beyond clamp", `0,1,${AIM_CLAMP + 1},0`],
      ["aim dy beyond clamp", `0,1,0,${-(AIM_CLAMP + 1)}`],
      ["first tick at the run cap", `${MAX_RUN_TICKS},2`],
      ["cumulative tick reaching the cap", `${MAX_RUN_TICKS - 1},2,1,0`],
      ["unsafe integer", "99999999999999999999,2"],
      ["leading plus on dt", "+1,2"],
      ["leading plus on aim", "0,1,+5,5"],
      ["leading space", " 1,2"],
      ["space after comma", "1, 2"],
      ["trailing space", "1,2 "],
      ["trailing newline", "1,2\n"],
      ["tab", "1,\t2"],
      ["letters", "a,b"],
      ["unicode digits", "１,2"],
    ])("%s: %j", (_label, wire) => {
      expect(decodeInputs(wire)).toBeNull();
    });

    it("more than MAX_EVENTS events", () => {
      const tooMany = Array.from({ length: MAX_EVENTS + 1 }, () => "0,2").join(",");
      expect(decodeInputs(tooMany)).toBeNull();
    });

    it("an oversized string, even if it is otherwise well-formed", () => {
      const padded = `${"0".repeat(MAX_INPUT_STRING - 1)},2`;
      expect(padded.length).toBe(MAX_INPUT_STRING + 1);
      expect(decodeInputs(padded)).toBeNull();
    });

    it("non-string payloads", () => {
      for (const v of [null, undefined, 42, ["0", "2"], { length: 3 }]) {
        expect(decodeInputs(v as unknown as string)).toBeNull();
      }
    });
  });

  it("never throws on fuzzed garbage and only returns valid, canonicalizable events", () => {
    const rng = new Rng(7);
    const alphabet = "0123456789,,,,---1+ .e";
    let accepted = 0;
    for (let i = 0; i < 5000; i++) {
      let s = "";
      const len = rng.int(0, 40);
      for (let k = 0; k < len; k++) s += alphabet[rng.int(0, alphabet.length - 1)];
      const out = decodeInputs(s);
      if (!out) continue;
      accepted++;
      let prev = 0;
      for (const e of out) {
        expect([INPUT_RELEASE, INPUT_PRESS, INPUT_PRESS_AUTO, INPUT_RESPAWN]).toContain(e.code);
        expect(Number.isSafeInteger(e.tick) && e.tick >= prev && e.tick < MAX_RUN_TICKS).toBe(true);
        expect(Math.abs(e.dx) <= AIM_CLAMP && Math.abs(e.dy) <= AIM_CLAMP).toBe(true);
        prev = e.tick;
      }
      // "-0" decodes to -0, which re-encodes as "0": compare numerically.
      const numeric = out.map((e) => ({ tick: e.tick + 0, code: e.code + 0, dx: e.dx + 0, dy: e.dy + 0 }));
      expect(decodeInputs(encodeInputs(out))).toEqual(numeric);
    }
    expect(accepted).toBeGreaterThan(0);
  });
});

describe("InputFeeder", () => {
  it("groups same-tick events in recorded order and skips idle ticks", () => {
    const events = [ev(0, INPUT_PRESS_AUTO), ev(3, INPUT_RELEASE), ev(3, INPUT_PRESS, 10, -10), ev(9, INPUT_RESPAWN)];
    const f = new InputFeeder(events);
    expect(f.at(0)).toEqual([events[0]]);
    expect(f.at(1)).toBeNull();
    expect(f.at(2)).toBeNull();
    expect(f.at(3)).toEqual([events[1], events[2]]);
    expect(f.done).toBe(false);
    // Jumping past tick 9 drops its events instead of replaying them late.
    expect(f.at(10)).toBeNull();
    expect(f.done).toBe(true);
  });
});

describe("simulateRun", () => {
  const day = "2026-12-21";
  let events: InputEvent[];

  beforeAll(() => {
    const bot = planBot(getLevel(day));
    expect(bot.finished).toBe(true);
    events = bot.events;
  });

  it("equals manual stepping tick by tick", () => {
    const level = getLevel(day);
    const { result, trajectory, state } = simulateRun(level, events, { trajectory: true });
    expect(trajectory).not.toBeNull();

    const s = createSim(level, false);
    let idx = 0;
    while (!s.finished && !s.timedOut) {
      const batch: InputEvent[] = [];
      while (idx < events.length && events[idx].tick === s.tick) batch.push(events[idx++]);
      step(level, s, batch.length ? batch : null);
      const i = s.tick * 4;
      expect(trajectory!.data[i]).toBe(Math.fround(s.x));
      expect(trajectory!.data[i + 1]).toBe(Math.fround(s.y));
      if (s.hooked) {
        expect(trajectory!.data[i + 2]).toBe(Math.fround(s.hookX));
        expect(trajectory!.data[i + 3]).toBe(Math.fround(s.hookY));
      } else {
        expect(trajectory!.data[i + 2]).toBeNaN();
      }
    }
    expect(snapshot(state)).toEqual(snapshot(s));
    expect(result).toEqual({
      finished: true,
      timedOut: false,
      ticks: s.tick,
      finishMs: s.finishMs,
      falls: s.falls,
      splits: s.splits,
      ringsUsed: Array.from(s.ringsUsed).reduce((a, b) => a + b, 0),
    });
  });

  it("returns ticks + 1 trajectory samples starting at the spawn point", () => {
    const level = getLevel(day);
    const { result, trajectory } = simulateRun(level, events, { trajectory: true });
    expect(trajectory!.ticks).toBe(result.ticks);
    expect(trajectory!.data.length).toBe((result.ticks + 1) * 4);
    expect(trajectory!.data[0]).toBe(Math.fround(level.start.x));
    expect(trajectory!.data[1]).toBe(Math.fround(level.start.y));
    expect(trajectory!.finished).toBe(true);
    expect(trajectory!.finishMs).toBe(result.finishMs);
    expect(trajectory!.splits).toEqual(result.splits);
  });

  it("is identical with and without trajectory recording", () => {
    const level = getLevel(day);
    const a = simulateRun(level, events, { trajectory: true });
    const b = simulateRun(level, events);
    expect(b.trajectory).toBeNull();
    expect(b.result).toEqual(a.result);
    expect(snapshot(b.state)).toEqual(snapshot(a.state));
  });

  it("grows the trajectory buffer past its initial capacity and honours maxTicks", () => {
    const level = getLevel(day);
    const { result, trajectory } = simulateRun(level, [], { trajectory: true, maxTicks: 5000 });
    expect(result).toMatchObject({ finished: false, timedOut: true, ticks: 5000, finishMs: 0 });
    expect(trajectory!.data.length).toBe(5001 * 4);
    expect(trajectory!.data[5000 * 4]).toBe(Math.fround(level.start.x));
  });

  it("caps maxTicks at MAX_RUN_TICKS and flags the timeout", () => {
    const { result, state } = simulateRun(getLevel(day), [], { maxTicks: MAX_RUN_TICKS * 10 });
    expect(result.ticks).toBe(MAX_RUN_TICKS);
    expect(result.timedOut).toBe(true);
    expect(state.timedOut).toBe(true);
  });

  it("ignores events scheduled after the finish", () => {
    const level = getLevel(day);
    const base = simulateRun(level, events).result;
    const extra = [...events, ev(base.ticks + 10, INPUT_RESPAWN), ev(base.ticks + 20, INPUT_PRESS_AUTO)];
    expect(simulateRun(level, extra).result).toEqual(base);
  });
});

describe("formatTime", () => {
  it.each([
    [0, "0.000"],
    [1, "0.001"],
    [45, "0.045"],
    [999, "0.999"],
    [1000, "1.000"],
    [12_345, "12.345"],
    [19_023.7, "19.023"],
    [59_999, "59.999"],
    [60_000, "1:00.000"],
    [61_005, "1:01.005"],
    [600_000, "10:00.000"],
    [MAX_RUN_TICKS * (1000 / TICK_RATE), "3:00.000"],
    [-5, "0.000"],
    [Number.NaN, "0.000"],
    [Number.POSITIVE_INFINITY, "0.000"],
  ])("%d ms -> %s", (ms, text) => {
    expect(formatTime(ms)).toBe(text);
  });
});

describe("formatDelta", () => {
  it.each([
    [0, "+0.000"],
    [1, "+0.001"],
    [1234, "+1.234"],
    [-456, "-0.456"],
    [-1, "-0.001"],
    [-12_050, "-12.050"],
    [65_432, "+65.432"],
    [1234.4, "+1.234"],
    [1234.6, "+1.235"],
  ])("%d ms -> %s", (ms, text) => {
    expect(formatDelta(ms)).toBe(text);
  });
});
