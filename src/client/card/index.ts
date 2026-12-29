/**
 * The result card: a picture of the run to send or keep. Drawn in the browser, so that a name in any script comes out
 * in the device's own font and the server has nothing to do. Loaded when the share sheet opens.
 */
import { MEDAL_COLOR } from "@/client/medals";
import { type Theme, buildTheme } from "@/client/render/theme";
import type { RunTrace } from "@/client/run-trace";
import { dayNumber } from "@/game/day";
import type { Level } from "@/game/level";
import type { Medal } from "@/game/pace";
import { formatTime } from "@/game/replay";
import { CARD_SIZE, type CardFormat } from "./format";
import { type Ctx, canvas, loadFonts, medalShape, release, text } from "./canvas";
import { QR_BOX, drawQr, planQr } from "./qr";
import { drawRing, drawSky } from "./scene";

export interface CardData {
  level: Level;
  run: RunTrace;
  medal: Medal | null;
  sections: readonly (Medal | null)[];
  name: string | null;
  /** The site as people would type it. */
  host: string;
  /** Address of the run; null when it is too long for a link. */
  runAddress: string | null;
  cityAddress: string;
  words: { duel: string; city: string; noInstall: string };
}

const SOFT_WHITE = "#dfe6ff";

const dayLine = (level: Level): string => `DAILY #${dayNumber(level.day)} · ${level.day.replaceAll("-", ".")}`;

/** For a chat, where a link stands next to it: the ring on the left, the words on the right. */
function drawChat(c: Ctx, card: CardData, th: Theme): void {
  const { width: w, height: h } = c.canvas;
  const { level, run, medal, name } = card;
  const cx = 322;
  const cy = 318;
  drawSky(c, w, h, th, level.weather, cx, cy);
  drawRing(c, { ...card, theme: th }, cx, cy, 166, 312, 0.7);
  if (medal) medalShape(c, medal, cx, cy, 190);
  else text(c, `#${dayNumber(level.day)}`, cx, cy + 32, { face: "display", weight: 900, px: 90, max: 280, color: "#fff", glow: th.primary, align: "center" });
  const x = 672;
  const max = 488;
  text(c, "WEBHOOK", x, 104, { face: "display", weight: 900, px: 68, color: "#fff", glow: th.primary, blur: 22, spacing: 6 });
  text(c, dayLine(level), x, 154, { face: "mono", weight: 700, px: 30, max, color: SOFT_WHITE });
  // (The digits have air on their left.)
  text(c, formatTime(run.finishMs), x - 7, 326, { face: "mono", weight: 800, px: 150, max, color: "#fff", glow: medal ? MEDAL_COLOR[medal] : th.primary });
  if (name) text(c, name, x, 408, { face: "ui", weight: 700, px: 56, max, color: th.primaryHot });
  text(c, level.name, x, name ? 484 : 430, { face: "display", weight: 800, px: 44, max, color: "#fff" });
  text(c, card.host, x, 574, { face: "ui", weight: 700, px: 40, max, color: th.accent });
}

/** For a story or a profile, where nothing can be tapped: the way back into the game is a QR code. */
function drawStory(c: Ctx, card: CardData, th: Theme): void {
  const { width: w, height: h } = c.canvas;
  const { level, run, medal, name, words } = card;
  const cx = w / 2;
  const cy = 832;
  const glow = medal ? MEDAL_COLOR[medal] : th.primary;
  drawSky(c, w, h, th, level.weather, cx, cy);
  drawRing(c, { ...card, theme: th }, cx, cy, 300, 545, 1.1);
  text(c, "WEBHOOK", cx, 192, { face: "display", weight: 900, px: 112, color: "#fff", glow: th.primary, blur: 34, spacing: 12, align: "center" });
  text(c, dayLine(level), cx, 254, { face: "mono", weight: 700, px: 38, max: 940, color: SOFT_WHITE, spacing: 2, align: "center" });

  // Without a name the other two move down to the middle.
  const mid = name ? cy : cy + 40;
  if (medal) medalShape(c, medal, cx, mid - 138, 128);
  else text(c, "FINISH", cx, mid - 112, { face: "display", weight: 800, px: 44, color: th.primary, spacing: 6, align: "center" });
  text(c, formatTime(run.finishMs), cx, mid + 54, { face: "mono", weight: 800, px: 150, max: 476, color: "#fff", glow, align: "center" });
  if (name) text(c, name, cx, mid + 134, { face: "ui", weight: 700, px: 54, max: 400, color: th.primaryHot, align: "center" });
  text(c, level.name, cx, 1462, { face: "display", weight: 800, px: 64, max: 940, color: "#fff", spacing: 3, align: "center" });

  const top = 1504;
  const left = 96;
  const code = planQr(card.runAddress, card.cityAddress);
  const side = drawQr(c, code, left, top);
  const x = left + QR_BOX + 44;
  const max = w - 60 - x;
  const y = top + side / 2;
  text(c, code.run ? words.duel : words.city, x, y - 34, { face: "ui", weight: 700, px: 62, max, color: "#fff" });
  text(c, words.noInstall, x, y + 28, { face: "ui", weight: 600, px: 38, max, color: "rgba(222,230,255,0.75)" });
  text(c, card.host, x, y + 100, { face: "ui", weight: 700, px: 56, max, color: th.accent });
}

/**
 * The card as a JPEG in a data address. Rejects where the browser cannot draw it: the link works without a picture.
 * (Not `toBlob`: Chrome puts that off until the page is idle, and with the game running behind the sheet a slow phone
 * is not idle for seconds.)
 */
export async function makeCard(format: CardFormat, card: CardData): Promise<string> {
  await loadFonts();
  const { width, height } = CARD_SIZE[format];
  const c = canvas(width, height);
  try {
    (format === "chat" ? drawChat : drawStory)(c, card, buildTheme(card.level.palette));
    const url = c.canvas.toDataURL("image/jpeg", 0.92);
    // A canvas the device has no memory for gives an empty address instead of an error.
    if (!url.startsWith("data:image/jpeg")) throw new Error("no picture");
    return url;
  } finally {
    release(c);
  }
}
