import { describe, expect, it } from "vitest";
import { challengePath, parseChallenge } from "@/client/challenge";

const ID = "0b9f6a52-3c1d-4e8f-9a7b-5d2c1e0f4a3b";

describe("challenge links", () => {
  it("round-trip", () => {
    const ref = { day: "2026-12-22", playerId: ID };
    expect(parseChallenge(challengePath(ref), "2026-12-22")).toEqual(ref);
    expect(parseChallenge(`/c/2026-12-20/${ID.toUpperCase()}/`, "2026-12-22")).toEqual({ day: "2026-12-20", playerId: ID });
  });

  it("refuse anything else: other pages, bad days, cities of the future or before launch, bad ids", () => {
    for (const path of ["/", "/c", `/c/2026-12-22`, `/c/2026-13-40/${ID}`, `/c/2026-12-23/${ID}`, `/c/2026-12-01/${ID}`, "/c/2026-12-22/nobody", `/c/2026-12-22/${ID}/x`]) {
      expect(parseChallenge(path, "2026-12-22"), path).toBeNull();
    }
  });
});
