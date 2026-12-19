/** Fonts and the small vocabulary painted onto the city. */

export const FONT_STACK =
  '"Pretendard Variable", Pretendard, "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", system-ui, sans-serif';

export function font(px: number, weight = 800): string {
  return `${weight} ${px}px ${FONT_STACK}`;
}

/** Vertical facade signs. */
export const FACADE_WORDS = ["노래방", "PC방", "편의점", "치킨", "24시", "호텔", "네온", "오락실"];
/** Billboards over alleys. */
export const BILLBOARD_WORDS = ["HOOK", "SWING", "24H", "∞", "ZIP", "웹훅", "NEON", "GO", "스윙", "FAST"];
/** Small floating signs above roofs. */
export const SIGN_WORDS = ["24H", "OPEN", "∞", "치킨", "PC방", "HOOK", "호텔", "♥", "BAR", "노래방"];

