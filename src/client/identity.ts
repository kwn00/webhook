/**
 * Anonymous player identity: a random player id, of which a few bits go into challenge links (see `tagOf`), and an
 * optional nickname. The token proved ownership to the former leaderboard; it is kept so that going back to that
 * version finds it (docs/SHARE.md, chapter 7).
 *
 * The name rules (`sanitizeName` / `isValidName`) are shared with the link previews of the
 * server, so this module must not touch browser APIs at module scope.
 */

export interface Identity {
  playerId: string;
  token: string;
  name: string | null;
}

export const NAME_MIN = 2;
export const NAME_MAX = 16;

export const IDENTITY_KEY = "webhook:identity";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN_RE = /^[0-9a-f]{64}$/;

// Control, format and lone surrogates, everything a renderer is told to show as
// nothing (zero-width, bidi, tags, Hangul fillers, variation selectors, ...)
// and the braille blank. U+FE0F has its own rule below.
const STRIP_RE = /(?!\uFE0F)[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/gu;
// The emoji selector only stays where it changes the picture: right after a
// character that also has a text form, or inside a keycap (digit, U+FE0F, U+20E3).
const LONE_SELECTOR_RE = /(?<![^\P{Emoji}\p{Emoji_Presentation}#*0-9])(?<![#*0-9](?=\uFE0F\u20E3))\uFE0F/gu;
const SPACE_RE = /[\s\p{Z}]+/gu;
/** Keeps at most 3 stacked combining marks (real scripts need fewer; "Zalgo" uses dozens). */
const MARK_STACK_RE = /(\p{M}{3})\p{M}+/gu;
/** Marks with no base character would attach to whatever is rendered before the name. */
const LEADING_RE = /^[\s\p{M}]+/u;
const MARK_RE = /\p{M}/gu;
const VISIBLE_RE = /[\p{L}\p{N}\p{P}\p{S}]/u;

/**
 * Strip invisible/control chars, NFC, collapse whitespace, limit stacked
 * combining marks, trim, cap at 16 code points. Idempotent: stripping runs
 * before NFC because removing a character can make its neighbours composable.
 */
export function sanitizeName(raw: string): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .replace(STRIP_RE, "")
    .replace(LONE_SELECTOR_RE, "")
    .normalize("NFC")
    .replace(SPACE_RE, " ")
    .replace(MARK_STACK_RE, "$1")
    .replace(LEADING_RE, "")
    .trimEnd();
  const chars = Array.from(cleaned);
  // The cut can fall inside a keycap, which leaves a selector with nothing to select.
  return chars.length > NAME_MAX ? chars.slice(0, NAME_MAX).join("").replace(LONE_SELECTOR_RE, "").trimEnd() : cleaned;
}

/**
 * At least 2 non-mark code points after sanitizing (at most 16 code points in
 * total), including a visible letter, digit, punctuation or symbol.
 */
export function isValidName(name: string): boolean {
  const s = sanitizeName(name);
  return Array.from(s.replace(MARK_RE, "")).length >= NAME_MIN && VISIBLE_RE.test(s);
}

export function isValidPlayerId(id: string): boolean {
  return typeof id === "string" && UUID_RE.test(id);
}

export function isValidToken(token: string): boolean {
  return typeof token === "string" && TOKEN_RE.test(token);
}

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

/** v4 UUID; `randomUUID` only exists in secure contexts (not plain-http LAN dev). */
function randomUuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const h = randomHex(16).split("");
  h[12] = "4";
  h[16] = "89ab"[parseInt(h[16], 16) & 3];
  const s = h.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

function createIdentity(): Identity {
  return { playerId: randomUuid(), token: randomHex(32), name: null };
}

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    // Access can throw when storage is disabled (privacy modes, sandboxed iframes).
    return null;
  }
}

function load(): Identity | null {
  try {
    // Reading throws as well when the browser's storage file is damaged.
    const raw = storage()?.getItem(IDENTITY_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Identity>;
    if (typeof v.playerId !== "string" || !isValidPlayerId(v.playerId)) return null;
    if (typeof v.token !== "string" || !isValidToken(v.token)) return null;
    const name = typeof v.name === "string" && isValidName(v.name) ? sanitizeName(v.name) : null;
    return { playerId: v.playerId, token: v.token, name };
  } catch {
    return null;
  }
}

function persist(id: Identity): void {
  try {
    storage()?.setItem(IDENTITY_KEY, JSON.stringify(id));
  } catch {
    // Quota / disabled storage: the identity still lives for this session.
  }
}

let current: Identity | null = null;

/**
 * The local player's identity, created and persisted on first call. When
 * storage is unavailable the identity lives in memory for this page; during
 * SSR every call returns a throwaway identity (nothing is shared between
 * server requests).
 */
export function getIdentity(): Identity {
  if (typeof window === "undefined") return createIdentity();
  if (current) return { ...current };
  current = load();
  if (!current) {
    current = createIdentity();
    persist(current);
  }
  return { ...current };
}

/** Read again what is stored: another tab may have changed the name. */
export function reloadIdentity(): Identity {
  if (typeof window !== "undefined") current = load() ?? current;
  return getIdentity();
}

/** Whether the next visit will be the same player. */
export function isIdentityKept(): boolean {
  return load()?.playerId === getIdentity().playerId;
}

/** Sanitizes and stores the nickname; invalid names clear it. */
export function setPlayerName(name: string): Identity {
  const next = { ...reloadIdentity(), name: isValidName(name) ? sanitizeName(name) : null };
  if (typeof window === "undefined") return next;
  current = next;
  persist(current);
  return { ...current };
}
