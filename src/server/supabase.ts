import "server-only";

/**
 * Minimal PostgREST RPC client. All database access goes through the
 * `webhook_*` security definer functions (see supabase/migrations), called
 * with the project's publishable key.
 */

export type RpcErrorCode =
  /** SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY / WEBHOOK_SERVER_KEY missing. */
  | "config"
  /** Server key rejected by the database. */
  | "forbidden"
  | "bad_token"
  | "rate_limited"
  | "timeout"
  | "network"
  /** Any other upstream failure. */
  | "upstream";

export class RpcError extends Error {
  constructor(
    readonly code: RpcErrorCode,
    message: string,
    /** Upstream HTTP status, when there was a response. */
    readonly status?: number,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

export interface SupabaseConfig {
  url: string;
  key: string;
}

export function getSupabaseConfig(): SupabaseConfig | null {
  const url = process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !key) return null;
  return { url: url.replace(/\/+$/, ""), key };
}

/** Exceptions raised on purpose by the SQL functions (`raise exception '<code>'`). */
const RAISED: ReadonlySet<string> = new Set(["forbidden", "bad_token", "rate_limited"]);

const DEFAULT_TIMEOUT_MS = 8000;

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

/**
 * POST /rest/v1/rpc/<fn>. Resolves with the parsed JSON result, rejects with
 * an RpcError.
 */
export async function callRpc<T>(fn: string, args: Record<string, unknown>, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
  const cfg = getSupabaseConfig();
  if (!cfg) throw new RpcError("config", "Supabase is not configured");

  const headers: Record<string, string> = {
    apikey: cfg.key,
    "content-type": "application/json",
    accept: "application/json",
  };
  // Opaque sb_publishable_ keys must travel only in `apikey` (the gateway
  // derives the role JWT from it); legacy JWT anon keys also go in Authorization.
  if (!cfg.key.startsWith("sb_")) headers.authorization = `Bearer ${cfg.key}`;

  let res: Response;
  try {
    res = await fetch(`${cfg.url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers,
      body: JSON.stringify(args),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (isAbort(err)) throw new RpcError("timeout", `${fn} timed out`);
    throw new RpcError("network", `${fn} request failed`);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch (err) {
    if (isAbort(err)) throw new RpcError("timeout", `${fn} timed out`, res.status);
    if (res.ok) throw new RpcError("upstream", `${fn} returned invalid JSON`, res.status);
  }
  if (res.ok) return body as T;

  const message =
    body && typeof body === "object" && typeof (body as { message?: unknown }).message === "string"
      ? (body as { message: string }).message
      : "";
  if (RAISED.has(message)) throw new RpcError(message as RpcErrorCode, `${fn}: ${message}`, res.status);
  throw new RpcError("upstream", `${fn} failed with ${res.status}${message ? `: ${message}` : ""}`, res.status);
}
