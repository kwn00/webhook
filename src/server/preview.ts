import "server-only";
import { headers } from "next/headers";
import { connection } from "next/server";
import { todayKey } from "@/game/day";
import { openLink } from "@/share/address";
import type { LinkLang } from "@/share/link";
import { previewName } from "@/share/preview-name";
import { mayPreview } from "./ratelimit";

export interface ChallengePreview {
  day: string;
  /** Null when there is none, or none that should stand in a title of ours. */
  name: string | null;
  timeMs: number;
  lang: LinkLang;
}

/** The run a challenge link carries, for its preview. Null when there is none: the link still opens the game. */
export async function getChallengePreview(params: Promise<{ link?: string[] }>): Promise<ChallengePreview | null> {
  // Everything below belongs to one request: without this Next tries to prerender it and stumbles over the clock.
  await connection();
  const { link = [] } = await params;
  if (link.length < 2 || !mayPreview(await headers())) return null;
  const opened = openLink(`/c/${link.join("/")}`, todayKey());
  const run = opened?.run;
  return run ? { day: opened.day, name: previewName(run.name), timeMs: run.timeMs, lang: run.lang } : null;
}
