import { describe, expect, it } from "vitest";
import type { LeaderboardEntry } from "@/client/api";
import { gapTo, nextTarget, rankFor } from "@/client/target";
import { MEDALS } from "@/game/pace";

const paces = MEDALS.map((medal, i) => ({ medal, timeMs: [47_000, 33_000, 24_000, 18_000][i], inputs: medal, splits: [] }));
const entry = (rank: number, playerId: string, timeMs: number): LeaderboardEntry => ({ rank, playerId, name: playerId.toUpperCase(), timeMs, finishes: 1, updatedAt: "" });
const me = "me";

describe("next target", () => {
  it("starts with the easiest medal and climbs", () => {
    const at = (bestMs: number | null) => nextTarget({ entries: [], paces, bestMs, playerId: me })?.id;
    expect(at(null)).toBe("pace:bronze");
    expect(at(60_000)).toBe("pace:bronze");
    expect(at(47_000)).toBe("pace:silver");
    expect(at(30_000)).toBe("pace:gold");
    expect(at(18_000)).toBeUndefined();
  });

  it("picks the player just above when they are closer than the next medal", () => {
    const entries = [entry(1, "a", 20_000), entry(2, "b", 29_000), entry(3, me, 30_000), entry(4, "c", 31_000)];
    const target = nextTarget({ entries, paces, bestMs: 30_000, playerId: me })!;
    expect(target).toMatchObject({ kind: "player", playerId: "b", rank: 2 });
    expect(gapTo(target, 30_000)).toBe(1001);
    expect(nextTarget({ entries, paces, bestMs: 29_000, playerId: me })).toMatchObject({ playerId: "b" }); // a tie still ranks behind
    expect(nextTarget({ entries, paces, bestMs: 28_000, playerId: me })).toMatchObject({ kind: "pace", medal: "gold" });
    expect(nextTarget({ entries, paces: [], bestMs: 28_000, playerId: me })).toMatchObject({ playerId: "a" });
  });

  it("prefers the human on a tie with a medal run", () => {
    expect(nextTarget({ entries: [entry(1, "a", 24_000)], paces, bestMs: 30_000, playerId: me })).toMatchObject({ kind: "player" });
  });

  it("keeps a challenge until it is beaten", () => {
    const challenge = { day: "2026-12-22", playerId: "f", name: "F", timeMs: 25_000 };
    expect(nextTarget({ entries: [], paces, bestMs: null, playerId: me, challenge })).toMatchObject({ kind: "challenge", name: "F" });
    expect(nextTarget({ entries: [], paces, bestMs: 25_000, playerId: me, challenge })).toMatchObject({ kind: "challenge" });
    expect(nextTarget({ entries: [], paces, bestMs: 24_999, playerId: me, challenge })).toMatchObject({ kind: "pace", medal: "gold" });
  });

  it("an equal time earns the medal but does not beat a player", () => {
    expect(gapTo({ kind: "pace", id: "", medal: "gold", timeMs: 24_000, inputs: "" }, 24_000)).toBe(0);
    expect(gapTo({ kind: "challenge", id: "", playerId: "f", name: "F", timeMs: 24_000 }, 24_000)).toBe(1);
  });

  it("knows the rank a time would get only as far as the list goes", () => {
    const entries = [entry(1, "a", 20_000), entry(2, "b", 29_000)];
    expect(rankFor(25_000, entries, 40)).toBe(2);
    expect(rankFor(35_000, entries, 40)).toBeNull();
    expect(rankFor(35_000, entries, 2)).toBe(3);
    expect(rankFor(35_000, [], 0)).toBe(1);
  });
});
