/**
 * Nickname word filter, shared by the name dialog and the server. A short
 * list of plain insults, sexual words, slurs and names that pose as the
 * operator: it stops casual abuse, not a determined one. The entries step
 * around innocent words that contain them: refusing those is worse than
 * missing an insult.
 */

/** Last syllable before "시" in city, again, taxi, for now, fishing, ...: "...시 발..." is two innocent words (도시 발전, 다시 발견). */
const SI_WORDS = "도출다역혹택동즉일무공게잠수몇정임당표필제주상색유전감중접낚가모불항암계고실투직지응명섹메스푸캐대울산";
/** The same for "씨": handwriting, weather, uncle, melon seed, ... (글씨 발전, 날씨 발표, 아저씨 발, 수박씨 발라). */
const SSI_WORDS = "글날솜맵맘볍섭저가불말박꽃";

/** Matched against the Hangul of the name alone, so "시1발" and "시 발" count as well. */
const KOREAN = new RegExp(
  [
    `[시씨씌쒸ㅅㅆ]이*(?:발|바ㄹ|팔)[놈년새련럼]`,
    `(?<![${SI_WORDS}])시이*(?:발|바ㄹ)(?![점역표매차택레]|자동)`,
    `(?<![${SSI_WORDS}])[씨씌쒸]이*(?:발|바ㄹ|팔|벌)`,
    `(?:^|[개아야])시(?:팔|벌(?![레집판목초점금]))`,
    `[ㅅㅆ]발|[시씨]ㅂ(?!ㅂ)|ㅆㅂ`,
    // Initials only on their own: ㅇㅅㅂ or ㄱㅂㅅ is somebody's name.
    `(?<![ㄱ-ㅊㅌ-ㅎ])(?:ㅅㅂ(?:ㄴ|ㄹㅁ|ㅅㄲ)?|ㅂㅅ|ㅈㄹ|ㄱㅅㄲ|ㄴㄱㅁ)(?![ㄱ-ㅊㅌㅍ]|ㅎ(?!ㅎ))`,
    // Not an illness, a soldier or a bottle plus a word (질병 신고, 보병 신문, 보온병 신상).
    `(?<![질발신보해헌산중온리장꽃술용])[병븅ㅂ]신(?![문드청호입경])`,
    `지랄`,
    `(?:개|씹|호로|미친|좆)(?:새끼|색기|색끼|새키|쉐끼|쉑)`,
    `호로자식|후레자식`,
    `[좆좃]|ㅈ[같까]`,
    `씹[년놈할창]|썅|(?:쌍|미친|걸레)년|미친놈`,
    `(?:니|느그)(?:애미|애비(?!뉴)|에미(?!넴))|(?<!어)느금|느금마|느개비|[엠앰]창(?!민)|애미[뒤없]`,
    `(?<![순거평])창녀(?!석)|강간(?:[범하해당마충]|$)|포르노|조건만남`,
    `(?<![에서웨니들])[섹쎅][스쓰](?!텟)|섹파`,
    // Also forms of innocent verbs (보지 마, 자지 않아), so only as the whole name.
    `^[왕개백내네니큰]?[보자]지(?:털|년|빨아?|야)?$|(?<![바울])보짓|봊`,
    `짱깨(?!끗)|짱개(?![발구미])|쪽바리|쪽발이|깜둥이|한남충(?!전)|김치녀|맘충(?!전)|틀딱|노알라|노무노무|조센징|메갈(?!로)|히틀러`,
    `^일베|일베(?:충|$)`,
    `운영자(?!금)|운영진|운영팀|관리자(?!격)|어드민`,
  ].join("|"),
);

/** Matched inside every Latin word of the name. `*` and `#` stand for a hidden letter. */
const LATIN_PART = new RegExp(
  [
    `f[u*#v]+c+k`,
    `(?<![aiu]|har|ak)sh[i*#]+t(?![aeiou]|su|zu|ch)`,
    `b[i*#]+tch(?!a)`,
    `(?<!s)cunt(?![aeiru])`,
    `(?<!s)nigg(?:er|ah?(?!r))`,
    `faggot|slut(?![aei]|sk)|whore(?!m|al)|asshole|dickhead|cocksuck|blowjob|handjob|cumshot|gangbang|dildo(?!r)|jizz|pornhub`,
    `pussy(?!cat|foot|willow)`,
    `hitler`,
    `ss?h?ibal|tlqkf|qudtls`,
    `^admin|admins?$|moderator`,
  ].join("|"),
);
/** Refused only as a whole word: they are inside too many innocent ones (Essex, Siriporn, grape, therapist). */
const LATIN_WORD = /^(?:sex+|porno?|rape[drs]?|rapist|penis|anal|cum|cocks?|tits|boobs|nazis?|pedo|pedophile|retard(?:s|ed)?|twat|wank(?:er)?|chink)$/;

/** Letters for the leading consonants that stay alone in NFKC (U+1100..U+1112). */
const LEADS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s", "!": "i" };

function latinWords(text: string): string[] {
  return text
    .replace(/(?<![a-z])([a-z])[^a-z]+(?=[a-z](?![a-z]))/g, "$1") // f.u.c.k
    .split(/[^a-z*#]+/);
}

/** Whether a nickname contains an insult, a slur or a word that poses as the operator. */
export function isOffensiveName(name: string): boolean {
  const folded = name
    .replace(/ㅄ/g, "ㅂㅅ")
    // Full-width and styled letters become plain ones, loose jamo join up (ㅅㅣ -> 시), accents go.
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .normalize("NFC")
    .replace(/[\u1100-\u1112]/g, (c) => LEADS[c.charCodeAt(0) - 0x1100]);
  if (KOREAN.test(folded.replace(/[^가-힣ㄱ-ㅎ]/g, ""))) return true;

  // "OpenIssue" is two words, which keeps "penis" out of it.
  const latin = folded.replace(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase();
  const plain = latin.replace(/[013457@$!]/g, (c) => LEET[c]);
  return [...latinWords(latin), ...latinWords(plain)].some((w) => LATIN_PART.test(w) || LATIN_WORD.test(w));
}
