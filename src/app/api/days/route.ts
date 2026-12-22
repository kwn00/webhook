import { SIM_VERSION } from "@/game/constants";
import { getDays } from "@/server/db";
import { CACHE, apiError, json, parseLimit, rpcErrorResponse } from "@/server/http";
import { mayRead } from "@/server/ratelimit";

/** GET /api/days?limit=1..60 — most recent days with runs, newest first. */
export async function GET(request: Request): Promise<Response> {
  const limit = parseLimit(new URL(request.url).searchParams.get("limit"), 14, 1, 60);
  if (limit === null) return apiError("invalid_request");
  if (!mayRead(request.headers)) return apiError("rate_limited");
  try {
    const days = await getDays(SIM_VERSION, limit);
    return json({ days }, CACHE.days);
  } catch (err) {
    return rpcErrorResponse(err);
  }
}
