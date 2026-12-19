import { SIM_VERSION } from "@/game/constants";
import { getGhost } from "@/server/db";
import { CACHE, apiError, json, parseDay, parsePlayer, parsePositiveInt, rpcErrorResponse } from "@/server/http";

/**
 * GET /api/ghost?day=YYYY-MM-DD&player=<uuid>&t=<timeMs>[&v=<version>]
 * The URL pins the exact run (a player's best only changes by getting
 * faster), so a hit is cached forever; anything else is an uncached 404.
 */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const day = parseDay(params.get("day"));
  const player = parsePlayer(params.get("player"));
  const t = parsePositiveInt(params.get("t"));
  const v = params.get("v");
  if (day === null || player === null || t === null) return apiError("invalid_request");
  if (v !== null && v !== String(SIM_VERSION)) return apiError("not_found");
  try {
    const ghost = await getGhost(day, SIM_VERSION, player);
    if (!ghost || ghost.timeMs !== t) return apiError("not_found");
    return json({ playerId: player, name: ghost.name, timeMs: ghost.timeMs, inputs: ghost.inputs }, CACHE.immutable);
  } catch (err) {
    return rpcErrorResponse(err);
  }
}
