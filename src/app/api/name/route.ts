import { canWrite, renamePlayer } from "@/server/db";
import { CACHE, apiError, json, readJsonBody, rpcErrorResponse } from "@/server/http";
import { WindowLimiter, clientKey } from "@/server/ratelimit";
import { validateRename } from "@/server/validate";

const MAX_BODY_BYTES = 2 * 1024;
const limiter = new WindowLimiter(20, 60_000);

/**
 * POST /api/name — changes the nickname shown on every board.
 * `known: false`: this player has no stored run yet, so there was nothing to
 * change; the first run brings the name along.
 */
export async function POST(request: Request): Promise<Response> {
  if (!canWrite()) return apiError("server", 503);
  if (!limiter.take(clientKey(request.headers))) return apiError("rate_limited");

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if ("error" in read) return read.error;
  const checked = validateRename(read.body);
  if (!checked.ok) return apiError(checked.error);

  try {
    const known = await renamePlayer(checked.playerId, checked.token, checked.name);
    return json({ ok: true, known }, CACHE.none);
  } catch (err) {
    return rpcErrorResponse(err);
  }
}
