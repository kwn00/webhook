import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import sharp from "sharp";
import { MAX_RUN_TICKS, TICK_RATE } from "@/game/constants";
import { FIRST_DAY, dayNumber, isValidDayKey, todayKey } from "@/game/day";
import { formatTime } from "@/game/replay";
import { mayPreview } from "@/server/ratelimit";

const WIDTH = 1200;
const HEIGHT = 630;
const STRIP = 300;
const MAX_MS = (MAX_RUN_TICKS * 1000) / TICK_RATE;

/**
 * GET /og/<day>/<ms>: the site's share image with the time to beat. Only a time, no name: the bundled fonts have
 * hardly any Hangul, and a picture stays in the caches of messengers for good. Forging one yields a number.
 */
export async function GET(request: Request, { params }: RouteContext<"/og/[day]/[ms]">): Promise<Response> {
  const { day, ms } = await params;
  const timeMs = /^[1-9]\d{3,5}$/.test(ms) ? Number(ms) : null;
  const known = timeMs !== null && timeMs <= MAX_MS && isValidDayKey(day) && day >= FIRST_DAY && day <= todayKey();
  if (!known || !mayPreview(request.headers)) {
    return new Response(null, { status: 307, headers: { location: "/opengraph-image.jpg", "cache-control": "no-store" } });
  }
  const [backdrop, font] = await Promise.all([
    readFile(join(process.cwd(), "src/app/opengraph-image.jpg")),
    readFile(join(process.cwd(), "tools/art/fonts/orbit.ttf")),
  ]);
  // Only the lettering goes through the layout engine; pushing the photo through it as well takes six times as long.
  const strip = await new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "flex-end",
          paddingBottom: 34,
          fontFamily: "Orbit",
          backgroundImage: "linear-gradient(180deg, rgba(7,2,26,0), rgba(7,2,26,0.92) 55%)",
        }}
      >
        <div style={{ display: "flex", fontSize: 30, letterSpacing: 10, color: "#ffe14d" }}>{`DAILY #${dayNumber(day)} - BEAT THIS TIME`}</div>
        <div style={{ display: "flex", fontSize: 132, letterSpacing: 16, lineHeight: 1.15, color: "#ffffff", textShadow: "0 0 34px #00f0ff" }}>{formatTime(timeMs)}</div>
      </div>
    ),
    { width: WIDTH, height: STRIP, fonts: [{ name: "Orbit", data: font, weight: 900, style: "normal" }] },
  ).arrayBuffer();
  // As a PNG this photo is over 1 MB, more than some messengers accept for a preview.
  const jpeg = await sharp(backdrop)
    .resize(WIDTH, HEIGHT)
    .composite([{ input: Buffer.from(strip), left: 0, top: HEIGHT - STRIP }])
    .jpeg({ quality: 82 })
    .toBuffer();
  return new Response(new Uint8Array(jpeg), {
    headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, s-maxage=31536000, immutable" },
  });
}
