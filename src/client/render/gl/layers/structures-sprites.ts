/**
 * Atlas sprites of the Structures layer: the neon lettering of the small
 * floating signs and the crane's hook block. Painted with the kit's channel
 * convention (red = emissive mask, blue = albedo value, green = sheen).
 */
import type { Atlas, Region } from "../core/atlas";
import { chB, chBG } from "./buildings-kit";

/** Small floating signs. */
export const SIGN_TEXTS = ["24H", "OPEN", "치킨", "PC방", "HOOK", "호텔", "BAR", "노래방", "ZIP", "네온"] as const;

const FONT = '"Pretendard Variable", Pretendard, "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", system-ui, sans-serif';
const TEXT_H = 36;
const TEXT_PX = 28;

export interface StructureSprites {
  words: Region[];
  hook: Region;
}

function paintHook(g: CanvasRenderingContext2D, w: number, h: number): void {
  const cx = w / 2;
  // Pulley block with two sheaves, then the hook.
  g.fillStyle = chB(0.4);
  g.fillRect(cx - 5, 0, 10, 13);
  g.fillStyle = chBG(0.64, 0.3);
  g.fillRect(cx - 5, 0, 10, 1.3);
  g.fillStyle = chB(0.2);
  g.fillRect(cx + 3, 1.3, 2, 11.7);
  for (const y of [4, 9]) {
    g.fillStyle = chB(0.16);
    g.beginPath();
    g.arc(cx, y, 2.1, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = chB(0.5);
  g.fillRect(cx - 1.2, 13, 2.4, 4);
  g.strokeStyle = chB(0.5);
  g.lineWidth = 2.4;
  g.lineCap = "round";
  g.beginPath();
  g.arc(cx, 20.5, 4, -Math.PI * 0.5, Math.PI * 0.85);
  g.stroke();
  // Hazard stripes on the block.
  g.fillStyle = chB(0.72);
  for (let i = 0; i < 3; i++) g.fillRect(cx - 4 + i * 3, 6.2, 1.4, 1.6);
  void h;
}

/** Paint the sprites into the shared atlas (call from `setLevel`). */
export function paintStructureSprites(atlas: Atlas): StructureSprites {
  const probe = document.createElement("canvas").getContext("2d");
  const font = `800 ${TEXT_PX}px ${FONT}`;
  const words = SIGN_TEXTS.map((word) => {
    let tw = word.length * TEXT_PX * 0.8;
    if (probe) {
      probe.font = font;
      tw = probe.measureText(word).width;
    }
    const w = Math.ceil(tw) + 14;
    return atlas.add(
      w,
      TEXT_H,
      (g, sw, sh) => {
        const px = g.getTransform().a;
        g.font = font;
        g.textAlign = "center";
        g.textBaseline = "middle";
        // Glow first, then the tube: both in the emissive (red) channel.
        g.shadowColor = "rgba(255,0,0,0.9)";
        g.shadowBlur = 5 * px;
        g.fillStyle = "rgba(255,0,0,0.55)";
        g.fillText(word, sw / 2, sh / 2 + 1);
        g.shadowBlur = 0;
        g.fillStyle = "rgba(255,0,0,1)";
        g.fillText(word, sw / 2, sh / 2 + 1);
      },
      3,
    );
  });
  return { words, hook: atlas.add(14, 26, paintHook, 3) };
}
