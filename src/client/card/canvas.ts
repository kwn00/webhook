/** Small helpers over the 2D canvas for the result card. */
import { MEDAL_COLOR } from "@/client/medals";
import { rgba } from "@/client/render/theme";
import type { Medal } from "@/game/pace";

export type Ctx = CanvasRenderingContext2D;

export function canvas(w: number, h: number): Ctx {
  const el = document.createElement("canvas");
  el.width = Math.max(1, Math.round(w));
  el.height = Math.max(1, Math.round(h));
  const c = el.getContext("2d");
  if (!c) throw new Error("no 2D canvas");
  return c;
}

/** iPhones allow only so much canvas memory per page and are slow to give it back. */
export function release(...used: Ctx[]): void {
  for (const c of used) c.canvas.width = c.canvas.height = 0;
}

type Face = "display" | "ui" | "mono";
/** The first family of each web font; anything it lacks (Hangul) comes from the device. */
let families: Record<Face, string> | null = null;
let fallback = "sans-serif";

const FONT_WAIT_MS = 1500;

/** Canvas text knows neither CSS variables nor fonts that no element has used yet. */
export async function loadFonts(): Promise<void> {
  if (families) return;
  const css = getComputedStyle(document.documentElement);
  // Only the first one: the "Fallback" face next/font puts behind it is a local font, and loading fails without it.
  const first = (name: string): string => css.getPropertyValue(name).split(",")[0].trim() || "sans-serif";
  const found = { display: first("--font-display"), ui: first("--font-ui"), mono: first("--font-mono") };
  const wanted = [`900 20px ${found.display}`, `800 20px ${found.display}`, `700 20px ${found.ui}`, `600 20px ${found.ui}`, `800 20px ${found.mono}`, `700 20px ${found.mono}`];
  await Promise.race([
    Promise.allSettled(wanted.map((f) => document.fonts.load(f, "WEBHOOK #0"))),
    new Promise((resolve) => setTimeout(resolve, FONT_WAIT_MS)),
  ]);
  fallback = css.getPropertyValue("--ff-ko").trim() || fallback;
  families = found;
}

export interface TextStyle {
  face: Face;
  weight: number;
  px: number;
  color: string;
  align?: "left" | "center" | "right";
  /** Letter spacing in px. */
  spacing?: number;
  /** The text shrinks until it is no wider than this. */
  max?: number;
  /** Colour and radius of a glow around it. */
  glow?: string;
  blur?: number;
}

/** (Safari has no `letterSpacing` on the canvas.) */
function widthOf(c: Ctx, s: string, spacing: number): number {
  return c.measureText(s).width + spacing * (Array.from(s).length - 1);
}

/** Draws one line and returns the size it ended up with. */
export function text(c: Ctx, s: string, x: number, y: number, o: TextStyle): number {
  const spacing = o.spacing ?? 0;
  let px = o.px;
  const setFont = (): void => {
    c.font = `${o.weight} ${px}px ${families?.[o.face] ?? "sans-serif"}, ${fallback}`;
  };
  setFont();
  while (o.max !== undefined && px > 10 && widthOf(c, s, spacing) > o.max) {
    px--;
    setFont();
  }
  const w = widthOf(c, s, spacing);
  const left = o.align === "center" ? x - w / 2 : o.align === "right" ? x - w : x;
  const draw = (): void => {
    if (!spacing) {
      c.fillText(s, left, y);
      return;
    }
    let at = left;
    for (const ch of s) {
      c.fillText(ch, at, y);
      at += c.measureText(ch).width + spacing;
    }
  };
  c.save();
  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  c.fillStyle = o.color;
  if (o.glow) {
    c.shadowColor = o.glow;
    c.shadowBlur = o.blur ?? 30;
    draw();
    c.shadowBlur /= 3;
  }
  draw();
  c.restore();
  return px;
}

/** The shape of `MedalIcon`, centred on a point. */
export function medalShape(c: Ctx, medal: Medal, cx: number, cy: number, size: number): void {
  const color = MEDAL_COLOR[medal];
  const hexagon = new Path2D("M12 2l8.7 5v10L12 22l-8.7-5V7z");
  c.save();
  c.translate(cx - size / 2, cy - size / 2);
  c.scale(size / 24, size / 24);
  c.fillStyle = rgba(color, 0.22);
  c.fill(hexagon);
  c.strokeStyle = color;
  c.lineWidth = 1.5;
  c.lineJoin = "round";
  c.stroke(hexagon);
  c.fillStyle = color;
  c.fill(new Path2D("M12 7l1.5 3.2 3.5.4-2.6 2.4.7 3.5L12 14.8l-3.1 1.7.7-3.5L7 10.6l3.5-.4z"));
  c.restore();
}
