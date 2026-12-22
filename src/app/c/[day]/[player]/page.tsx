import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { LoadingShell } from "@/components/LoadingShell";
import { WebhookApp } from "@/components/WebhookApp";
import { dayNumber } from "@/game/day";
import { formatTime } from "@/game/replay";
import { getChallengePreview } from "@/server/challenge";

/** A challenge link. The app reads the address in the browser; the server only describes the run for link previews. */
export async function generateMetadata({ params }: PageProps<"/c/[day]/[player]">): Promise<Metadata> {
  const { day, player } = await params;
  const c = await getChallengePreview(params);
  const robots = { index: false };
  if (!c) return { robots };
  const time = `${formatTime(c.timeMs)}${c.timeMs < 60_000 ? "초" : ""}`;
  const title = `${c.name}님의 도전장 — ${time}`;
  const description = `WEBHOOK DAILY #${dayNumber(c.day)} · 같은 도시에서 ${c.name}님의 고스트와 겨뤄 보세요. 설치 없이 바로 플레이.`;
  // The time is part of the address: messengers keep pictures by address and would show an old one.
  const images = [{ url: `/c/${day}/${player}/opengraph-image?t=${c.timeMs}`, width: 1200, height: 630 }];
  return {
    title,
    description,
    robots,
    openGraph: { type: "website", siteName: "WEBHOOK", title, description, locale: "ko_KR", images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

/** The page itself is static; this marks the metadata above as meant to be rendered per request. */
async function PerRequest() {
  await connection();
  return null;
}

export default function ChallengePage() {
  return (
    <>
      <Suspense fallback={<LoadingShell />}>
        <WebhookApp />
      </Suspense>
      <Suspense fallback={null}>
        <PerRequest />
      </Suspense>
    </>
  );
}
