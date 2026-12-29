/**
 * Browser persistence: settings, per-day personal bests, what the device can draw, UI markers. The browser is the
 * only place the player's records exist, so when it is full, runs received from others go first. SSR-safe.
 */
import { SIM_VERSION } from "@/game/constants";
import type { Detail } from "./render/governor";
import { DEFAULT_SETTINGS, type Quality, type Settings } from "./types";

const PREFIX = "webhook:";
const SETTINGS_KEY = `${PREFIX}settings`;
const DETAIL_KEY = `${PREFIX}detail`;
const PB_PREFIX = `${PREFIX}pb:`;
export const RIVALS_PREFIX = `${PREFIX}rivals:`;
/** Local bests kept (about a KB each). */
const PB_KEEP = 365;

function store(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * What could not be written (storage blocked, or full for good): it lives as long as the page. Read before the
 * storage, which may still hold an older value under the same key.
 */
const unsaved = new Map<string, string>();

export function read(key: string): string | null {
  try {
    return unsaved.get(key) ?? store()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function readJson(key: string): unknown {
  try {
    return JSON.parse(read(key) ?? "null");
  } catch {
    return null;
  }
}

/**
 * Write, or keep for this page only. When the quota is exhausted, received runs (oldest day first) and then the
 * local bests saved longest ago are dropped one at a time until the value fits, never `key` itself. A received
 * run never costs a best.
 */
export function write(key: string, raw: string): void {
  if (typeof window === "undefined") return;
  const s = store();
  while (s) {
    try {
      s.setItem(key, raw);
      unsaved.delete(key);
      return;
    } catch (err) {
      // Quota exceeded: make room if we can. Anything else (storage disabled...) is final.
      if (!isQuotaError(err) || !(dropRivals(s, key) || (!key.startsWith(RIVALS_PREFIX) && dropPbs(s, key, 1)))) break;
    }
  }
  unsaved.set(key, raw);
}

function writeJson(key: string, value: unknown): void {
  write(key, JSON.stringify(value));
}

function isQuotaError(err: unknown): boolean {
  if (!(err instanceof DOMException)) return false;
  // Firefox historically used its own name; Safari private mode reports code 22 with quota 0.
  return err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED" || err.code === 22;
}

function keysIn(s: Storage, prefix: string): string[] {
  const keys: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i);
    if (k?.startsWith(prefix)) keys.push(k);
  }
  return keys;
}

const pbKeys = (s: Storage) => keysIn(s, PB_PREFIX);

/** Stored keys that start with `prefix`. */
export function keysOf(prefix: string): string[] {
  try {
    const s = store();
    return s ? keysIn(s, prefix) : [];
  } catch {
    return [];
  }
}

export function forget(key: string): void {
  unsaved.delete(key);
  try {
    store()?.removeItem(key);
  } catch {
    // Storage disabled: there was nothing in it.
  }
}

/** Whether what is written now will still be there on the next visit. */
export function canKeep(): boolean {
  try {
    const s = store();
    if (!s) return false;
    s.setItem(`${PREFIX}probe`, "1");
    s.removeItem(`${PREFIX}probe`);
    return true;
  } catch (err) {
    // Full is not the same as switched off: there is room to be made.
    return isQuotaError(err) && keysOf(PREFIX).length > 0;
  }
}

/** Forget the runs received for the oldest day, but never `keep`. False when there were none. */
function dropRivals(s: Storage, keep: string): boolean {
  try {
    const oldest = keysIn(s, RIVALS_PREFIX)
      .filter((k) => k !== keep)
      .sort()[0];
    if (oldest === undefined) return false;
    s.removeItem(oldest);
    return true;
  } catch {
    return false;
  }
}

/** When a stored local best was saved; 0 when it is no longer valid. */
function savedAt(key: string): number {
  const v = readJson(key) as Partial<StoredBest> | null;
  if (v?.version !== SIM_VERSION) return 0;
  // Entries from before the time was stored: most were set on the day itself.
  return v.savedAt ?? Date.parse(key.slice(PB_PREFIX.length));
}

/** Forget the `count` local bests that matter least, but never `keep`. False when there was none to forget. */
function dropPbs(s: Storage, keep: string, count: number): boolean {
  try {
    const victims = pbKeys(s)
      .filter((k) => k !== keep)
      .map((k) => ({ k, at: savedAt(k) }))
      .sort((a, b) => a.at - b.at);
    for (const v of victims.slice(0, count)) s.removeItem(v.k);
    return victims.length > 0;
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

/** No screen shake for people who asked their system for less motion. */
function guessShake(): boolean {
  if (typeof matchMedia === "undefined") return DEFAULT_SETTINGS.screenShake;
  return !matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function loadSettings(): Settings {
  const raw = readJson(SETTINGS_KEY);
  const base: Settings = { ...DEFAULT_SETTINGS, lang: guessLang(), quality: guessQuality(), screenShake: guessShake() };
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

interface StoredBest extends LocalBest {
  /** When it was saved (ms since 1970). */
  savedAt: number;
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

function parseAnyBest(raw: string | null | undefined): LocalBest | null {
  try {
    const v: unknown = JSON.parse(raw ?? "null");
    return isLocalBest(v) ? { timeMs: v.timeMs, inputs: v.inputs, splits: v.splits, version: v.version } : null;
  } catch {
    return null;
  }
}

function parseBest(raw: string | null | undefined): LocalBest | null {
  const best = parseAnyBest(raw);
  return best?.version === SIM_VERSION ? best : null;
}

/** A tab opened before an update must not write its runs over those of the updated game. */
function isFromNewerGame(raw: string | null): boolean {
  return (parseAnyBest(raw)?.version ?? 0) > SIM_VERSION;
}

/** `b` if it is faster, else `a` itself (also when they are equal: the earlier run stays). Pure. */
export function fasterBest(a: LocalBest | null, b: LocalBest | null): LocalBest | null {
  return b && (!a || b.timeMs < a.timeMs) ? b : a;
}

/** localStorage key of a day's best (a `storage` event names it when another tab saves a run). */
export function localBestKey(day: string): string {
  return PB_PREFIX + day;
}

/** What the storage itself holds (`read` prefers what this page could not store). */
export function readStored(key: string): string | null {
  try {
    return store()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** The player's best on `day`, or null: a run made under other physics can be neither raced nor beaten. */
export function getLocalBest(day: string): LocalBest | null {
  const key = localBestKey(day);
  // Another tab may have stored a faster run than the one this page could not store.
  return fasterBest(parseBest(readStored(key)), parseBest(unsaved.get(key)));
}

/**
 * Saves a run unless a faster one is there already (another tab may have saved it since this one last looked),
 * and returns the one that counts.
 */
export function saveLocalBest(day: string, best: LocalBest): LocalBest {
  const known = getLocalBest(day);
  if (known && known.timeMs <= best.timeMs) return known;
  const key = localBestKey(day);
  if (isFromNewerGame(readStored(key))) {
    unsaved.set(key, JSON.stringify(best));
    return best;
  }
  writeJson(key, { ...best, savedAt: Date.now() } satisfies StoredBest);
  const s = store();
  if (!s) return best;
  try {
    const extra = pbKeys(s).length - PB_KEEP;
    if (extra > 0) dropPbs(s, key, extra);
  } catch {
    // Storage disabled: there is nothing to prune.
  }
  return best;
}

/** Bump when drawing gets clearly cheaper or dearer: what a device was found too slow for then says nothing any more. */
const RENDER_COST = "3d-1";
/**
 * A device is measured afresh after this many days (drivers, browsers and batteries change). Sooner for the 2D
 * city: a good computer that was busy with something else for a moment ends up there as well.
 */
const DETAIL_DAYS: Record<Detail, number> = { high: 14, low: 14, flat: 3, canvas: 3 };
const DETAILS: readonly Detail[] = ["high", "low", "flat", "canvas"];

/** The detail this device ended up with on an earlier visit, or null when nothing (still) valid is known. */
export function loadDetail(): Detail | null {
  const v = readJson(DETAIL_KEY) as { detail?: unknown; savedAt?: unknown; cost?: unknown } | null;
  if (!v || v.cost !== RENDER_COST || typeof v.savedAt !== "number") return null;
  const detail = DETAILS.find((d) => d === v.detail);
  const age = Date.now() - v.savedAt;
  return detail && age >= 0 && age < DETAIL_DAYS[detail] * 86_400_000 ? detail : null;
}

export function saveDetail(detail: Detail): void {
  writeJson(DETAIL_KEY, { detail, savedAt: Date.now(), cost: RENDER_COST });
}

export function clearDetail(): void {
  forget(DETAIL_KEY);
}

/** A small UI marker (a dismissed notice, "coached", ...); null when never saved. `name` shares its namespace with the keys above. */
export function loadFlag(name: string): string | null {
  return read(PREFIX + name);
}

export function saveFlag(name: string, value: string): void {
  write(PREFIX + name, value);
}
