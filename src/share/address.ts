/**
 * What the address of the page asks for: `/`, `/c/<day>` (a city) or `/c/<day>/<record>` (a challenge). Shared by
 * the browser and the server. Pure. Every address opens the game; the worst that happens is a note on what is missing.
 */
import { FIRST_DAY, isValidDayKey } from "@/game/day";
import { type LinkProblem, type SharedRun, decodeRecord } from "./link";

export interface OpenedLink {
  /** The city to show. */
  day: string;
  /** The address to keep while it is open. */
  path: string;
  /** The challenger's run. */
  run: SharedRun | null;
  /** `early`: the city is not open yet, which must not be given away. The address is kept for when it is. */
  problem: LinkProblem | "early" | null;
}

export function challengePath(day: string, record: string | null): string {
  return record === null ? `/c/${day}` : `/c/${day}/${record}`;
}

/** Null for any address that is not a link. `today`: the newest city that is open. */
export function openLink(pathname: string, today: string): OpenedLink | null {
  const [, root, day = "", raw = ""] = pathname.split("/");
  if (root !== "c") return null;
  if (!isValidDayKey(day) || day < FIRST_DAY) return { day: today, path: "/", run: null, problem: "broken" };
  if (day > today) return { day: today, path: pathname, run: null, problem: "early" };
  const city = { day, path: challengePath(day, null), run: null };
  if (raw === "") return { ...city, problem: null };
  const run = decodeRecord(day, raw);
  if (typeof run === "string") return { ...city, problem: run };
  return { day, path: challengePath(day, run.record), run, problem: null };
}
