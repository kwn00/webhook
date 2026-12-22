"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";
import { fetchGhost, type GhostResponse } from "@/client/api";
import type { Game } from "@/client/game";
import type { LocalBest } from "@/client/storage";
import type { GhostSpec } from "@/client/types";
import { SIM_VERSION } from "@/game/constants";
import type { Level } from "@/game/level";
import type { Medal } from "@/game/pace";

/** A run to race besides the player's own best. */
export interface GhostPick {
  id: string;
  kind: Exclude<GhostSpec["kind"], "pb">;
  /** As shown over the ghost. */
  name: string;
  timeMs: number;
  color: string;
  /** The run to beat (see GhostSpec.target). */
  target?: boolean;
  /** Whose run to fetch... */
  playerId?: string;
  /** ...or the run itself (medal runs are computed on the device). */
  inputs?: string;
}

export const PB_GHOST_COLOR = "#dffcff";
export const TARGET_GHOST_COLOR = "#ffd23f";
export const CHALLENGE_GHOST_COLOR = "#ff5c7a";
export const PACE_GHOST_COLOR: Record<Medal, string> = { bronze: "#ff9d5c", silver: "#d6e2ff", gold: "#ffd23f", neon: "#ff5cf4" };
export const RIVAL_GHOST_COLORS = ["#ff3df2", "#39ff88", "#ff8a1f", "#a98bff", "#00ffd5"];

/**
 * Ghost runs are immutable per (day, player, time), so successful loads are kept
 * for the session. A failed fetch resolves to null and is dropped from the cache,
 * so picking that ghost again retries.
 */
const ghostCache = new Map<string, Promise<GhostResponse | null>>();

export function loadGhost(day: string, playerId: string, timeMs: number): Promise<GhostResponse | null> {
  const key = `${day}|${playerId}|${timeMs}`;
  let p = ghostCache.get(key);
  if (!p) {
    p = fetchGhost(day, playerId, timeMs).catch(() => {
      ghostCache.delete(key);
      return null;
    });
    ghostCache.set(key, p);
  }
  return p;
}

interface UseGhostsOptions {
  gameRef: RefObject<Game | null>;
  level: Level;
  enabled: boolean;
  localBest: LocalBest | null;
  pbName: string;
  /** Ghosts in priority order, already capped to the allowed count. */
  picks: readonly GhostPick[];
  /** Called once per load attempt with the picks whose run could not be fetched. */
  onLoadError(failed: GhostPick[]): void;
}

/** Keeps `game.setGhosts()` in sync with the PB, the target and the picked rivals. */
export function useGhosts({ gameRef, level, enabled, localBest, pbName, picks, onLoadError }: UseGhostsOptions): void {
  const reportError = useEffectEvent(onLoadError);

  useEffect(() => {
    const game = gameRef.current;
    if (!game) return;
    if (!enabled) {
      game.setGhosts([]);
      return;
    }
    const pb: GhostSpec[] =
      localBest && localBest.version === SIM_VERSION
        ? [{ id: "pb", name: pbName, color: PB_GHOST_COLOR, kind: "pb", timeMs: localBest.timeMs, inputs: localBest.inputs }]
        : [];
    // The name comes from the current leaderboard: the one stored with a ghost can be an old one.
    const spec = (p: GhostPick, inputs: string): GhostSpec => ({
      id: p.id,
      name: p.name,
      color: p.color,
      kind: p.kind,
      timeMs: p.timeMs,
      inputs,
      target: p.target,
    });
    const ready = picks.flatMap((p) => (p.inputs !== undefined ? [spec(p, p.inputs)] : []));
    game.setGhosts([...pb, ...ready]);
    if (ready.length === picks.length) return;
    let alive = true;
    const pending = picks.map((p) =>
      p.inputs !== undefined
        ? Promise.resolve(spec(p, p.inputs))
        : p.playerId === undefined
          ? Promise.resolve(null)
          : loadGhost(level.day, p.playerId, p.timeMs).then((g) => g && spec(p, g.inputs)),
    );
    void Promise.all(pending).then((loaded) => {
      if (!alive) return;
      game.setGhosts([...pb, ...loaded.filter((g): g is GhostSpec => g !== null)]);
      const failed = picks.filter((_, i) => loaded[i] === null);
      if (failed.length > 0) reportError(failed);
    });
    return () => {
      alive = false;
    };
  }, [gameRef, level, enabled, localBest, pbName, picks]);
}
