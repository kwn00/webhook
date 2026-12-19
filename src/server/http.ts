import "server-only";
import { isValidPlayerId } from "@/client/identity";
import { isValidDayKey } from "@/game/day";
import { RpcError } from "./supabase";

/** Error codes returned by /api/* as `{ ok: false, error }`. */
export type ApiErrorCode =
  | "invalid_request"
  | "invalid_run"
  | "mismatch"
  | "day_closed"
  | "version"
  | "bad_token"
  | "rate_limited"
  | "not_found"
  | "server";

const STATUS: Record<ApiErrorCode, number> = {
  invalid_request: 400,
  invalid_run: 422,
  mismatch: 422,
  day_closed: 409,
  version: 409,
  bad_token: 403,
  rate_limited: 429,
  not_found: 404,
  server: 500,
};

export const CACHE = {
  none: "no-store",
  leaderboard: "public, s-maxage=5, stale-while-revalidate=30",
  days: "public, s-maxage=60, stale-while-revalidate=300",
  immutable: "public, max-age=31536000, s-maxage=31536000, immutable",
} as const;

export function json(body: unknown, cacheControl: string, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": cacheControl } });
}

export function apiError(code: ApiErrorCode, status = STATUS[code]): Response {
  return json({ ok: false, error: code }, CACHE.none, status);
}

/** Maps a failed RPC to an API error response. */
export function rpcErrorResponse(err: unknown): Response {
  if (err instanceof RpcError) {
    switch (err.code) {
      case "bad_token":
        return apiError("bad_token");
      case "rate_limited":
        return apiError("rate_limited");
      case "config":
        return apiError("server", 503);
      case "timeout":
        return apiError("server", 504);
      case "forbidden":
      case "network":
      case "upstream":
        console.error(`[api] ${err.message}`);
        return apiError("server", 502);
    }
  }
  console.error("[api] unexpected error", err);
  return apiError("server");
}

export function parseDay(value: string | null): string | null {
  return value !== null && isValidDayKey(value) ? value : null;
}

export function parsePlayer(value: string | null): string | null {
  if (value === null) return null;
  const id = value.toLowerCase();
  return isValidPlayerId(id) ? id : null;
}

/**
 * Optional integer query param clamped to [min, max]. Returns `fallback` when
 * absent, null when present but not an integer.
 */
export function parseLimit(value: string | null, fallback: number, min: number, max: number): number | null {
  if (value === null || value === "") return fallback;
  if (!/^-?\d{1,9}$/.test(value)) return null;
  return Math.max(min, Math.min(max, Number(value)));
}

/** Positive integer query param (e.g. a time in ms), null if malformed. */
export function parsePositiveInt(value: string | null): number | null {
  if (value === null || !/^\d{1,9}$/.test(value)) return null;
  const n = Number(value);
  return n > 0 ? n : null;
}

/**
 * Reads a request body as UTF-8 text, giving up (null) once it exceeds
 * `maxBytes`. Checks Content-Length first so oversized uploads are rejected
 * without reading them.
 */
export async function readBodyCapped(request: Request, maxBytes: number): Promise<string | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(buf);
}
