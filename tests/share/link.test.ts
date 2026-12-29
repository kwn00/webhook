import { describe, expect, it } from "vitest";
import { AIM_CLAMP, MAX_EVENTS, MAX_RUN_TICKS, SIM_VERSION } from "@/game/constants";
import { addDays } from "@/game/day";
import { getLevel } from "@/game/generator";
import { computePaces } from "@/game/pace";
import { decodeInputs, encodeInputs, simulateRun } from "@/game/replay";
import { gridIndex } from "@/share/aim";
import { MAX_RECORD, type RunToShare, type SharedRun, decodeRecord, encodeRecord, packEvents, seal, tagOf } from "@/share/link";
import { REAL_RUNS, aimedRun } from "./runs";

const DAY = "2026-12-24";
/** An intact record of DAY, but of SIM_VERSION 4. */
const OTHER_VERSION =
  "RBAy3M3yCAAFhYlVpQDBYzIVyQa3AgSgUXlXf1AiElkSntNc1FuVmVkbyYZW4lVU31YhWtpIgmL8bawUpNudn8xV12YSNWSxXH9rN9ceE1mYyBViFUHtHcltzZC7SDHSn9LIhaIhWO5NKlPI58IVYfFd8USBcGIhmsmmV4W3BkZi9";
const run = (inputs: string, over: Partial<RunToShare> = {}): RunToShare => ({ inputs, name: "네온고양이", tag: 0x1234, lang: "ko", ...over });

function open(day: string, raw: string): SharedRun {
  const got = decodeRecord(day, raw);
  if (typeof got === "string") throw new Error(`${got}: ${raw.slice(0, 40)}`);
  return got;
}

describe("a record", () => {
  // Links in circulation: these strings must decode like this for as long as SIM_VERSION stays 3.
  it.each(REAL_RUNS.map((r) => [r.day, r] as const))("of a real run (%s) is what it always was", (day, r) => {
    expect(encodeRecord(day, run(r.inputs, { name: "플레이어" }))).toBe(r.record);
    expect(open(day, r.record)).toMatchObject({ record: r.record, inputs: r.inputs, timeMs: r.timeMs, name: "플레이어", tag: 0x1234, lang: "ko" });
  });

  it("carries medal runs, aimed runs, names and languages", () => {
    for (let i = 0; i < 6; i++) {
      const day = addDays("2026-12-20", i * 9);
      const logs = [...computePaces(getLevel(day)).map((p) => p.inputs), aimedRun(day), aimedRun(day, (x, y) => [x, y])];
      logs.forEach((inputs, k) => {
        const sent = run(inputs, { tag: 7919 * k, lang: k % 2 ? "en" : "ko", name: [null, "ab", "김수한무거북이와두루미삼천갑자", "🐈 네온", "a가"][k % 5] });
        const record = encodeRecord(day, sent)!;
        const got = open(day, record);
        expect(got).toMatchObject({ ...sent, record });
        expect(got.timeMs).toBe(simulateRun(getLevel(day), decodeInputs(inputs)!).result.finishMs);
      });
    }
  });

  it("is a quarter shorter when the aim is on the grid", () => {
    const grid = aimedRun(DAY);
    const events = decodeInputs(grid)!;
    expect(events.filter((e) => e.code === 1).length).toBeGreaterThan(20);
    expect(events.every((e) => e.code !== 1 || gridIndex(e.dx, e.dy) !== null)).toBe(true);
    const bits = (encodeRecord(DAY, run(grid, { name: null }))!.length * 6) / events.length;
    expect(bits).toBeLessThan(16);
  });

  it("leaves out what was pressed after the finish", () => {
    const { inputs, record } = REAL_RUNS[1];
    const ticks = simulateRun(getLevel(DAY), decodeInputs(inputs)!).result.ticks;
    const events = [...decodeInputs(inputs)!, { tick: ticks, code: 2 as const, dx: 0, dy: 0 }, { tick: ticks + 50, code: 0 as const, dx: 0, dy: 0 }];
    expect(encodeRecord(DAY, run(encodeInputs(events), { name: "플레이어" }))).toBe(record);
  });

  it("is refused for runs nobody could open", () => {
    expect(encodeRecord(DAY, run("0,2,30,0"))).toBeNull(); // does not finish
    expect(encodeRecord(DAY, run("0,2,oops"))).toBeNull();
    // Letting go and catching hold again within one tick, thousands of times: a real finish, but far too long.
    const drummed = REAL_RUNS[1].inputs.replace(/38,2,125,0$/, `38,2,${"0,0,0,2,".repeat(2900)}125,0`);
    expect(simulateRun(getLevel(DAY), decodeInputs(drummed)!).result.finished).toBe(true);
    expect(encodeRecord(DAY, run(drummed))).toBeNull();
  });

  it("shows no name that could not have been chosen in the game", () => {
    const { inputs } = REAL_RUNS[0];
    for (const name of [null, "", "a", "\u200b\u200b", "관리자"]) {
      expect(open("2026-12-23", encodeRecord("2026-12-23", run(inputs, { name }))!).name).toBeNull();
    }
    expect(open("2026-12-23", encodeRecord("2026-12-23", run(inputs, { name: "  네온   고양이 " }))!).name).toBe("네온 고양이");
  });
});

describe("on its way", () => {
  /** One of every length class (base64 packs three bytes into four characters), and one that ends in a sign. */
  const records = [REAL_RUNS[1].record, ...["ab", "abc", "abcd"].map((name) => encodeRecord(DAY, run(REAL_RUNS[1].inputs, { name }))!), signed()];

  function signed(): string {
    // Extra taps within one tick and an earlier last release move the last bits until they spell "-" or "_".
    for (let taps = 0; taps < 4; taps++) {
      for (let early = 0; early < 64; early++) {
        const inputs = REAL_RUNS[1].inputs.replace(/38,2,125,0$/, `38,2,${"0,0,0,2,".repeat(taps)}${125 - early},0`);
        for (const name of ["ab", "abc", "abcd"]) {
          const r = encodeRecord(DAY, run(inputs, { name }));
          if (r && /[-_]x$/.test(r)) return r;
        }
      }
    }
    throw new Error("no record ends in a sign");
  }

  it("a record may collect junk behind it", () => {
    for (const r of records) {
      for (const junk of ["에서", ")", ".", "\n다음 줄", "xyz", "?utm=1", "%EC", "…", "-", "_", "A".repeat(3000)]) {
        expect(open(DAY, r + junk).record).toBe(r);
      }
    }
  });

  it("is never read as another run when it is damaged", () => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let same = 0;
    const damaged = (orig: string, text: string) => {
      const got = decodeRecord(DAY, text);
      if (typeof got === "string") return;
      expect(got.record).toBe(orig);
      same++;
    };
    for (const r of records) {
      for (let n = 0; n < r.length; n++) {
        damaged(r, r.slice(0, n));
        damaged(r, r.slice(0, n) + r.slice(n + 1));
        if (n + 1 < r.length) damaged(r, r.slice(0, n) + r[n + 1] + r[n] + r.slice(n + 2));
        for (const c of alphabet) if (c !== r[n]) damaged(r, r.slice(0, n) + c + r.slice(n + 1));
      }
    }
    // Only bits that carry nothing (the end of the last character, the added x) can change unnoticed.
    expect(same).toBeLessThan(records.length * 150);
    for (const r of records) {
      expect(decodeRecord(addDays(DAY, 1), r)).toBe("broken");
      expect(decodeRecord(DAY, r.toLowerCase())).toBe("broken");
      expect(decodeRecord(DAY, "")).toBe("broken");
    }
  });

  it("an old link and one from another version say so", () => {
    expect(decodeRecord(DAY, "8f14e45f-ceea-467f-a83c-0123456789ab")).toBe("old");
    expect(decodeRecord(DAY, "8F14E45F-CEEA-467F-A83C-0123456789AB")).toBe("old");
    expect(SIM_VERSION, "make the record from another version again").not.toBe(4);
    expect(decodeRecord(DAY, OTHER_VERSION)).toBe("outdated");
  });
});

describe("a forged record", () => {
  const real = decodeInputs(REAL_RUNS[1].inputs)!;
  /** What `encodeRecord` would refuse to make. */
  const forge = (name: string | Uint8Array, events: Parameters<typeof packEvents>[0] = real, nameLength?: number) => {
    const bytes = typeof name === "string" ? new TextEncoder().encode(name) : name;
    return decodeRecord(DAY, seal(DAY, Uint8Array.from([nameLength ?? bytes.length, 0x12, 0x34, ...bytes, ...packEvents(events)])));
  };

  it("opens as long as it is a run", () => {
    expect(forge("플레이어")).toMatchObject({ record: REAL_RUNS[1].record, name: "플레이어" });
  });

  it("cannot show a name that is not allowed", () => {
    for (const name of ["관리자", "a", "\u202Eevil\u202C", " ", "네온\u0000"]) {
      const got = forge(name);
      if (typeof got === "string") throw new Error(got);
      expect([null, "evil", "네온"]).toContain(got.name);
    }
    expect(forge("관리자")).toMatchObject({ name: null });
    expect(forge("가".repeat(21))).toMatchObject({ name: "가".repeat(16) });
    expect(forge("가".repeat(22))).toBe("broken"); // more bytes than any name has
    expect(forge(Uint8Array.from([0xff, 0xfe, 0x41]))).toBe("broken");
    expect(forge("ab", real, 127)).toBe("broken"); // says that the name is longer than the record
  });

  it("has to finish", () => {
    expect(forge("ab", real.slice(0, 40))).toBe("broken");
    expect(forge("ab", [])).toBe("broken");
  });

  it("stays within the limits of a run", () => {
    const auto = { code: 2 as const, dx: 0, dy: 0 };
    const off = { code: 0 as const, dx: 0, dy: 0 };
    expect(forge("ab", [...real, { ...auto, tick: MAX_RUN_TICKS - 1 }])).toMatchObject({ timeMs: REAL_RUNS[1].timeMs });
    expect(forge("ab", [...real, { ...auto, tick: MAX_RUN_TICKS }])).toBe("broken");
    expect(forge("ab", [...real, { tick: 9000, code: 1, dx: AIM_CLAMP, dy: 1 }])).toMatchObject({ timeMs: REAL_RUNS[1].timeMs });
    expect(forge("ab", [...real, { tick: 9000, code: 1, dx: AIM_CLAMP + 1, dy: 1 }])).toBe("broken");
    // Two bits per event: more of them than a run may have still fit a record.
    const taps = Array.from({ length: MAX_EVENTS + 1 }, (_, i) => ({ ...(i % 2 ? off : auto), tick: 0 }));
    const body = Uint8Array.from([0, 0, 1, ...packEvents(taps)]);
    expect(seal(DAY, body).length).toBeGreaterThan(MAX_RECORD);
    expect(decodeRecord(DAY, seal(DAY, body))).toBe("broken");
  });
});

it("the tag comes from the player id", () => {
  expect(tagOf("1234abcd-0000-4000-8000-000000000000")).toBe(0x1234);
  expect(tagOf("ffff0000-0000-4000-8000-000000000000")).toBe(0xffff);
});
