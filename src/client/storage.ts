/** Browser persistence: settings and per-day local personal bests. SSR-safe. */
import { DEFAULT_SETTINGS, type Quality, type Settings } from "./types";

const PREFIX = "webhook:";
const SETTINGS_KEY = `${PREFIX}settings`;
const PB_PREFIX = `${PREFIX}pb:`;
const PB_KEEP = 40;

function store(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readJson(key: string): unknown {
  const s = store();
  if (!s) return null;
  try {
    const raw = s.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Best-effort write. When the quota is exhausted, the oldest local bests (never `key` itself)
 * are dropped one at a time until the value fits, so a new PB or a settings change is not lost
 * to stale data.
 */
function writeJson(key: string, value: unknown): void {
  const s = store();
  if (!s) return;
  let raw: string;
  try {
    raw = JSON.stringify(value);
  } catch {
    return;
  }
  for (;;) {
    try {
      s.setItem(key, raw);
      return;
    } catch (err) {
      // Quota exceeded: make room if we can. Anything else (storage disabled...) is final.
      if (!isQuotaError(err) || !dropOldestPb(s, key)) return;
    }
  }
}

function isQuotaError(err: unknown): boolean {
  if (!(err instanceof DOMException)) return false;
  // Firefox historically used its own name; Safari private mode reports code 22 with quota 0.
  return err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED" || err.code === 22;
}

/** Local-best keys, oldest day first (YYYY-MM-DD sorts chronologically). */
function pbKeys(s: Storage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i);
    if (k?.startsWith(PB_PREFIX)) keys.push(k);
  }
  return keys.sort();
}

/** Evict the oldest local best, but never `keep` or (when `keep` is a PB) a more recent day. */
function dropOldestPb(s: Storage, keep: string): boolean {
  try {
    const keepIsPb = keep.startsWith(PB_PREFIX);
    const victim = pbKeys(s).find((k) => k !== keep && (!keepIsPb || k < keep));
    if (!victim) return false;
    s.removeItem(victim);
    return true;
  } catch {
    return false;
  }
}

function guessLang(): Settings["lang"] {
  if (typeof navigator === "undefined") return DEFAULT_SETTINGS.lang;
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
  return langs.some((l) => l?.toLowerCase().startsWith("ko")) ? "ko" : "en";
}

/**
 * Phones and tablets with little memory start on "low": they would drop to it within seconds anyway.
 * Safari reports no memory and 4 cores for every iPhone, so those start on "high" and are measured in play.
 */
function guessQuality(): Quality {
  if (typeof navigator === "undefined" || typeof matchMedia === "undefined") return DEFAULT_SETTINGS.quality;
  if (!matchMedia("(pointer: coarse)").matches) return DEFAULT_SETTINGS.quality;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const cores = navigator.hardwareConcurrency;
  return (memory !== undefined ? memory <= 4 : cores !== undefined && cores < 4) ? "low" : DEFAULT_SETTINGS.quality;
}

export function loadSettings(): Settings {
  const raw = readJson(SETTINGS_KEY);
  const base: Settings = { ...DEFAULT_SETTINGS, lang: guessLang(), quality: guessQuality() };
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<Record<keyof Settings, unknown>>;
  const num = (v: unknown, lo: number, hi: number, d: number) =>
    typeof v === "number" && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  // Older versions stored the default without asking, so only their "low" is known to be a choice.
  const chosen = r.qualityChosen === true || (r.qualityChosen === undefined && r.quality === "low");
  return {
    volume: num(r.volume, 0, 1, base.volume),
    music: bool(r.music, base.music),
    sfx: bool(r.sfx, base.sfx),
    autoAimTouch: bool(r.autoAimTouch, base.autoAimTouch),
    showGhosts: bool(r.showGhosts, base.showGhosts),
    maxGhosts: Math.round(num(r.maxGhosts, 0, 5, base.maxGhosts)),
    quality: chosen && (r.quality === "low" || r.quality === "high") ? (r.quality as Quality) : base.quality,
    qualityChosen: chosen,
    screenShake: bool(r.screenShake, base.screenShake),
    compatRenderer: bool(r.compatRenderer, base.compatRenderer),
    lang: r.lang === "ko" || r.lang === "en" ? r.lang : base.lang,
  };
}

export function saveSettings(s: Settings): void {
  writeJson(SETTINGS_KEY, s);
}

export interface LocalBest {
  timeMs: number;
  inputs: string;
  splits: number[];
  version: number;
}

function isLocalBest(v: unknown): v is LocalBest {
  if (!v || typeof v !== "object") return false;
  const b = v as LocalBest;
  return (
    Number.isSafeInteger(b.timeMs) &&
    b.timeMs > 0 &&
    typeof b.inputs === "string" &&
    Array.isArray(b.splits) &&
    b.splits.every((x) => Number.isSafeInteger(x) && x >= 0) &&
    Number.isSafeInteger(b.version)
  );
}

export function getLocalBest(day: string): LocalBest | null {
  const v = readJson(PB_PREFIX + day);
  return isLocalBest(v) ? v : null;
}

export function saveLocalBest(day: string, best: LocalBest): void {
  writeJson(PB_PREFIX + day, best);
  prunePbs();
}

/** Keep only the most recent PB_KEEP days of local bests. */
function prunePbs(): void {
  const s = store();
  if (!s) return;
  try {
    const keys = pbKeys(s);
    if (keys.length <= PB_KEEP) return;
    for (const k of keys.slice(0, keys.length - PB_KEEP)) s.removeItem(k);
  } catch {
    // ignore
  }
}
