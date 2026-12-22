/** Browser fetch wrappers for /api/* (see docs/ARCHITECTURE.md, HTTP API). */
import { SIM_VERSION } from "@/game/constants";
import { noteServerDate } from "./clock";

/** A dead connection (lift, captive Wi-Fi) must end in an error the player can retry, not in an endless spinner. */
const GET_TIMEOUT_MS = 12_000;
const POST_TIMEOUT_MS = 20_000;

export class ApiError extends Error {
  constructor(
    /** HTTP status, 0 for network failures. */
    readonly status: number,
    /** Server error code (`invalid_request`, `not_found`, ...) or `network`. */
    readonly code: string,
  ) {
    super(`${code} (${status})`);
    this.name = "ApiError";
  }
}

export interface LeaderboardEntry {
  rank: number;
  playerId: string;
  name: string;
  timeMs: number;
  finishes: number;
  updatedAt: string;
}

export interface LeaderboardResponse {
  day: string;
  version: number;
  total: number;
  entries: LeaderboardEntry[];
}

export interface MeResponse {
  rank: number | null;
  timeMs: number | null;
  finishes: number;
  total: number;
}

export interface GhostResponse {
  playerId: string;
  name: string;
  timeMs: number;
  inputs: string;
}

export interface SubmitRequest {
  day: string;
  version: number;
  playerId: string;
  token: string;
  name: string;
  inputs: string;
  timeMs: number;
}

export type SubmitResponse =
  | { ok: true; timeMs: number; improved: boolean; bestMs: number; rank: number; total: number }
  | { ok: false; error: string };

export interface DayInfo {
  day: string;
  players: number;
  best: { name: string; timeMs: number } | null;
}

export type RenameResponse = { ok: true; known: boolean } | { ok: false; error: string };

export interface RequestOptions {
  signal?: AbortSignal;
}

/** `fetch` with a time limit (the body included). `fresh`: the answer comes from the server itself, so its clock counts. */
async function timedFetch<T>(url: string, init: RequestInit, timeoutMs: number, fresh: boolean, read: (res: Response) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  const outer = init.signal;
  const abort = () => ctl.abort(outer?.reason);
  if (outer?.aborted) abort();
  outer?.addEventListener("abort", abort);
  const timer = setTimeout(() => ctl.abort(new DOMException("timed out", "TimeoutError")), timeoutMs);
  const sentAt = Date.now();
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal });
    if (fresh) noteServerDate(res.headers.get("date"), sentAt);
    return await read(res);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", abort);
  }
}

function errorCode(body: unknown): string | null {
  if (body && typeof body === "object") {
    const e = (body as { error?: unknown }).error;
    if (typeof e === "string" && e) return e;
  }
  return null;
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function getJson<T>(path: string, params: Record<string, string | number>, init: RequestInit): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) qs.set(k, String(v));
  const query = qs.toString();
  let status: number;
  let body: unknown;
  try {
    [status, body] = await timedFetch(
      query ? `${path}?${query}` : path,
      { ...init, headers: { accept: "application/json" } },
      GET_TIMEOUT_MS,
      init.cache === "no-store",
      async (res) => [res.status, await readJson(res)] as const,
    );
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw new ApiError(0, "network");
  }
  if (status < 200 || status > 299) throw new ApiError(status, errorCode(body) ?? "server");
  if (body === null) throw new ApiError(status, "server");
  return body as T;
}

/** POST that never throws: HTTP errors resolve to `{ ok: false, error }`, network failures to `error: "network"`. */
async function postJson<T extends { ok: true }>(path: string, payload: unknown): Promise<T | { ok: false; error: string }> {
  try {
    return await timedFetch(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
        cache: "no-store",
      },
      POST_TIMEOUT_MS,
      true,
      async (res) => {
        const body = await readJson(res);
        const ok = res.ok && !!body && typeof body === "object" && (body as { ok?: unknown }).ok === true;
        return ok ? (body as T) : { ok: false, error: errorCode(body) ?? "server" };
      },
    );
  } catch {
    return { ok: false, error: "network" };
  }
}

/**
 * The CDN may answer with a list up to half a minute old. `after` (anything that identifies the player's last
 * accepted run of that day) makes it a different address, so the list that comes back includes that run.
 */
export function fetchLeaderboard(day: string, limit?: number, after?: string, opts: RequestOptions = {}): Promise<LeaderboardResponse> {
  const params: Record<string, string | number> = { day };
  if (limit !== undefined) params.limit = limit;
  if (after) params.after = after;
  return getJson("/api/leaderboard", params, { signal: opts.signal });
}

export function fetchMe(day: string, playerId: string, opts: RequestOptions = {}): Promise<MeResponse> {
  return getJson("/api/me", { day, player: playerId }, { signal: opts.signal, cache: "no-store" });
}

/**
 * Ghost URLs are immutable per (day, player, time, version), so the HTTP cache serves repeats. The name in such an
 * answer can be an old one; `fresh` asks the server for the current one.
 */
export function fetchGhost(day: string, playerId: string, timeMs: number, fresh = false, opts: RequestOptions = {}): Promise<GhostResponse> {
  const params: Record<string, string | number> = { day, player: playerId, t: timeMs, v: SIM_VERSION };
  if (fresh) params.fresh = 1;
  return getJson("/api/ghost", params, { signal: opts.signal, cache: fresh ? "no-store" : undefined });
}

export function fetchDays(limit?: number, opts: RequestOptions = {}): Promise<{ days: DayInfo[] }> {
  return getJson("/api/days", limit !== undefined ? { limit } : {}, { signal: opts.signal });
}

export function submitRun(req: SubmitRequest): Promise<SubmitResponse> {
  return postJson("/api/runs", req);
}

/** Change the name shown on every leaderboard. `known: false`: the server has no run of this player yet. */
export function renamePlayer(req: { playerId: string; token: string; name: string }): Promise<RenameResponse> {
  return postJson("/api/name", req);
}
