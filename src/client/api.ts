/** Browser fetch wrappers for /api/* (see docs/ARCHITECTURE.md, HTTP API). */
import { SIM_VERSION } from "@/game/constants";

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

export interface RequestOptions {
  signal?: AbortSignal;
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
  let res: Response;
  try {
    const query = qs.toString();
    res = await fetch(query ? `${path}?${query}` : path, { ...init, headers: { accept: "application/json" } });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw new ApiError(0, "network");
  }
  const body = await readJson(res);
  if (!res.ok) throw new ApiError(res.status, errorCode(body) ?? "server");
  if (body === null) throw new ApiError(res.status, "server");
  return body as T;
}

export function fetchLeaderboard(day: string, limit?: number, opts: RequestOptions = {}): Promise<LeaderboardResponse> {
  const params: Record<string, string | number> = { day };
  if (limit !== undefined) params.limit = limit;
  return getJson("/api/leaderboard", params, { signal: opts.signal });
}

export function fetchMe(day: string, playerId: string, opts: RequestOptions = {}): Promise<MeResponse> {
  return getJson("/api/me", { day, player: playerId }, { signal: opts.signal, cache: "no-store" });
}

/** Ghost URLs are immutable per (day, player, time, version), so the HTTP cache serves repeats. */
export function fetchGhost(day: string, playerId: string, timeMs: number, opts: RequestOptions = {}): Promise<GhostResponse> {
  return getJson("/api/ghost", { day, player: playerId, t: timeMs, v: SIM_VERSION }, { signal: opts.signal });
}

export function fetchDays(limit?: number, opts: RequestOptions = {}): Promise<{ days: DayInfo[] }> {
  return getJson("/api/days", limit !== undefined ? { limit } : {}, { signal: opts.signal });
}

/** Never throws: HTTP errors resolve to `{ ok: false, error }`, network failures to `error: 'network'`. */
export async function submitRun(req: SubmitRequest): Promise<SubmitResponse> {
  let res: Response;
  try {
    res = await fetch("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(req),
      cache: "no-store",
    });
  } catch {
    return { ok: false, error: "network" };
  }
  const body = await readJson(res);
  if (!res.ok) return { ok: false, error: errorCode(body) ?? "server" };
  if (!body || typeof body !== "object" || (body as { ok?: unknown }).ok !== true) {
    return { ok: false, error: errorCode(body) ?? "server" };
  }
  return body as SubmitResponse;
}
