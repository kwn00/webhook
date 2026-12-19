import { SIM_VERSION } from "@/game/constants";
import { getLeaderboard } from "@/server/db";
import { CACHE, apiError, json, parseDay, parseLimit, rpcErrorResponse } from "@/server/http";

/** GET /api/leaderboard?day=YYYY-MM-DD&limit=1..100 */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const day = parseDay(params.get("day"));
  const limit = parseLimit(params.get("limit"), 50, 1, 100);
  if (day === null || limit === null) return apiError("invalid_request");
  try {
    const { total, entries } = await getLeaderboard(day, SIM_VERSION, limit);
    return json({ day, version: SIM_VERSION, total, entries }, CACHE.leaderboard);
  } catch (err) {
    return rpcErrorResponse(err);
  }
}
