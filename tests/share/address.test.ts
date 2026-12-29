import { describe, expect, it } from "vitest";
import { FIRST_DAY, addDays } from "@/game/day";
import { challengePath, openLink } from "@/share/address";
import { REAL_RUNS } from "./runs";

const { day: DAY, record, timeMs } = REAL_RUNS[1];
const TODAY = "2026-12-29";

describe("an address", () => {
  it("that is no link is none", () => {
    for (const path of ["/", "", "/play", "/cc/2026-12-24", "/api/time"]) expect(openLink(path, TODAY)).toBeNull();
  });

  it("carries a run", () => {
    const path = challengePath(DAY, record);
    expect(path).toBe(`/c/${DAY}/${record}`);
    expect(openLink(path, TODAY)).toMatchObject({ day: DAY, path, problem: null, run: { timeMs } });
    // Whatever stuck to it is gone from the address, too.
    for (const junk of ["/", ")", "%EC%97%90%EC%84%9C", "/more"]) expect(openLink(path + junk, TODAY)).toMatchObject({ path, problem: null });
  });

  it("can name just a city", () => {
    for (const path of [`/c/${DAY}`, `/c/${DAY}/`]) expect(openLink(path, TODAY)).toEqual({ day: DAY, path: `/c/${DAY}`, run: null, problem: null });
    expect(openLink(`/c/${TODAY}`, TODAY)?.day).toBe(TODAY);
  });

  it("opens the city even when the run is lost", () => {
    const city = { day: DAY, path: `/c/${DAY}`, run: null };
    expect(openLink(`/c/${DAY}/${record.slice(0, 90)}`, TODAY)).toEqual({ ...city, problem: "broken" });
    expect(openLink(`/c/${DAY}/8f14e45f-ceea-467f-a83c-0123456789ab`, TODAY)).toEqual({ ...city, problem: "old" });
  });

  it("falls back to today when not even the day is left", () => {
    for (const path of ["/c", "/c/", "/c/2026-12", "/c/2026-02-30/x", `/c/${addDays(FIRST_DAY, -1)}`]) {
      expect(openLink(path, TODAY)).toEqual({ day: TODAY, path: "/", run: null, problem: "broken" });
    }
  });

  it("does not give away a city that is not open yet", () => {
    const path = challengePath(DAY, record);
    expect(openLink(path, addDays(DAY, -1))).toEqual({ day: addDays(DAY, -1), path, run: null, problem: "early" });
  });
});
