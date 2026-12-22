import { RIVALS, copiedFrom, medalRuns } from "@/server/copies";
import { canWrite, getRivals, storeRun } from "@/server/db";
import { CACHE, apiError, json, readJsonBody, rpcErrorResponse } from "@/server/http";
import { WindowLimiter, clientKey } from "@/server/ratelimit";
import { validateSubmission } from "@/server/validate";

const MAX_BODY_BYTES = 200 * 1024;
/** Each submission costs a full replay, so cap bursts per client. */
const limiter = new WindowLimiter(20, 60_000);

/** POST /api/runs — replays the submitted inputs and stores the run if it is valid and the player's own. */
export async function POST(request: Request): Promise<Response> {
  if (!canWrite()) return apiError("server", 503);
  if (!limiter.take(clientKey(request.headers))) return apiError("rate_limited");

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if ("error" in read) return read.error;
  const checked = validateSubmission(read.body, Date.now());
  if (!checked.ok) return apiError(checked.error);
  const run = checked.run;

  try {
    const original = copiedFrom(run.day, run.inputs, [...(await getRivals(run, RIVALS)), ...medalRuns(run.day)]);
    if (original) {
      console.warn(`[runs] ${run.day}: ${run.playerId} sent a copy of ${original.playerId}'s run`);
      return apiError("duplicate");
    }
    const stored = await storeRun(run);
    return json(
      { ok: true, timeMs: run.timeMs, improved: stored.improved, bestMs: stored.bestMs, rank: stored.rank, total: stored.total },
      CACHE.none,
    );
  } catch (err) {
    return rpcErrorResponse(err);
  }
}
