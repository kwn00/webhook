"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";
import { fetchGhost, type GhostResponse } from "@/client/api";
import type { Game } from "@/client/game";
import type { LocalBest } from "@/client/storage";
import type { GhostSpec } from "@/client/types";
import { SIM_VERSION } from "@/game/constants";
import type { Level } from "@/game/level";

/** A leaderboard run to race (leader or a user-picked rival). */
export interface GhostPick {
  kind: "leader" | "rival";
  playerId: string;
  name: string;
  timeMs: number;
}

export const PB_GHOST_COLOR = "#dffcff";
export const LEADER_GHOST_COLOR = "#ffd23f";
const RIVAL_GHOST_COLORS = ["#ff3df2", "#39ff88", "#ff8a1f", "#a98bff", "#00ffd5"];

/**
 * Ghost runs are immutable per (day, player, time), so successful loads are kept
 * for the session. A failed fetch resolves to null and is dropped from the cache,
 * so picking that ghost again retries.
 */
const ghostCache = new Map<string, Promise<GhostResponse | null>>();

function loadGhost(day: string, pick: GhostPick): Promise<GhostResponse | null> {
  const key = `${day}|${pick.playerId}|${pick.timeMs}`;
  let p = ghostCache.get(key);
  if (!p) {
    p = fetchGhost(day, pick.playerId, pick.timeMs).catch(() => {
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
  /** Remote ghosts in priority order, already capped to the allowed count. */
  picks: readonly GhostPick[];
  /** Called once per load attempt with the picks whose run could not be fetched. */
  onLoadError(failed: GhostPick[]): void;
}

/** Keeps `game.setGhosts()` in sync with the PB, the leader and the picked rivals. */
export function useGhosts({ gameRef, level, enabled, localBest, pbName, picks, onLoadError }: UseGhostsOptions): void {
  const reportError = useEffectEvent(onLoadError);

  useEffect(() => {
    const game = gameRef.current;
    if (!game) return;
    if (!enabled) {
      game.setGhosts([]);
      return;
    }
    const base: GhostSpec[] = [];
    if (localBest && localBest.version === SIM_VERSION) {
      base.push({ id: "pb", name: pbName, color: PB_GHOST_COLOR, kind: "pb", timeMs: localBest.timeMs, inputs: localBest.inputs });
    }
    if (picks.length === 0) {
      game.setGhosts(base);
      return;
    }
    let alive = true;
    let rival = 0;
    const pending = picks.map((pick) => {
      const color = pick.kind === "leader" ? LEADER_GHOST_COLOR : RIVAL_GHOST_COLORS[rival++ % RIVAL_GHOST_COLORS.length];
      return loadGhost(level.day, pick).then((g): GhostSpec | null =>
        g ? { id: `${pick.kind}:${g.playerId}`, name: g.name, color, kind: pick.kind, timeMs: g.timeMs, inputs: g.inputs } : null,
      );
    });
    void Promise.all(pending).then((loaded) => {
      if (!alive) return;
      game.setGhosts([...base, ...loaded.filter((g): g is GhostSpec => g !== null)]);
      const failed = picks.filter((_, i) => loaded[i] === null);
      if (failed.length > 0) reportError(failed);
    });
    return () => {
      alive = false;
    };
  }, [gameRef, level, enabled, localBest, pbName, picks]);
}
