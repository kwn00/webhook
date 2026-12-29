import { describe, expect, it } from "vitest";
import type { Rival } from "@/client/rivals";
import { gapTo, nextTarget, paceTarget, pickGhosts, rivalTarget } from "@/client/target";
import { MEDALS } from "@/game/pace";

const paces = MEDALS.map((medal, i) => ({ medal, timeMs: [47_000, 33_000, 24_000, 18_000][i], inputs: medal, splits: [] }));
const rival = (tag: number, timeMs: number): Rival => ({ tag, name: `R${tag}`, timeMs, record: `R${tag}.${timeMs}`, at: 0 });

describe("next target", () => {
  it("starts with the easiest medal and climbs", () => {
    const at = (bestMs: number | null) => nextTarget({ rivals: [], paces, bestMs })?.id;
    expect(at(null)).toBe("pace:bronze");
    expect(at(60_000)).toBe("pace:bronze");
    expect(at(47_000)).toBe("pace:silver");
    expect(at(30_000)).toBe("pace:gold");
    expect(at(18_000)).toBeUndefined();
  });

  it("picks the friend just above when they are closer than the next medal", () => {
    const rivals = [rival(1, 20_000), rival(2, 29_000), rival(3, 31_000)];
    const target = nextTarget({ rivals, paces, bestMs: 30_000 })!;
    expect(target).toMatchObject({ kind: "rival", id: "rival:2", name: "R2" });
    expect(gapTo(target, 30_000)).toBe(1001);
    expect(nextTarget({ rivals, paces, bestMs: 29_000 })?.id).toBe("rival:2"); // a tie has not beaten them
    expect(nextTarget({ rivals, paces, bestMs: 28_000 })).toMatchObject({ kind: "pace", medal: "gold" });
    expect(nextTarget({ rivals, paces: [], bestMs: 28_000 })?.id).toBe("rival:1");
  });

  it("prefers the human on a tie with a medal run", () => {
    expect(nextTarget({ rivals: [rival(1, 24_000)], paces, bestMs: 30_000 })).toMatchObject({ kind: "rival" });
  });

  it("keeps a challenge until it is beaten", () => {
    const challenge = rival(7, 25_000);
    expect(nextTarget({ rivals: [challenge], paces, bestMs: null, challenge })).toMatchObject({ kind: "challenge", id: "rival:7" });
    expect(nextTarget({ rivals: [challenge], paces, bestMs: 25_000, challenge })).toMatchObject({ kind: "challenge" });
    expect(nextTarget({ rivals: [challenge], paces, bestMs: 24_999, challenge })).toMatchObject({ kind: "pace", medal: "gold" });
  });

  it("an equal time earns the medal but does not beat a friend", () => {
    expect(gapTo(paceTarget(paces[2]), 24_000)).toBe(0);
    expect(gapTo(rivalTarget(rival(1, 24_000)), 24_000)).toBe(1);
  });
});

describe("ghosts to race", () => {
  const rivals = [rival(1, 20_000), rival(2, 29_000), rival(3, 31_000), rival(4, 60_000)];
  const pick = (over: { bestMs?: number | null; challenge?: Rival; rivals?: Rival[] }, switched = {}, max = 3, invited: string | null = null) => {
    const state = { rivals, paces, bestMs: 30_000, ...over };
    return pickGhosts({ ...state, target: nextTarget(state) }, switched, max, invited).map((o) => `${o.kind}:${o.id}`);
  };

  it("are the target and the friends nearest in time", () => {
    expect(pick({})).toEqual(["rival:rival:2", "rival:rival:3", "rival:rival:1"]);
    expect(pick({}, {}, 1)).toEqual(["rival:rival:2"]);
    expect(pick({ rivals: [] })).toEqual(["pace:pace:gold"]);
    expect(pick({ rivals: [], bestMs: null })).toEqual(["pace:pace:bronze"]);
  });

  it("keep the challenger in once they are beaten", () => {
    expect(pick({ challenge: rivals[3] })).toEqual(["rival:rival:2", "challenge:rival:4", "rival:rival:3"]);
    // A challenge that is the target runs once, as the challenge.
    expect(pick({ challenge: rivals[1] })).toEqual(["challenge:rival:2", "rival:rival:3", "rival:rival:1"]);
  });

  it("include whoever was asked to race, even with room for one", () => {
    expect(pick({}, {}, 1, "rival:4")).toEqual(["rival:rival:4"]);
    expect(pick({}, { "pace:neon": true, "pace:gold": true }, 3, "rival:4")).toEqual(["rival:rival:2", "rival:rival:4", "pace:pace:gold"]);
    expect(pick({}, {}, 2, "pace:bronze")).toEqual(["rival:rival:2", "pace:pace:bronze"]);
    expect(pick({}, {}, 0, "rival:4")).toEqual([]);
    // The target stays the target, also when it was the one that was asked.
    const target = nextTarget({ rivals, paces, bestMs: 30_000 })!;
    expect(pickGhosts({ rivals, paces, bestMs: 30_000, target }, {}, 1, target.id)[0]).toBe(target);
  });

  it("follow the switches of the record book", () => {
    expect(pick({}, { "pace:neon": true, "rival:3": false })).toEqual(["rival:rival:2", "pace:pace:neon", "rival:rival:1"]);
    expect(pick({}, { "rival:2": false })).toEqual(["rival:rival:3", "rival:rival:1", "rival:rival:4"]);
    expect(pick({}, { "rival:4": true }, 2)).toEqual(["rival:rival:2", "rival:rival:4"]);
  });
});
