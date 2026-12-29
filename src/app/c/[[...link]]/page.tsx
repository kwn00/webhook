import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { LoadingShell } from "@/components/LoadingShell";
import { WebhookApp } from "@/components/WebhookApp";
import { dayNumber } from "@/game/day";
import { formatTime } from "@/game/replay";
import { type ChallengePreview, getChallengePreview } from "@/server/preview";

// Never add generateStaticParams here: every link would be stored as a page of its own (docs/SHARE.md, 3.4).

function describe(c: ChallengePreview): { title: string; description: string } {
  const n = dayNumber(c.day);
  const short = c.timeMs < 60_000;
  if (c.lang === "en") {
    return {
      title: `${c.name ? `Challenge from '${c.name}'` : "Challenge"} — ${formatTime(c.timeMs)}${short ? "s" : ""}`,
      description: `WEBHOOK DAILY #${n} · Race this ghost through the same city. Nothing to install.`,
    };
  }
  return {
    title: `${c.name ? `'${c.name}'님의 도전장` : "도전장"} — ${formatTime(c.timeMs)}${short ? "초" : ""}`,
    description: `WEBHOOK DAILY #${n} · 같은 도시에서 이 기록의 고스트와 겨뤄 보세요. 설치 없이 바로 플레이.`,
  };
}

/** A challenge link. The app reads the address in the browser; the server only describes the run for link previews. */
export async function generateMetadata({ params }: PageProps<"/c/[[...link]]">): Promise<Metadata> {
  const c = await getChallengePreview(params);
  const robots = { index: false };
  if (!c) return { robots };
  const { title, description } = describe(c);
  const images = [{ url: `/og/${c.day}/${c.timeMs}`, width: 1200, height: 630 }];
  return {
    title,
    description,
    robots,
    openGraph: { type: "website", siteName: "WEBHOOK", title, description, locale: c.lang === "en" ? "en_US" : "ko_KR", images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

/** The page itself is static; this marks the metadata above as meant to be rendered per request. */
async function PerRequest() {
  await connection();
  return null;
}

export default function LinkPage() {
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
