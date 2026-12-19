import { SIM_VERSION } from "@/game/constants";
import { getMe } from "@/server/db";
import { CACHE, apiError, json, parseDay, parsePlayer, rpcErrorResponse } from "@/server/http";

/** GET /api/me?day=YYYY-MM-DD&player=<uuid> */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const day = parseDay(params.get("day"));
  const player = parsePlayer(params.get("player"));
  if (day === null || player === null) return apiError("invalid_request");
  try {
    const me = await getMe(day, SIM_VERSION, player);
    return json(me, CACHE.none);
  } catch (err) {
    return rpcErrorResponse(err);
  }
}
