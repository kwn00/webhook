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

function writeJson(key: string, value: unknown): void {
  const s = store();
  if (!s) return;
  try {
    s.setItem(key, JSON.stringify(value));
  } catch {
    // quota exceeded / private mode: persistence is best-effort
  }
}

function guessLang(): Settings["lang"] {
  if (typeof navigator === "undefined") return DEFAULT_SETTINGS.lang;
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
  return langs.some((l) => l?.toLowerCase().startsWith("ko")) ? "ko" : "en";
}

function isTouchDevice(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
}

export function loadSettings(): Settings {
  const raw = readJson(SETTINGS_KEY);
  const base: Settings = { ...DEFAULT_SETTINGS, lang: guessLang() };
  if (!raw || typeof raw !== "object") {
    if (isTouchDevice()) base.quality = "low";
    return base;
  }
  const r = raw as Partial<Record<keyof Settings, unknown>>;
  const num = (v: unknown, lo: number, hi: number, d: number) =>
    typeof v === "number" && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  return {
    volume: num(r.volume, 0, 1, base.volume),
    music: bool(r.music, base.music),
    sfx: bool(r.sfx, base.sfx),
    autoAimTouch: bool(r.autoAimTouch, base.autoAimTouch),
    showGhosts: bool(r.showGhosts, base.showGhosts),
    maxGhosts: Math.round(num(r.maxGhosts, 0, 5, base.maxGhosts)),
    quality: r.quality === "low" || r.quality === "high" ? (r.quality as Quality) : base.quality,
    screenShake: bool(r.screenShake, base.screenShake),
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
    typeof b.timeMs === "number" &&
    typeof b.inputs === "string" &&
    Array.isArray(b.splits) &&
    b.splits.every((x) => typeof x === "number") &&
    typeof b.version === "number"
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
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k?.startsWith(PB_PREFIX)) keys.push(k);
    }
    if (keys.length <= PB_KEEP) return;
    keys.sort(); // YYYY-MM-DD sorts chronologically
    for (const k of keys.slice(0, keys.length - PB_KEEP)) s.removeItem(k);
  } catch {
    // ignore
  }
}
