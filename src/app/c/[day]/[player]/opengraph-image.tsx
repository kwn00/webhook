import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import sharp from "sharp";
import { dayNumber } from "@/game/day";
import { formatTime } from "@/game/replay";
import { getChallengePreview } from "@/server/challenge";

export const alt = "WEBHOOK 도전장 — 이 기록을 깨 보세요";
export const size = { width: 1200, height: 630 };
export const contentType = "image/jpeg";

/** The site's share image with the time to beat. Latin only: the challenger's name is in the title next to it. */
export default async function Image({ params }: { params: Promise<{ day: string; player: string }> }) {
  const [c, backdrop, font] = await Promise.all([
    getChallengePreview(params),
    readFile(join(process.cwd(), "src/app/opengraph-image.jpg")),
    readFile(join(process.cwd(), "tools/art/fonts/orbit.ttf")),
  ]);
  const png = await new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", fontFamily: "Orbit" }}>
        {/* eslint-disable-next-line jsx-a11y/alt-text -- drawn into a picture, not into a page */}
        <img src={`data:image/jpeg;base64,${backdrop.toString("base64")}`} width={size.width} height={size.height} />
        {c && (
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: 300,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "flex-end",
              paddingBottom: 34,
              backgroundImage: "linear-gradient(180deg, rgba(7,2,26,0), rgba(7,2,26,0.92) 55%)",
            }}
          >
            <div style={{ display: "flex", fontSize: 30, letterSpacing: 10, color: "#ffe14d" }}>{`DAILY #${dayNumber(c.day)} - BEAT THIS TIME`}</div>
            <div style={{ display: "flex", fontSize: 132, letterSpacing: 16, lineHeight: 1.15, color: "#ffffff", textShadow: "0 0 34px #00f0ff" }}>{formatTime(c.timeMs)}</div>
          </div>
        )}
      </div>
    ),
    { ...size, fonts: [{ name: "Orbit", data: font, weight: 900, style: "normal" }] },
  ).arrayBuffer();
  // As a PNG this photo is over 1 MB, more than some messengers accept for a preview.
  const jpeg = await sharp(Buffer.from(png)).jpeg({ quality: 82 }).toBuffer();
  return new Response(new Uint8Array(jpeg), {
    headers: { "content-type": contentType, "cache-control": "public, max-age=300, s-maxage=3600" },
  });
}
