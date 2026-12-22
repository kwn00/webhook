/**
 * Run submission validation. Pure (no I/O): the claimed time is never trusted;
 * the inputs are replayed on the day's course with the shared `src/game` sim.
 */
import { isValidName, isValidPlayerId, isValidToken, sanitizeName } from "@/client/identity";
import { isOffensiveName } from "@/client/wordlist";
import { MAX_RUN_TICKS, SIM_VERSION, TICK_RATE } from "@/game/constants";
import { isSubmittableDay, isValidDayKey } from "@/game/day";
import { getLevel } from "@/game/generator";
import { MAX_INPUT_STRING, decodeInputs, encodeInputs, simulateRun } from "@/game/replay";

export type SubmitValidationError = "invalid_request" | "invalid_run" | "mismatch" | "day_closed" | "version" | "bad_name";

export interface ValidRun {
  day: string;
  version: number;
  playerId: string;
  token: string;
  /** Sanitized nickname. */
  name: string;
  inputs: string;
  timeMs: number;
  /** From the replay, not from the client. */
  falls: number;
}

export type SubmitValidation = { ok: true; run: ValidRun } | { ok: false; error: SubmitValidationError };

const MAX_TIME_MS = (MAX_RUN_TICKS * 1000) / TICK_RATE;
/** Raw nickname length accepted before sanitizing (sanitized max is 16). */
const MAX_RAW_NAME = 64;
/**
 * Bounds on the stored log. People make about 10 inputs per second, and the
 * fastest drumming on several keys or a turbo button about 47; without a bound,
 * a valid run can carry thousands of inputs that change nothing and fill the
 * database.
 */
const MAX_INPUTS_BASE = 100;
const MAX_INPUTS_PER_SECOND = 60;
const MAX_STORED_LOG = 60_000;

function fail(error: SubmitValidationError): SubmitValidation {
  return { ok: false, error };
}

/** Validates a parsed POST /api/runs body at time `now` (ms). */
export function validateSubmission(body: unknown, now: number = Date.now()): SubmitValidation {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail("invalid_request");
  const b = body as Record<string, unknown>;
  const { day, version, playerId, token, name, inputs, timeMs } = b;

  if (
    typeof day !== "string" ||
    typeof version !== "number" ||
    typeof playerId !== "string" ||
    typeof token !== "string" ||
    typeof name !== "string" ||
    typeof inputs !== "string" ||
    typeof timeMs !== "number"
  ) {
    return fail("invalid_request");
  }
  if (!Number.isInteger(version)) return fail("invalid_request");
  if (version !== SIM_VERSION) return fail("version");
  if (!isValidDayKey(day)) return fail("invalid_request");
  const player = playerId.toLowerCase();
  if (!isValidPlayerId(player) || !isValidToken(token)) return fail("invalid_request");
  if (name.length > MAX_RAW_NAME || !isValidName(name)) return fail("invalid_request");
  if (!Number.isInteger(timeMs) || timeMs <= 0 || timeMs > MAX_TIME_MS) return fail("invalid_request");
  if (inputs.length === 0 || inputs.length > MAX_INPUT_STRING) return fail("invalid_run");

  if (!isSubmittableDay(day, now)) return fail("day_closed");
  const cleanName = sanitizeName(name);
  if (isOffensiveName(cleanName)) return fail("bad_name");

  const events = decodeInputs(inputs);
  if (!events || events.length === 0) return fail("invalid_run");

  const { result } = simulateRun(getLevel(day), events);
  if (!result.finished) return fail("invalid_run");
  if (result.finishMs !== timeMs) return fail("mismatch");

  // Store the canonical encoding of the inputs that actually ran (drops anything after the finish).
  const ran = events.filter((e) => e.tick < result.ticks);
  if (ran.length > MAX_INPUTS_BASE + (MAX_INPUTS_PER_SECOND * result.ticks) / TICK_RATE) return fail("invalid_run");
  const canonical = encodeInputs(ran);
  if (canonical.length > MAX_STORED_LOG) return fail("invalid_run");
  return {
    ok: true,
    run: {
      day,
      version,
      playerId: player,
      token,
      name: cleanName,
      inputs: canonical,
      timeMs,
      falls: result.falls,
    },
  };
}

export type RenameValidation =
  | { ok: true; playerId: string; token: string; name: string }
  | { ok: false; error: "invalid_request" | "bad_name" };

/** Validates a parsed POST /api/name body. */
export function validateRename(body: unknown): RenameValidation {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "invalid_request" };
  const { playerId, token, name } = body as Record<string, unknown>;
  if (typeof playerId !== "string" || typeof token !== "string" || typeof name !== "string") {
    return { ok: false, error: "invalid_request" };
  }
  const player = playerId.toLowerCase();
  if (!isValidPlayerId(player) || !isValidToken(token) || name.length > MAX_RAW_NAME || !isValidName(name)) {
    return { ok: false, error: "invalid_request" };
  }
  const cleanName = sanitizeName(name);
  if (isOffensiveName(cleanName)) return { ok: false, error: "bad_name" };
  return { ok: true, playerId: player, token, name: cleanName };
}
