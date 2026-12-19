import { canStoreRuns, storeRun } from "@/server/db";
import { CACHE, apiError, json, readBodyCapped, rpcErrorResponse } from "@/server/http";
import { validateSubmission } from "@/server/validate";

const MAX_BODY_BYTES = 200 * 1024;

/** POST /api/runs — replays the submitted inputs and stores the run if valid. */
export async function POST(request: Request): Promise<Response> {
  if (!canStoreRuns()) return apiError("server", 503);

  let body: unknown;
  try {
    const text = await readBodyCapped(request, MAX_BODY_BYTES);
    if (text === null) return apiError("invalid_request", 413);
    body = JSON.parse(text);
  } catch {
    return apiError("invalid_request");
  }

  const checked = validateSubmission(body, Date.now());
  if (!checked.ok) return apiError(checked.error);
  const run = checked.run;

  try {
    const stored = await storeRun(run);
    return json(
      { ok: true, timeMs: run.timeMs, improved: stored.improved, bestMs: stored.bestMs, rank: stored.rank, total: stored.total },
      CACHE.none,
    );
  } catch (err) {
    return rpcErrorResponse(err);
  }
}
