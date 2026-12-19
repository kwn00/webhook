import "server-only";
import { RpcError, callRpc } from "./supabase";

/** Typed wrappers over the webhook_* SQL functions (snake_case rows -> camelCase). */

export interface LeaderboardRow {
  rank: number;
  playerId: string;
  name: string;
  timeMs: number;
  finishes: number;
  updatedAt: string;
}

export interface Leaderboard {
  total: number;
  entries: LeaderboardRow[];
}

export interface MeRow {
  rank: number | null;
  timeMs: number | null;
  finishes: number;
  total: number;
}

export interface GhostRow {
  name: string;
  timeMs: number;
  inputs: string;
}

export interface DayRow {
  day: string;
  players: number;
  best: { name: string; timeMs: number } | null;
}

export interface StoreRunArgs {
  day: string;
  version: number;
  playerId: string;
  token: string;
  name: string;
  timeMs: number;
  inputs: string;
  falls: number;
}

export interface StoreRunResult {
  improved: boolean;
  bestMs: number;
  rank: number;
  total: number;
}

export async function getLeaderboard(day: string, version: number, limit: number): Promise<Leaderboard> {
  const rows = await callRpc<
    { rank: number; player_id: string; name: string; time_ms: number; finishes: number; updated_at: string; total: number }[]
  >("webhook_leaderboard", { p_day: day, p_version: version, p_limit: limit });
  return {
    total: rows.length > 0 ? rows[0].total : 0,
    entries: rows.map((r) => ({
      rank: r.rank,
      playerId: r.player_id,
      name: r.name,
      timeMs: r.time_ms,
      finishes: r.finishes,
      updatedAt: r.updated_at,
    })),
  };
}

export async function getMe(day: string, version: number, playerId: string): Promise<MeRow> {
  const rows = await callRpc<{ rank: number | null; time_ms: number | null; finishes: number; total: number }[]>(
    "webhook_me",
    { p_day: day, p_version: version, p_player: playerId },
  );
  const r = rows[0];
  if (!r) return { rank: null, timeMs: null, finishes: 0, total: 0 };
  return { rank: r.rank, timeMs: r.time_ms, finishes: r.finishes, total: r.total };
}

export async function getGhost(day: string, version: number, playerId: string): Promise<GhostRow | null> {
  const rows = await callRpc<{ name: string; time_ms: number; inputs: string }[]>("webhook_ghost", {
    p_day: day,
    p_version: version,
    p_player: playerId,
  });
  const r = rows[0];
  return r ? { name: r.name, timeMs: r.time_ms, inputs: r.inputs } : null;
}

export async function getDays(version: number, limit: number): Promise<DayRow[]> {
  const rows = await callRpc<{ day: string; players: number; best_name: string | null; best_time_ms: number | null }[]>(
    "webhook_days",
    { p_version: version, p_limit: limit },
  );
  return rows.map((r) => ({
    day: r.day,
    players: r.players,
    best: r.best_name !== null && r.best_time_ms !== null ? { name: r.best_name, timeMs: r.best_time_ms } : null,
  }));
}

/** Stores a validated run. Requires WEBHOOK_SERVER_KEY. */
export async function storeRun(run: StoreRunArgs): Promise<StoreRunResult> {
  const key = process.env.WEBHOOK_SERVER_KEY?.trim();
  if (!key) throw new RpcError("config", "WEBHOOK_SERVER_KEY is not configured");
  const r = await callRpc<{ improved: boolean; best_ms: number; rank: number; total: number }>("webhook_submit_run", {
    p_key: key,
    p_day: run.day,
    p_version: run.version,
    p_player: run.playerId,
    p_token: run.token,
    p_name: run.name,
    p_time_ms: run.timeMs,
    p_inputs: run.inputs,
    p_falls: run.falls,
  });
  return { improved: r.improved, bestMs: r.best_ms, rank: r.rank, total: r.total };
}

/** Whether submissions can be stored (all three env vars present). */
export function canStoreRuns(): boolean {
  return Boolean(
    process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_PUBLISHABLE_KEY?.trim() && process.env.WEBHOOK_SERVER_KEY?.trim(),
  );
}
