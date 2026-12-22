import "server-only";
import { headers } from "next/headers";
import { connection } from "next/server";
import { SIM_VERSION } from "@/game/constants";
import { todayKey } from "@/game/day";
import { getGhost } from "./db";
import { parseDay, parsePlayer } from "./http";
import { mayRead } from "./ratelimit";

export interface ChallengePreview {
  day: string;
  name: string;
  timeMs: number;
}

/** The run a challenge link points to, for its preview. Null when it does not exist or cannot be read: the link still opens the game. */
export async function getChallengePreview(params: Promise<{ day: string; player: string }>): Promise<ChallengePreview | null> {
  // Everything below belongs to one request: without this Next tries to prerender it and stumbles over the clock.
  await connection();
  const p = await params;
  const day = parseDay(p.day);
  const player = parsePlayer(p.player);
  if (day === null || player === null || day > todayKey() || !mayRead(await headers())) return null;
  try {
    const run = await getGhost(day, SIM_VERSION, player);
    return run && { day, name: run.name, timeMs: run.timeMs };
  } catch (err) {
    console.error("[challenge] preview failed", err instanceof Error ? err.message : err);
    return null;
  }
}
