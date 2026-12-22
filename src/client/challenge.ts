/**
 * Challenge links: `/c/<day>/<playerId>` opens that day's city with that
 * player's best run as a rival ghost. The server only adds the preview
 * (title, image) for messengers; the app itself reads the address.
 */
import { FIRST_DAY, isValidDayKey } from "@/game/day";
import { fetchGhost, fetchMe } from "./api";
import { isValidPlayerId } from "./identity";

export interface ChallengeRef {
  day: string;
  playerId: string;
}

export interface Challenge extends ChallengeRef {
  name: string;
  timeMs: number;
}

export function challengePath({ day, playerId }: ChallengeRef): string {
  return `/c/${day}/${playerId}`;
}

/** The challenge a path points to, or null. Days that are not out yet are refused: they would spoil the city. */
export function parseChallenge(pathname: string, today: string): ChallengeRef | null {
  const m = /^\/c\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  const day = m[1];
  const playerId = m[2].toLowerCase();
  if (!isValidDayKey(day) || day < FIRST_DAY || day > today || !isValidPlayerId(playerId)) return null;
  return { day, playerId };
}

/** Looks up the challenger's current best on that day; null when there is none (any more). */
export async function fetchChallenge(ref: ChallengeRef): Promise<Challenge | null> {
  const me = await fetchMe(ref.day, ref.playerId);
  if (me.timeMs === null) return null;
  const ghost = await fetchGhost(ref.day, ref.playerId, me.timeMs, true);
  return { ...ref, name: ghost.name, timeMs: ghost.timeMs };
}
