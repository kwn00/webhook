/** `chat`: the shape of a link preview. `story`: a phone held upright. (On its own: the sheet needs it before the rest.) */
export type CardFormat = "chat" | "story";

export const CARD_SIZE: Record<CardFormat, { width: number; height: number }> = {
  chat: { width: 1200, height: 630 },
  story: { width: 1080, height: 1920 },
};
