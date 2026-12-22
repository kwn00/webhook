import { SIM_VERSION } from "@/game/constants";
import { getDays } from "@/server/db";
import { CACHE, apiError, json } from "@/server/http";
import { mayRead } from "@/server/ratelimit";

/**
 * GET /api/keepalive — one small query, called daily by the cron job in
 * vercel.json: Supabase pauses a free project that nobody has used for a week,
 * and only its owner can wake it up again. Needs no secret, it only reads.
 */
export async function GET(request: Request): Promise<Response> {
  if (!mayRead(request.headers)) return apiError("rate_limited");
  try {
    await getDays(SIM_VERSION, 1);
    return json({ ok: true }, CACHE.none);
  } catch (err) {
    console.error("[keepalive] failed", err instanceof Error ? err.message : err);
    return apiError("server", 503);
  }
}
