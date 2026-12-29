/** What the medals look like outside the style sheet. */
import type { Medal } from "@/game/pace";

/** The colours of globals.css. */
export const MEDAL_COLOR: Record<Medal, string> = { bronze: "#ff9d5c", silver: "#d6e2ff", gold: "#ffd23f", neon: "#ff5cf4" };

export const MEDAL_EMOJI: Record<Medal, string> = { bronze: "🥉", silver: "🥈", gold: "🥇", neon: "💎" };
