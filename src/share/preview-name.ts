/**
 * Names in the title of a link preview. The title stands under our address in somebody's chat, and whoever makes
 * a link chooses the name in it, so names that look like an address or pose as a service are left out there.
 * A false alarm costs only the name in the preview: the game itself still shows it.
 */

/** Looks like an address (after `fold`). */
const LINKISH = /[.。․/\\:@]|www|http/;
const POSING = [
  "카카오", "kakao", "네이버", "naver", "고객센터", "고객지원", "상담", "당첨", "경품", "환급", "결제", "인증", "로그인", "계좌",
  "은행", "국세청", "경찰", "검찰", "공식", "official", "support", "security", "verify", "webhook",
];

/** Full-width letters, case, spaces and signs must not hide a word. */
function fold(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}.。․/\\:@]/gu, "");
}

/** The name if it may stand in a title, else null. */
export function previewName(name: string | null): string | null {
  if (name === null) return null;
  const folded = fold(name);
  return LINKISH.test(folded) || POSING.some((word) => folded.includes(word)) ? null : name;
}
